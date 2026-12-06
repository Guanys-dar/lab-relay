import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  API_PATHS,
  evaluateReadiness,
  matchQuestToGpu,
  type ApiErrorResponse,
  type AuthMeResponse,
  type AuthUserResponse,
  type CommentQuestResponse,
  type CreateInviteResponse,
  type CreateTokenResponse,
  type GpuResponse,
  type GpusListResponse,
  type HealthResponse,
  type InvitesListResponse,
  type PrecheckQuestResponse,
  type QuestDetailResponse,
  type QuestMutationResponse,
  type QuestsListResponse,
  type RelayManifest,
  type SseEvent,
  type TestWebhookResponse,
  type TokensListResponse,
  type UsersListResponse,
  type WebhookResponse,
  type WebhooksListResponse,
} from "../shared";
import { createAppServer, type AppServerHandle } from "../server/app";
import { hashPassword, verifyPassword } from "../server/auth";
import {
  closeDatabase,
  getGpuById,
  getQuestById,
  openDatabase,
  pruneExpiredRecords,
} from "../server/db";
import { seedDemoData } from "../server/seed";

interface JsonResult<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

class TestClient {
  cookie: string | null = null;
  bearerToken: string | null = null;

  constructor(private readonly baseUrl: string) {}

  async req<T = unknown>(
    method: string,
    apiPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<JsonResult<T>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(extraHeaders ?? {}),
    };
    if (this.bearerToken) {
      headers.Authorization = `Bearer ${this.bearerToken}`;
    } else if (this.cookie) {
      headers.Cookie = this.cookie;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetch(`${this.baseUrl}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";")[0];
      this.cookie = pair.endsWith("=") ? null : pair;
    }

    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as T) : (undefined as T);
    return { status: res.status, headers: res.headers, body: parsed };
  }

  asAgent(token: string): TestClient {
    const c = new TestClient(this.baseUrl);
    c.bearerToken = token;
    return c;
  }
}

interface CapturedWebhook {
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  json: Record<string, unknown>;
}

async function startMockWebhookReceiver(failFirstN = 0): Promise<{
  url: string;
  received: CapturedWebhook[];
  waitForCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}> {
  const received: CapturedWebhook[] = [];
  const waiters: Array<() => void> = [];
  let attempt = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      attempt += 1;
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // ignore
      }
      received.push({ headers: req.headers, rawBody, json });
      for (const fn of waiters.splice(0)) fn();

      if (attempt <= failFirstN) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("temporary upstream error");
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}/hook`;

  const waitForCount = async (count: number, timeoutMs = 3000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (received.length < count) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for ${count} webhook(s); got ${received.length}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 100));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });

  return { url, received, waitForCount, close };
}

async function openSseStream(
  baseUrl: string,
  auth: { cookie?: string; token?: string },
): Promise<{
  events: SseEvent[];
  closedPromise: Promise<void>;
  waitForEvent: (predicate: (ev: SseEvent) => boolean, timeoutMs?: number) => Promise<SseEvent>;
  close: () => void;
}> {
  const controller = new AbortController();
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  else if (auth.cookie) headers.Cookie = auth.cookie;

  const res = await fetch(`${baseUrl}${API_PATHS.eventsStream}`, {
    headers,
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  assert.ok(res.body);

  const events: SseEvent[] = [];
  const waiters: Array<() => void> = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const closedPromise = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length > 0) {
            const parsed = JSON.parse(dataLines.join("\n")) as SseEvent;
            events.push(parsed);
            for (const w of waiters.splice(0)) w();
          }
        }
      }
    } catch {
      // expected on abort
    }
  })();

  const waitForEvent = async (
    predicate: (ev: SseEvent) => boolean,
    timeoutMs = 3000,
  ): Promise<SseEvent> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const found = events.find(predicate);
      if (found) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(events)}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 100));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  await waitForEvent((e) => e.type === "connected");

  return {
    events,
    closedPromise,
    waitForEvent,
    close: () => {
      controller.abort();
      void reader.cancel().catch(() => {});
    },
  };
}

function makeManifest(overrides: Partial<RelayManifest> = {}): RelayManifest {
  return {
    schemaVersion: 2,
    title: "ViT-L LoRA r=8 图像分类消融实验",
    goal: "在 ImageNet-1k 上完成 90 epoch 训练并记录 Top-1 准确率",
    context: "已在单卡 4090 上验证代码与数据流无报错，需要 4×A100 跑完整训练。",
    commit: "3f2a9c1b4d8e",
    repoUrl: "https://github.com/zhou-lab/vit-lora",
    env: "PyTorch 2.4 / CUDA 12.1 / uv sync --frozen",
    gpu: {
      type: "A100 80GB",
      count: 4,
      vramGb: 80,
      diskGb: 300,
      estHours: 12,
      maxHours: 18,
      resumable: true,
      basis: "单卡 4090 实测 0.64s/step，4×A100 折算约 12 小时，显存峰值 68 GB",
      humanEffort: "约 10 分钟（启动命令并提 PR）",
    },
    inputs: [
      {
        kind: "public_dataset",
        id: "imagenet-1k",
        version: "2024-06",
        sizeGb: 150,
        sizeLabel: "150 GB",
        envVar: "IMAGENET_DIR",
        access: "公共数据集，优先本地缓存",
      },
      {
        kind: "private_data",
        id: "lab-private-splits",
        version: "v2.1",
        sizeGb: 4,
        sizeLabel: "4 GB",
        uri: "s3://secret-lab-bucket/splits-v2.1.tar.gz",
        access: "接取后由委托人线下发临时 STS 只读凭据",
      },
    ],
    commands: {
      prepare: "uv sync --frozen",
      smoke: "uv run python train.py --smoke --max-steps 50 --data $IMAGENET_DIR",
      run: "uv run torchrun --nproc_per_node=4 train.py --resume auto --data $IMAGENET_DIR",
      verify: "uv run python scripts/verify_metrics.py --out outputs/metrics.json",
    },
    smokeRef: {
      summary: "50 step 时 loss 落在 4.2–5.0，单步耗时 0.55–0.80s，显存 <= 72 GB",
      maxMinutes: 8,
      metrics: { loss_at_50: [4.2, 5.0] },
    },
    deliver: {
      kind: "pr",
      target: "https://github.com/zhou-lab/vit-lora",
      branch: "results/vit-lora-r8",
    },
    acceptance: [
      { text: "跑满 90 个 epoch 并输出最终验证集指标", check: "metrics.json 中 epochs == 90" },
    ],
    deadline: "2026-12-20",
    thanks: "论文致谢 + 请喝咖啡",
    mode: "open",
    ...overrides,
  };
}

describe("Lab Relay v2.1 Backend Integration", () => {
  it("runs full auth, tokens, GPUs, webhooks, quest lifecycle, privacy redaction, and SSE filtering", async () => {
    const app: AppServerHandle = createAppServer({
      dbPath: ":memory:",
      allowPrivateWebhooks: true,
      webhookRetryDelaysMs: [10, 20],
    });
    const hookReceiver = await startMockWebhookReceiver();

    try {
      const bound = await app.listen(0, "127.0.0.1");
      const baseUrl = bound.url;

      const admin = new TestClient(baseUrl);
      const senior = new TestClient(baseUrl);
      const junior = new TestClient(baseUrl);
      const thirdParty = new TestClient(baseUrl);

      // 1. Clean empty DB requires bootstrap & blocks unauthenticated API calls
      const me0 = await admin.req<AuthMeResponse>("GET", API_PATHS.authMe);
      assert.equal(me0.status, 200);
      assert.equal(me0.body.user, null);
      assert.equal(me0.body.needsBootstrap, true);

      const unauthQuests = await admin.req<ApiErrorResponse>("GET", API_PATHS.quests);
      assert.equal(unauthQuests.status, 401);
      assert.equal(unauthQuests.body.error.code, "UNAUTHORIZED");

      // 2. Bootstrap creates first admin and sets HttpOnly cookie
      const boot = await admin.req<AuthUserResponse>("POST", API_PATHS.authBootstrap, {
        username: "chenmu",
        displayName: "陈牧",
        password: "password123",
        title: "20级师兄",
      });
      assert.equal(boot.status, 201);
      assert.equal(boot.body.user.role, "admin");
      assert.ok(boot.headers.get("set-cookie")?.includes("HttpOnly"));
      assert.ok(boot.headers.get("set-cookie")?.includes("SameSite=Lax"));

      const boot2 = await senior.req<ApiErrorResponse>("POST", API_PATHS.authBootstrap, {
        username: "hacker",
        displayName: "Hacker",
        password: "password123",
      });
      assert.equal(boot2.status, 409);

      // 3. Invite-only registration & admin invite CRUD
      assert.equal(
        (
          await senior.req("POST", API_PATHS.authRegister, {
            inviteCode: "INVALID-CODE",
            username: "hanxu",
            displayName: "韩序",
            password: "password123",
          })
        ).status,
        400,
      );

      const invRevokeCreate = await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, {
        note: "误建待撤销",
      });
      assert.equal(invRevokeCreate.status, 201);
      assert.equal(
        (await admin.req("DELETE", API_PATHS.invite(invRevokeCreate.body.invite.code))).status,
        200,
      );
      assert.equal(
        (
          await senior.req("POST", API_PATHS.authRegister, {
            inviteCode: invRevokeCreate.body.invite.code,
            username: "hanxu",
            displayName: "韩序",
            password: "password123",
          })
        ).status,
        400,
      );

      const inv1 = (await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "韩序" }))
        .body.invite.code;
      const inv2 = (await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "周一舟" }))
        .body.invite.code;
      const inv3 = (await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "许听澜" }))
        .body.invite.code;

      const seniorUser = (
        await senior.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
          inviteCode: inv1,
          username: "hanxu",
          displayName: "韩序",
          password: "password123",
        })
      ).body.user;

      // Reusing invite fails
      assert.equal(
        (
          await junior.req("POST", API_PATHS.authRegister, {
            inviteCode: inv1,
            username: "zhouyz",
            displayName: "周一舟",
            password: "password123",
          })
        ).status,
        400,
      );

      const juniorUser = (
        await junior.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
          inviteCode: inv2,
          username: "zhouyz",
          displayName: "周一舟",
          password: "password123",
        })
      ).body.user;

      assert.equal(
        (
          await thirdParty.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
            inviteCode: inv3,
            username: "xutl",
            displayName: "许听澜",
            password: "password123",
          })
        ).status,
        201,
      );

      assert.equal((await junior.req("GET", API_PATHS.invites)).status, 403);
      assert.equal((await admin.req<InvitesListResponse>("GET", API_PATHS.invites)).body.invites.length, 3);

      // Logout / Login
      assert.equal((await junior.req("POST", API_PATHS.authLogout)).status, 200);
      assert.equal((await junior.req<AuthMeResponse>("GET", API_PATHS.authMe)).body.user, null);
      assert.equal(
        (await junior.req("POST", API_PATHS.authLogin, { username: "zhouyz", password: "wrong" })).status,
        401,
      );
      const relogin = await junior.req<AuthUserResponse>("POST", API_PATHS.authLogin, {
        username: "zhouyz",
        password: "password123",
      });
      assert.equal(relogin.status, 200);
      assert.equal(relogin.body.user.id, juniorUser.id);
      assert.equal((await junior.req<UsersListResponse>("GET", API_PATHS.users)).body.users.length, 4);

      // 4. Personal Tokens & revocation
      const juniorTokRes = await junior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Junior Agent",
      });
      assert.equal(juniorTokRes.status, 201);
      assert.ok(juniorTokRes.body.rawToken.startsWith("lr_"));
      const juniorAgent = junior.asAgent(juniorTokRes.body.rawToken);

      const seniorTokRes = await senior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Senior Agent",
      });
      const seniorAgent = senior.asAgent(seniorTokRes.body.rawToken);

      const tempTokRes = await senior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Temp Token",
      });
      const tempAgent = senior.asAgent(tempTokRes.body.rawToken);
      assert.equal((await tempAgent.req("GET", API_PATHS.authMe)).status, 200);
      assert.equal((await senior.req("DELETE", API_PATHS.token(tempTokRes.body.token.id))).status, 200);
      assert.equal((await tempAgent.req("GET", API_PATHS.quests)).status, 401);

      const tokList = await senior.req<TokensListResponse>("GET", API_PATHS.tokens);
      const tempMeta = tokList.body.tokens.find((t) => t.id === tempTokRes.body.token.id);
      assert.ok(tempMeta?.lastUsedAt);
      assert.ok(tempMeta?.revokedAt);
      assert.equal("rawToken" in (tempMeta ?? {}), false);

      // 5. Webhooks + GPU Status Board + gpu_idle trigger
      const genericWh = await admin.req<WebhookResponse>("POST", API_PATHS.webhooks, {
        name: "Lab Generic Hook",
        provider: "generic",
        url: hookReceiver.url,
        secret: "super-hook-secret",
        events: ["quest_published", "quest_returned", "quest_submitted", "gpu_idle"],
      });
      assert.equal(genericWh.status, 201);
      assert.equal(genericWh.body.webhook.hasSecret, true);
      assert.equal("secret" in genericWh.body.webhook, false);

      const feishuWh = await admin.req<WebhookResponse>("POST", API_PATHS.webhooks, {
        name: "飞书课题组群",
        provider: "feishu",
        url: hookReceiver.url,
        secret: "feishu-sign-secret",
        events: ["gpu_idle"],
      });
      assert.equal(feishuWh.status, 201);

      const testRes = await admin.req<TestWebhookResponse>(
        "POST",
        API_PATHS.webhookTest(feishuWh.body.webhook.id),
      );
      assert.equal(testRes.status, 200);
      assert.equal(testRes.body.ok, true);
      assert.equal(hookReceiver.received[0].json.msg_type, "interactive");
      assert.ok(hookReceiver.received[0].json.sign);

      const createBusyGpu = await seniorAgent.req<GpuResponse>("POST", API_PATHS.gpus, {
        label: "A100 主力机",
        gpuModel: "NVIDIA A100 80GB",
        gpuCount: 8,
        vramGb: 80,
        freeDiskGb: 1500,
        status: "busy",
        cachedDatasets: ["imagenet-1k", "meta-llama/Llama-3-8B"],
        visible: true,
      });
      assert.equal(createBusyGpu.status, 201);
      const seniorGpuId = createBusyGpu.body.gpu.id;

      // Hidden GPU omitted for others and does NOT fire webhook
      const hiddenGpu = await seniorAgent.req<GpuResponse>("POST", API_PATHS.gpus, {
        label: "私人测试卡",
        gpuModel: "RTX 4090",
        gpuCount: 1,
        vramGb: 24,
        freeDiskGb: 200,
        status: "idle_now",
        cachedDatasets: [],
        visible: false,
      });
      assert.equal((await junior.req<GpusListResponse>("GET", API_PATHS.gpus)).body.gpus.length, 1);
      assert.equal((await seniorAgent.req("DELETE", API_PATHS.gpu(hiddenGpu.body.gpu.id))).status, 200);

      // Transition to idle_now triggers both hooks
      assert.equal(
        (
          await seniorAgent.req<GpuResponse>("PATCH", API_PATHS.gpu(seniorGpuId), {
            status: "idle_now",
            note: "今晚空闲 8 卡",
          })
        ).status,
        200,
      );
      await hookReceiver.waitForCount(3);
      const gpuIdleGeneric = hookReceiver.received
        .slice(1)
        .find((r) => r.headers["x-lab-relay-event"] === "gpu_idle" && r.json.event === "gpu_idle");
      assert.ok(gpuIdleGeneric);
      const expectedSig =
        "sha256=" +
        crypto
          .createHmac("sha256", "super-hook-secret")
          .update(gpuIdleGeneric.rawBody, "utf8")
          .digest("hex");
      assert.equal(gpuIdleGeneric.headers["x-lab-relay-signature"], expectedSig);

      // 6. Full Quest Lifecycle + Secret Block + Privacy Redaction + Human Approval Gate
      const leakyManifest = makeManifest({
        commands: {
          smoke: "HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz123456 python train.py --data /Users/zhou/data",
          run: "torchrun train.py",
        },
      });
      const createDraft = await juniorAgent.req<QuestMutationResponse>("POST", API_PATHS.quests, {
        manifest: leakyManifest,
        pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
      });
      assert.equal(createDraft.status, 201);
      const qId = createDraft.body.quest.id;
      assert.equal(qId, "LR-0001");
      assert.equal(createDraft.body.readiness?.ready, false);
      assert.ok(createDraft.body.readiness?.blockers.some((b) => b.id === "no_secret_leaks"));
      assert.ok(createDraft.body.readiness?.blockers.some((b) => b.id === "no_hardcoded_local_paths"));

      assert.equal((await senior.req("GET", API_PATHS.quest(qId))).status, 404);
      assert.equal((await admin.req("GET", API_PATHS.quest(qId))).status, 404);

      const agentPub = await juniorAgent.req<ApiErrorResponse>("POST", API_PATHS.questPublish(qId), {
        version: 1,
      });
      assert.equal(agentPub.status, 403);
      assert.equal(agentPub.body.error.code, "HUMAN_APPROVAL_REQUIRED");
      assert.ok(agentPub.body.error.next?.includes(`/q/${qId}`));

      assert.equal(
        (await junior.req<ApiErrorResponse>("POST", API_PATHS.questPublish(qId), { version: 1 })).status,
        422,
      );

      // Optimistic conflict check
      assert.equal(
        (
          await juniorAgent.req<ApiErrorResponse>("PATCH", API_PATHS.quest(qId), {
            manifest: makeManifest(),
            expectedVersion: 99,
          })
        ).status,
        409,
      );

      const cleanPatch = await juniorAgent.req<QuestMutationResponse>("PATCH", API_PATHS.quest(qId), {
        manifest: makeManifest(),
        version: 1,
      });
      assert.equal(cleanPatch.status, 200);
      assert.equal(cleanPatch.body.readiness?.ready, true);

      const pubRes = await junior.req<QuestMutationResponse>("POST", API_PATHS.questPublish(qId), {
        version: 2,
      });
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.body.quest.state, "open");
      await hookReceiver.waitForCount(4);

      // Privacy redaction BEFORE claim
      const preClaim = await senior.req<QuestDetailResponse>("GET", API_PATHS.quest(qId));
      assert.equal(preClaim.body.quest.redactedForViewer, true);
      assert.equal(preClaim.body.quest.spec.commands.run, "[接取后可见]");
      assert.equal(preClaim.body.quest.spec.inputs[0].id, "imagenet-1k");
      assert.equal(preClaim.body.quest.spec.inputs[1].uri, undefined);
      assert.equal(preClaim.body.quest.spec.inputs[1].redacted, true);

      // Precheck
      const precheckRes = await seniorAgent.req<PrecheckQuestResponse>(
        "POST",
        API_PATHS.questPrecheck(qId),
        {
          gpuProfileId: seniorGpuId,
          passed: true,
          items: [
            { name: "GPU 匹配", status: "pass", detail: "8×A100 80GB 充裕" },
            { name: "imagenet-1k", status: "pass", detail: "本地已缓存", cachedLocalPath: "/mnt/shared/imagenet-1k" },
          ],
          cachedDatasetHits: ["imagenet-1k"],
          missingDatasets: [],
          summary: "硬件与公共数据集缓存全部命中",
        },
      );
      assert.equal(precheckRes.status, 200);
      let ver = precheckRes.body.quest.version;

      // Agent cannot claim
      const agentClaim = await seniorAgent.req<ApiErrorResponse>("POST", API_PATHS.questClaim(qId), {
        plan: "tonight",
        gpuProfileId: seniorGpuId,
        version: ver,
      });
      assert.equal(agentClaim.status, 403);
      assert.equal(agentClaim.body.error.code, "HUMAN_APPROVAL_REQUIRED");

      // Human senior claims -> unlocks private data & commands
      const claimRes = await senior.req<QuestMutationResponse>("POST", API_PATHS.questClaim(qId), {
        plan: "tonight",
        gpuProfileId: seniorGpuId,
        note: "今晚 22 点启动",
        version: ver,
      });
      assert.equal(claimRes.status, 200);
      assert.equal(claimRes.body.quest.redactedForViewer, false);
      assert.equal(claimRes.body.quest.spec.inputs[1].uri, "s3://secret-lab-bucket/splits-v2.1.tar.gz");
      ver = claimRes.body.quest.version;

      // Third-party still sees redacted
      const thirdView = await thirdParty.req<QuestDetailResponse>("GET", API_PATHS.quest(qId));
      assert.equal(thirdView.body.quest.redactedForViewer, true);
      assert.equal(thirdView.body.quest.spec.inputs[1].uri, undefined);

      // Progress reports localized Chinese phase label
      const progRes = await seniorAgent.req<QuestMutationResponse>("POST", API_PATHS.questProgress(qId), {
        phase: "smoking",
        percent: 50,
        step: "step 25/50",
      });
      assert.equal(progRes.status, 200);
      const progDetail = await senior.req<QuestDetailResponse>("GET", API_PATHS.quest(qId));
      assert.ok(progDetail.body.events.some((e) => e.summary.includes("更新阶段为 冒烟验证（50%）")));

      // Return on smoke mismatch -> webhook + redacted logExcerpt for third party
      const retRes = await seniorAgent.req<QuestMutationResponse>("POST", API_PATHS.questReturn(qId), {
        category: "smoke_mismatch",
        phase: "smoking",
        reason: "50 step loss=8.12 超出参考区间 [4.2, 5.0]",
        logExcerpt: "step=50 loss=8.120 grad_norm=nan",
      });
      assert.equal(retRes.status, 200);
      assert.deepEqual(retRes.body.quest.flags, ["returned"]);
      ver = retRes.body.quest.version;
      await hookReceiver.waitForCount(5);

      assert.equal(
        (await thirdParty.req<QuestDetailResponse>("GET", API_PATHS.quest(qId))).body.quest.returnInfo?.logExcerpt,
        undefined,
      );
      assert.ok(
        (await junior.req<QuestDetailResponse>("GET", API_PATHS.quest(qId))).body.quest.returnInfo?.logExcerpt?.includes(
          "step=50",
        ),
      );

      // Agent cannot fix; human junior fixes
      assert.equal(
        (
          await juniorAgent.req<ApiErrorResponse>("POST", API_PATHS.questFix(qId), {
            fixedCommit: "99aabbcc1122",
            fixNote: "fix",
            version: ver,
          })
        ).body.error.code,
        "HUMAN_APPROVAL_REQUIRED",
      );
      const fixRes = await junior.req<QuestMutationResponse>("POST", API_PATHS.questFix(qId), {
        fixedCommit: "99aabbcc1122",
        fixNote: "已修复 lr warmup 溢出",
        version: ver,
      });
      assert.equal(fixRes.status, 200);
      assert.deepEqual(fixRes.body.quest.flags, []);
      ver = fixRes.body.quest.version;

      // Draft submission + human-only gates for submit/release/cancel/review
      const draftSub = await seniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questDraftSubmission(qId),
        {
          submission: {
            deliverKind: "pr",
            artifactUrl: "https://github.com/zhou-lab/vit-lora/pull/42",
            summary: "90 epoch 完成，val_top1=81.5%",
            actualCommit: "99aabbcc1122",
            gpuUsed: "4×A100 80GB",
            actualGpuHours: 44.2,
            metrics: { epochs: 90, val_top1: 81.5 },
            acceptanceChecks: [{ index: 0, text: "跑满 90 个 epoch", passed: true, evidence: "epochs=90" }],
          },
        },
      );
      assert.equal(draftSub.status, 200);
      ver = draftSub.body.quest.version;

      for (const [agentClient, ep, payload] of [
        [seniorAgent, API_PATHS.questSubmit(qId), { version: ver }],
        [seniorAgent, API_PATHS.questRelease(qId), { reason: "busy", version: ver }],
        [juniorAgent, API_PATHS.questCancel(qId), { reason: "abort", version: ver }],
      ] as const) {
        const blocked = await agentClient.req<ApiErrorResponse>("POST", ep, payload);
        assert.equal(blocked.status, 403);
        assert.equal(blocked.body.error.code, "HUMAN_APPROVAL_REQUIRED");
        assert.ok(blocked.body.error.next?.includes(`/q/${qId}`));
      }

      const subRes = await senior.req<QuestMutationResponse>("POST", API_PATHS.questSubmit(qId), {
        version: ver,
      });
      assert.equal(subRes.status, 200);
      assert.equal(subRes.body.quest.state, "reviewing");
      ver = subRes.body.quest.version;
      await hookReceiver.waitForCount(6);

      assert.equal(
        (
          await juniorAgent.req<ApiErrorResponse>("POST", API_PATHS.questReview(qId), {
            decision: "accept",
            version: ver,
          })
        ).body.error.code,
        "HUMAN_APPROVAL_REQUIRED",
      );

      const reqChg = await junior.req<QuestMutationResponse>("POST", API_PATHS.questReview(qId), {
        decision: "request_changes",
        reason: "请补充 PR 评估表",
        version: ver,
      });
      assert.equal(reqChg.body.quest.state, "claimed");
      ver = reqChg.body.quest.version;

      ver = (await senior.req<QuestMutationResponse>("POST", API_PATHS.questSubmit(qId), { version: ver }))
        .body.quest.version;

      const accept = await junior.req<QuestMutationResponse>("POST", API_PATHS.questReview(qId), {
        decision: "accept",
        note: "感谢师兄！",
        version: ver,
      });
      assert.equal(accept.status, 200);
      assert.equal(accept.body.quest.state, "done");

      // Derive follow-up + delete draft
      const deriveRes = await juniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questDerive(qId),
        { title: "ViT-L LoRA r=16 追加实验", reusesEnv: true },
      );
      assert.equal(deriveRes.status, 201);
      assert.equal(deriveRes.body.quest.parentQuestId, "LR-0001");
      assert.equal(deriveRes.body.quest.reusesEnvFrom, "LR-0001");
      assert.equal((await junior.req("DELETE", API_PATHS.quest(deriveRes.body.quest.id))).status, 200);

      // 7. Directed Quest Invisibility & SSE Stream Privacy Filtering
      const sseTarget = await openSseStream(baseUrl, { cookie: senior.cookie! });
      const sseThird = await openSseStream(baseUrl, { cookie: thirdParty.cookie! });
      try {
        const dirId = (
          await juniorAgent.req<QuestMutationResponse>("POST", API_PATHS.quests, {
            manifest: makeManifest({
              title: "指名给韩序的私有数据实验",
              mode: "directed",
              targetUserId: seniorUser.id,
            }),
            pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
          })
        ).body.quest.id;

        assert.equal(
          (await junior.req("POST", API_PATHS.questPublish(dirId), { version: 1 })).status,
          200,
        );
        await sseTarget.waitForEvent(
          (e) => e.type === "quest.updated" && e.questId === dirId && e.eventType === "published",
        );

        assert.equal((await thirdParty.req("GET", API_PATHS.quest(dirId))).status, 404);

        const openId = (
          await juniorAgent.req<QuestMutationResponse>("POST", API_PATHS.quests, {
            manifest: makeManifest({ title: "全员可见开放对比实验", mode: "open" }),
            pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
          })
        ).body.quest.id;
        const openPub = await junior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questPublish(openId),
          { version: 1 },
        );
        await sseThird.waitForEvent(
          (e) => e.type === "quest.updated" && e.questId === openId && e.eventType === "published",
        );

        assert.deepEqual(
          sseThird.events.filter(
            (e) => e.type === "quest.updated" && (e.questId === dirId || e.eventType === "created"),
          ),
          [],
        );

        // Release & cancel
        const c2 = await senior.req<QuestMutationResponse>("POST", API_PATHS.questClaim(openId), {
          plan: "queued",
          version: openPub.body.quest.version,
        });
        const rel2 = await senior.req<QuestMutationResponse>("POST", API_PATHS.questRelease(openId), {
          reason: "临时维护",
          version: c2.body.quest.version,
        });
        assert.equal(rel2.body.quest.state, "open");
        const cancel2 = await junior.req<QuestMutationResponse>("POST", API_PATHS.questCancel(openId), {
          reason: "换方案",
          version: rel2.body.quest.version,
        });
        assert.equal(cancel2.body.quest.state, "cancelled");
      } finally {
        sseTarget.close();
        sseThird.close();
      }
    } finally {
      await hookReceiver.close();
      await app.close();
    }
  });

  it("enforces production hardening: async scrypt, rate limiting, CSRF guard, Idempotency-Key, SSRF block + retry, health/SKILL.md, SSE cap, and DB migrations", async () => {
    // 1. Portable Web Crypto PBKDF2 password hashing + legacy scrypt backward compatibility
    const hashed = await hashPassword("my-secret-pw");
    assert.ok(hashed.startsWith("pbkdf2$100000$"));
    assert.equal(await verifyPassword("my-secret-pw", hashed), true);
    assert.equal(await verifyPassword("wrong-pw", hashed), false);

    const legacySalt = "0123456789abcdef0123456789abcdef";
    const legacyHash = `scrypt$${legacySalt}$${crypto.scryptSync("legacy-pw", legacySalt, 64).toString("hex")}`;
    assert.equal(await verifyPassword("legacy-pw", legacyHash), true);
    assert.equal(await verifyPassword("wrong-pw", legacyHash), false);

    // 2. DB user_version migration + expired record pruning
    const db = openDatabase(":memory:");
    const uv = db.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(uv.user_version, 2);

    const app = createAppServer({
      db,
      authRateLimit: { windowMs: 60_000, maxAttempts: 3 },
      maxSsePerUser: 2,
    });

    try {
      const bound = await app.listen(0, "127.0.0.1");
      const baseUrl = bound.url;

      // 3. Health, SKILL.md, and datasets.example.yaml endpoints
      const health = await fetch(`${baseUrl}${API_PATHS.health}`);
      assert.equal(health.status, 200);
      const healthJson = (await health.json()) as HealthResponse;
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.service, "lab-relay");
      assert.equal(healthJson.db, "ok");
      assert.equal(typeof healthJson.uptimeSec, "number");

      const skillRes = await fetch(`${baseUrl}${API_PATHS.skill}`);
      assert.equal(skillRes.status, 200);
      const skillText = await skillRes.text();
      assert.ok(skillText.includes("relay_status"));
      assert.ok(skillText.includes("relay_report"));

      const dsRes = await fetch(`${baseUrl}${API_PATHS.datasetsExample}`);
      assert.equal(dsRes.status, 200);
      assert.ok((await dsRes.text()).includes("imagenet-1k"));

      // Bootstrap admin
      const admin = new TestClient(baseUrl);
      const boot = await admin.req<AuthUserResponse>("POST", API_PATHS.authBootstrap, {
        username: "admin",
        displayName: "管理员",
        password: "password123",
      });
      assert.equal(boot.status, 201);
      const adminId = boot.body.user.id;

      // 4. Sliding-window rate limiter on /api/auth/login (maxAttempts = 3)
      for (let i = 0; i < 3; i++) {
        const res = await new TestClient(baseUrl).req("POST", API_PATHS.authLogin, {
          username: "admin",
          password: "bad-password",
        });
        assert.equal(res.status, 401);
      }
      const throttled = await new TestClient(baseUrl).req<ApiErrorResponse>(
        "POST",
        API_PATHS.authLogin,
        { username: "admin", password: "password123" },
      );
      assert.equal(throttled.status, 429);
      assert.ok(Number(throttled.headers.get("retry-after")) >= 1);

      // 5. CSRF Origin & Sec-Fetch-Site protection on cookie mutations
      const crossOriginRes = await admin.req<ApiErrorResponse>(
        "POST",
        API_PATHS.quests,
        { manifest: makeManifest() },
        { Origin: "https://evil.example.com" },
      );
      assert.equal(crossOriginRes.status, 403);
      assert.equal(crossOriginRes.body.error.code, "FORBIDDEN");

      const crossSiteRes = await admin.req<ApiErrorResponse>(
        "POST",
        API_PATHS.quests,
        { manifest: makeManifest() },
        { "Sec-Fetch-Site": "cross-site" },
      );
      assert.equal(crossSiteRes.status, 403);

      // Same-origin cookie mutation succeeds
      const sameOriginRes = await admin.req<QuestMutationResponse>(
        "POST",
        API_PATHS.quests,
        { manifest: makeManifest() },
        { Origin: baseUrl, "Sec-Fetch-Site": "same-origin", "Idempotency-Key": "create-lr-1" },
      );
      assert.equal(sameOriginRes.status, 201);
      assert.equal(sameOriginRes.body.quest.id, "LR-0001");

      // 6. Idempotency-Key deduplication on create & comment
      const replayedCreate = await admin.req<QuestMutationResponse>(
        "POST",
        API_PATHS.quests,
        { manifest: makeManifest({ title: "Should Not Duplicate" }) },
        { "Idempotency-Key": "create-lr-1" },
      );
      assert.equal(replayedCreate.status, 201);
      assert.equal(replayedCreate.headers.get("idempotency-replayed"), "true");
      assert.equal(replayedCreate.body.quest.id, "LR-0001");
      assert.equal((await admin.req<QuestsListResponse>("GET", API_PATHS.quests)).body.quests.length, 1);

      const c1 = await admin.req<CommentQuestResponse>(
        "POST",
        API_PATHS.questComment("LR-0001"),
        { body: "幂等测试留言" },
        { "Idempotency-Key": "cmt-1" },
      );
      const c2 = await admin.req<CommentQuestResponse>(
        "POST",
        API_PATHS.questComment("LR-0001"),
        { body: "幂等测试留言" },
        { "Idempotency-Key": "cmt-1" },
      );
      assert.equal(c1.status, 201);
      assert.equal(c2.body.event.id, c1.body.event.id);
      assert.equal(c2.headers.get("idempotency-replayed"), "true");

      // 7. Webhook SSRF protection blocks localhost, loopback, RFC1918, metadata, IPv6 loopback
      for (const badUrl of [
        "http://127.0.0.1:8080/hook",
        "http://localhost:9000/hook",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.1/hook",
        "http://172.16.5.4/hook",
        "http://192.168.1.10/hook",
        "http://[::1]:8080/hook",
        "http://[fd00::1]/hook",
        "ftp://example.com/hook",
      ]) {
        const res = await admin.req<ApiErrorResponse>("POST", API_PATHS.webhooks, {
          name: "SSRF Test",
          provider: "generic",
          url: badUrl,
          events: ["quest_published"],
        });
        assert.equal(res.status, 400, `Expected SSRF block for ${badUrl}`);
      }

      // 8. SSE per-user connection cap (maxSsePerUser = 2) closes oldest connection
      const s1 = await openSseStream(baseUrl, { cookie: admin.cookie! });
      const s2 = await openSseStream(baseUrl, { cookie: admin.cookie! });
      assert.equal(app.sse.clientCount(adminId), 2);
      const s3 = await openSseStream(baseUrl, { cookie: admin.cookie! });
      await s1.closedPromise;
      assert.equal(app.sse.clientCount(adminId), 2);
      s2.close();
      s3.close();

      // 9. Prune expired sessions & idempotency keys
      db.prepare("UPDATE idempotency_keys SET expires_at = '2000-01-01T00:00:00.000Z'").run();
      const pruned = pruneExpiredRecords(db);
      assert.ok(pruned.idempotencyKeysDeleted >= 2);
    } finally {
      await app.close();
      closeDatabase(db);
    }

    // 10. Webhook 3-attempt exponential backoff retry on 5xx errors
    const flakyReceiver = await startMockWebhookReceiver(2); // fail 2 times with 503, succeed on 3rd
    const retryApp = createAppServer({
      dbPath: ":memory:",
      allowPrivateWebhooks: true,
      webhookRetryDelaysMs: [10, 20],
    });
    try {
      const bound = await retryApp.listen(0, "127.0.0.1");
      const c = new TestClient(bound.url);
      await c.req("POST", API_PATHS.authBootstrap, {
        username: "admin",
        displayName: "管理员",
        password: "password123",
      });
      const wh = await c.req<WebhookResponse>("POST", API_PATHS.webhooks, {
        name: "Flaky Hook",
        provider: "generic",
        url: flakyReceiver.url,
        events: ["quest_published"],
      });
      const testOut = await c.req<TestWebhookResponse>(
        "POST",
        API_PATHS.webhookTest(wh.body.webhook.id),
      );
      assert.equal(testOut.status, 200);
      assert.equal(testOut.body.ok, true);
      assert.equal(testOut.body.statusCode, 200);
      assert.equal(flakyReceiver.received.length, 3);
    } finally {
      await flakyReceiver.close();
      await retryApp.close();
    }
  });

  it("serves static production assets safely with SPA fallback and blocks path traversal", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-dist-"));
    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "index.html"), "<!doctype html><title>Lab Relay</title>");
    fs.writeFileSync(path.join(tmpDir, "assets", "app.js"), "console.log('ok');");

    const app = createAppServer({ dbPath: ":memory:", distDir: tmpDir });
    try {
      const bound = await app.listen(0, "127.0.0.1");

      const rootRes = await fetch(`${bound.url}/`);
      assert.equal(rootRes.status, 200);
      assert.ok((await rootRes.text()).includes("Lab Relay"));

      const spaRes = await fetch(`${bound.url}/q/LR-0001`);
      assert.equal(spaRes.status, 200);
      assert.ok((await spaRes.text()).includes("Lab Relay"));

      const assetRes = await fetch(`${bound.url}/assets/app.js`);
      assert.equal(assetRes.status, 200);
      assert.ok(assetRes.headers.get("content-type")?.includes("javascript"));
      assert.ok(assetRes.headers.get("cache-control")?.includes("immutable"));

      const traversalRes = await fetch(`${bound.url}/..%2F..%2Fpackage.json`);
      assert.equal(traversalRes.status, 200);
      const traversalBody = await traversalRes.text();
      assert.ok(traversalBody.includes("Lab Relay"));
      assert.equal(traversalBody.includes('"devDependencies"'), false);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("seeds idempotent demo data with localized summaries, YAML ingestion, and query filters", async () => {
    const db = openDatabase(":memory:");
    const app = createAppServer({ db, allowPrivateWebhooks: true });
    try {
      const r1 = await seedDemoData(db);
      assert.equal(r1.seeded, true);
      assert.equal(r1.users, 4);
      assert.equal(r1.gpus, 2);
      assert.equal(r1.quests, 6);
      assert.equal((await seedDemoData(db)).seeded, false);

      for (const id of ["LR-0001", "LR-0002", "LR-0003", "LR-0004", "LR-0005"]) {
        const q = getQuestById(db, id)!;
        assert.equal(evaluateReadiness(q.spec, q.pledges).ready, true, `Seeded ${id} failed readiness`);
      }

      const q2 = getQuestById(db, "LR-0002")!;
      const chenmuGpu = getGpuById(db, "gpu_chenmu_a100")!;
      assert.equal(q2.parentQuestId, "LR-0001");
      assert.equal(q2.reusesEnvFrom, "LR-0001");
      assert.deepEqual(matchQuestToGpu(q2, chenmuGpu).datasetCache.cachedHits, ["imagenet-1k"]);

      const bound = await app.listen(0, "127.0.0.1");
      const chenmu = new TestClient(bound.url);
      const zhouyz = new TestClient(bound.url);

      assert.equal(
        (await chenmu.req("POST", API_PATHS.authLogin, { username: "chenmu", password: "demo1234" })).status,
        200,
      );
      assert.equal(
        (await zhouyz.req("POST", API_PATHS.authLogin, { username: "zhouyz", password: "demo1234" })).status,
        200,
      );

      // Admin sees 5 quests (zhouyz draft LR-0006 hidden); zhouyz sees 6
      assert.equal((await chenmu.req<QuestsListResponse>("GET", API_PATHS.quests)).body.quests.length, 5);
      assert.equal((await zhouyz.req<QuestsListResponse>("GET", API_PATHS.quests)).body.quests.length, 6);

      // LR-0003 seeded progress event is localized Chinese
      const q3Detail = await chenmu.req<QuestDetailResponse>("GET", API_PATHS.quest("LR-0003"));
      assert.ok(q3Detail.body.events.some((e) => e.summary.includes("更新阶段为 正式运行（62%）")));

      // YAML creation -> LR-0007
      const yamlDraft = await zhouyz.req<QuestMutationResponse>("POST", API_PATHS.quests, {
        yaml: `
title: YAML 直接创建的对比草稿
goal: 验证服务端直接解析 relay.yaml 创建草稿
context: 本地单卡验证通过
commit: deadbeef1234
repo_url: https://github.com/zhou-lab/yaml-demo
env: PyTorch 2.4 / CUDA 12.1
gpu:
  type: RTX 4090
  count: 1
  vram_gb: 24
  disk_gb: 40
  est_hours: 2
  max_hours: 3
  resumable: false
  basis: 单卡 4090 实测 100 step 约 40 秒，完整 2 小时
  human_effort: 约 5 分钟
inputs:
  - kind: public_dataset
    id: cifar-100
    version: std
    size_gb: 0.2
    size_label: 200 MB
commands:
  smoke: python run.py --smoke
  run: python run.py --full
smoke_ref: 50 step loss 在 1.2 到 1.8 之间
deliver:
  kind: link
  target: NAS /results/yaml-demo
acceptance:
  - text: 输出 metrics.json
    check: metrics.json 存在
deadline: "2026-12-22"
mode: open
`,
      });
      assert.equal(yamlDraft.status, 201);
      assert.equal(yamlDraft.body.quest.id, "LR-0007");

      // Webhook CRUD
      const wh = await chenmu.req<WebhookResponse>("POST", API_PATHS.webhooks, {
        name: "临时通知",
        provider: "generic",
        url: "https://example.com/hook",
        events: ["quest_published"],
      });
      assert.equal(wh.status, 201);
      const patched = await chenmu.req<WebhookResponse>("PATCH", API_PATHS.webhook(wh.body.webhook.id), {
        enabled: false,
      });
      assert.equal(patched.body.webhook.enabled, false);
      assert.equal((await chenmu.req("DELETE", API_PATHS.webhook(wh.body.webhook.id))).status, 200);
      assert.equal((await chenmu.req<WebhooksListResponse>("GET", API_PATHS.webhooks)).body.webhooks.length, 0);
    } finally {
      await app.close();
      closeDatabase(db);
    }
  });
});
