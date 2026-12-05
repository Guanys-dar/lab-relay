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
  type CreateInviteResponse,
  type CreateTokenResponse,
  type GpuResponse,
  type GpusListResponse,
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
import { getGpuById, getQuestById, openDatabase } from "../server/db";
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
  ): Promise<JsonResult<T>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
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
      if (pair.endsWith("=")) {
        this.cookie = null;
      } else {
        this.cookie = pair;
      }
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

async function startMockWebhookReceiver(): Promise<{
  url: string;
  received: CapturedWebhook[];
  waitForCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}> {
  const received: CapturedWebhook[] = [];
  const waiters: Array<() => void> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // ignore
      }
      received.push({ headers: req.headers, rawBody, json });
      for (const fn of waiters.splice(0)) fn();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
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
  waitForEvent: (
    predicate: (ev: SseEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<SseEvent>;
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

  const pump = (async () => {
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
  void pump;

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
        throw new Error(
          `Timed out waiting for SSE event. Received so far: ${JSON.stringify(events)}`,
        );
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

describe("Lab Relay v2 Backend Integration", () => {
  it("runs auth bootstrap, invite-only registration, login/logout, tokens, GPUs, webhooks, full quest lifecycle, privacy redaction, and SSE filtering", async () => {
    const app: AppServerHandle = createAppServer({ dbPath: ":memory:" });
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
      assert.ok(admin.cookie);

      // Second bootstrap MUST fail
      const boot2 = await senior.req<ApiErrorResponse>("POST", API_PATHS.authBootstrap, {
        username: "hacker",
        displayName: "Hacker",
        password: "password123",
      });
      assert.equal(boot2.status, 409);
      assert.equal(boot2.body.error.code, "CONFLICT");

      // 3. Invite-only registration & admin invite CRUD
      const noInvReg = await senior.req<ApiErrorResponse>("POST", API_PATHS.authRegister, {
        inviteCode: "INVALID-CODE",
        username: "hanxu",
        displayName: "韩序",
        password: "password123",
      });
      assert.equal(noInvReg.status, 400);

      const invRevokeCreate = await admin.req<CreateInviteResponse>(
        "POST",
        API_PATHS.invites,
        { note: "误建待撤销" },
      );
      assert.equal(invRevokeCreate.status, 201);
      const revokeRes = await admin.req(
        "DELETE",
        API_PATHS.invite(invRevokeCreate.body.invite.code),
      );
      assert.equal(revokeRes.status, 200);

      // Revoked invite cannot register
      const regWithRevoked = await senior.req<ApiErrorResponse>(
        "POST",
        API_PATHS.authRegister,
        {
          inviteCode: invRevokeCreate.body.invite.code,
          username: "hanxu",
          displayName: "韩序",
          password: "password123",
        },
      );
      assert.equal(regWithRevoked.status, 400);

      // Create 3 invites for senior, junior, thirdParty
      const inv1 = (
        await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "韩序" })
      ).body.invite.code;
      const inv2 = (
        await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "周一舟" })
      ).body.invite.code;
      const inv3 = (
        await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "许听澜" })
      ).body.invite.code;

      const regSenior = await senior.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
        inviteCode: inv1,
        username: "hanxu",
        displayName: "韩序",
        password: "password123",
      });
      assert.equal(regSenior.status, 201);
      const seniorUser = regSenior.body.user;

      // Reusing invite code fails
      const reuseInv = await junior.req<ApiErrorResponse>("POST", API_PATHS.authRegister, {
        inviteCode: inv1,
        username: "zhouyz",
        displayName: "周一舟",
        password: "password123",
      });
      assert.equal(reuseInv.status, 400);

      const regJunior = await junior.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
        inviteCode: inv2,
        username: "zhouyz",
        displayName: "周一舟",
        password: "password123",
      });
      assert.equal(regJunior.status, 201);
      const juniorUser = regJunior.body.user;

      const regThird = await thirdParty.req<AuthUserResponse>(
        "POST",
        API_PATHS.authRegister,
        {
          inviteCode: inv3,
          username: "xutl",
          displayName: "许听澜",
          password: "password123",
        },
      );
      assert.equal(regThird.status, 201);

      // Non-admin cannot view or create invites
      const nonAdminInv = await junior.req<ApiErrorResponse>("GET", API_PATHS.invites);
      assert.equal(nonAdminInv.status, 403);
      const adminInvList = await admin.req<InvitesListResponse>("GET", API_PATHS.invites);
      assert.equal(adminInvList.status, 200);
      assert.equal(adminInvList.body.invites.length, 3);

      // Login & logout verification
      const logoutRes = await junior.req("POST", API_PATHS.authLogout);
      assert.equal(logoutRes.status, 200);
      const meAfterLogout = await junior.req<AuthMeResponse>("GET", API_PATHS.authMe);
      assert.equal(meAfterLogout.body.user, null);
      assert.equal(meAfterLogout.body.needsBootstrap, false);

      const badLogin = await junior.req<ApiErrorResponse>("POST", API_PATHS.authLogin, {
        username: "zhouyz",
        password: "wrong-password",
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await junior.req<AuthUserResponse>("POST", API_PATHS.authLogin, {
        username: "zhouyz",
        password: "password123",
      });
      assert.equal(goodLogin.status, 200);
      assert.equal(goodLogin.body.user.id, juniorUser.id);

      const usersList = await junior.req<UsersListResponse>("GET", API_PATHS.users);
      assert.equal(usersList.status, 200);
      assert.equal(usersList.body.users.length, 4);

      // 4. Personal Agent Tokens & lastUsedAt & revocation
      const juniorTokRes = await junior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Claude Code Junior",
      });
      assert.equal(juniorTokRes.status, 201);
      assert.ok(juniorTokRes.body.rawToken.startsWith("lr_"));
      const juniorAgent = junior.asAgent(juniorTokRes.body.rawToken);

      const seniorTokRes = await senior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Codex Senior",
      });
      assert.equal(seniorTokRes.status, 201);
      const seniorAgent = senior.asAgent(seniorTokRes.body.rawToken);

      const tempTokRes = await senior.req<CreateTokenResponse>("POST", API_PATHS.tokens, {
        name: "Temp Token",
      });
      const tempAgent = senior.asAgent(tempTokRes.body.rawToken);
      assert.equal((await tempAgent.req<AuthMeResponse>("GET", API_PATHS.authMe)).status, 200);

      // Revoke temp token -> immediately 401
      const revTok = await senior.req("DELETE", API_PATHS.token(tempTokRes.body.token.id));
      assert.equal(revTok.status, 200);
      const afterRevoke = await tempAgent.req<ApiErrorResponse>("GET", API_PATHS.quests);
      assert.equal(afterRevoke.status, 401);

      // Verify token listing updates lastUsedAt and never leaks rawToken
      const tokList = await senior.req<TokensListResponse>("GET", API_PATHS.tokens);
      assert.equal(tokList.status, 200);
      const tempMeta = tokList.body.tokens.find((t) => t.id === tempTokRes.body.token.id);
      assert.ok(tempMeta?.lastUsedAt);
      assert.ok(tempMeta?.revokedAt);
      assert.equal("rawToken" in (tempMeta ?? {}), false);

      // 5. Webhooks (generic + feishu) + synchronous test + GPU Status Board + gpu_idle trigger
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

      // Test synchronous /test endpoint
      const testRes = await admin.req<TestWebhookResponse>(
        "POST",
        API_PATHS.webhookTest(feishuWh.body.webhook.id),
      );
      assert.equal(testRes.status, 200);
      assert.equal(testRes.body.ok, true);
      assert.equal(testRes.body.statusCode, 200);
      assert.equal(hookReceiver.received.length, 1);
      assert.equal(hookReceiver.received[0].json.msg_type, "interactive");
      assert.ok(hookReceiver.received[0].json.timestamp);
      assert.ok(hookReceiver.received[0].json.sign);

      // List webhooks & patch generic webhook
      const whList = await admin.req<WebhooksListResponse>("GET", API_PATHS.webhooks);
      assert.equal(whList.body.webhooks.length, 2);

      // GPU Status CRUD: start as busy (no gpu_idle webhook), then transition to idle_now -> triggers both hooks!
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
      assert.equal(createBusyGpu.body.gpu.updatedVia, "agent");
      const seniorGpuId = createBusyGpu.body.gpu.id;

      // Create hidden idle GPU -> must NOT appear for junior and must NOT fire webhook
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
      assert.equal(hiddenGpu.status, 201);
      const gpusForJunior = await junior.req<GpusListResponse>("GET", API_PATHS.gpus);
      assert.equal(gpusForJunior.body.gpus.length, 1);
      assert.equal(gpusForJunior.body.gpus[0].id, seniorGpuId);

      // Delete hidden GPU cleanly
      assert.equal(
        (await seniorAgent.req("DELETE", API_PATHS.gpu(hiddenGpu.body.gpu.id))).status,
        200,
      );

      // Transition seniorGpu from busy -> idle_now via PATCH -> triggers generic + feishu gpu_idle webhooks
      const patchIdle = await seniorAgent.req<GpuResponse>(
        "PATCH",
        API_PATHS.gpu(seniorGpuId),
        { status: "idle_now", note: "今晚空闲 8 卡" },
      );
      assert.equal(patchIdle.status, 200);
      assert.equal(patchIdle.body.gpu.status, "idle_now");

      await hookReceiver.waitForCount(3);
      const gpuIdleGeneric = hookReceiver.received
        .slice(1)
        .find((r) => r.headers["x-lab-relay-event"] === "gpu_idle" && r.json.event === "gpu_idle");
      assert.ok(gpuIdleGeneric, "Expected generic gpu_idle webhook");
      // Verify HMAC signature on generic webhook
      const expectedSig =
        "sha256=" +
        crypto
          .createHmac("sha256", "super-hook-secret")
          .update(gpuIdleGeneric.rawBody, "utf8")
          .digest("hex");
      assert.equal(gpuIdleGeneric.headers["x-lab-relay-signature"], expectedSig);

      // Also verify PUT /api/gpus upsert works
      const putGpu = await seniorAgent.req<GpuResponse>("PUT", API_PATHS.gpus, {
        label: "A100 主力机",
        gpuModel: "NVIDIA A100 80GB",
        gpuCount: 8,
        vramGb: 80,
        freeDiskGb: 1600,
        status: "idle_now",
        cachedDatasets: ["imagenet-1k", "ImageNet-1k", "meta-llama/Llama-3-8B"],
        visible: true,
      });
      assert.equal(putGpu.status, 200);
      assert.equal(putGpu.body.gpu.id, seniorGpuId);
      assert.equal(putGpu.body.gpu.freeDiskGb, 1600);
      assert.deepEqual(putGpu.body.gpu.cachedDatasets, [
        "imagenet-1k",
        "meta-llama/Llama-3-8B",
      ]);

      // 6. Full Quest Lifecycle + Secret Block + Optimistic Lock + Privacy Redaction + Human Approval Gate
      const leakyManifest = makeManifest({
        commands: {
          smoke: "HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz123456 python train.py --data /Users/zhou/data",
          run: "torchrun train.py",
        },
      });
      const createDraft = await juniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.quests,
        {
          manifest: leakyManifest,
          pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
        },
      );
      assert.equal(createDraft.status, 201);
      const qId = createDraft.body.quest.id;
      assert.equal(qId, "LR-0001");
      assert.equal(createDraft.body.readiness?.ready, false);
      assert.ok(
        createDraft.body.readiness?.blockers.some((b) => b.id === "no_secret_leaks"),
      );
      assert.ok(
        createDraft.body.readiness?.blockers.some((b) => b.id === "no_hardcoded_local_paths"),
      );

      // Draft is strictly hidden from senior & admin
      assert.equal((await senior.req("GET", API_PATHS.quest(qId))).status, 404);
      assert.equal((await admin.req("GET", API_PATHS.quest(qId))).status, 404);

      // Agent attempting publish -> 403 HUMAN_APPROVAL_REQUIRED with /q/LR-0001 in error.next
      const agentPub = await juniorAgent.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questPublish(qId),
        { version: 1 },
      );
      assert.equal(agentPub.status, 403);
      assert.equal(agentPub.body.error.code, "HUMAN_APPROVAL_REQUIRED");
      assert.ok(agentPub.body.error.next?.includes(`/q/${qId}`));

      // Human publish blocked by secret & local path readiness gate (422 READINESS_FAILED)
      const blockedPub = await junior.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questPublish(qId),
        { version: 1 },
      );
      assert.equal(blockedPub.status, 422);
      assert.equal(blockedPub.body.error.code, "READINESS_FAILED");

      // Optimistic concurrency conflict on stale version
      const stalePatch = await juniorAgent.req<ApiErrorResponse>(
        "PATCH",
        API_PATHS.quest(qId),
        { manifest: makeManifest(), expectedVersion: 99 },
      );
      assert.equal(stalePatch.status, 409);
      assert.equal(stalePatch.body.error.code, "CONFLICT");

      // Clean draft via PATCH
      const cleanPatch = await juniorAgent.req<QuestMutationResponse>(
        "PATCH",
        API_PATHS.quest(qId),
        { manifest: makeManifest(), version: 1 },
      );
      assert.equal(cleanPatch.status, 200);
      assert.equal(cleanPatch.body.quest.version, 2);
      assert.equal(cleanPatch.body.readiness?.ready, true);

      // Human junior publishes -> open + quest_published webhook
      const pubRes = await junior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questPublish(qId),
        { version: 2 },
      );
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.body.quest.state, "open");
      assert.equal(pubRes.body.quest.version, 3);
      await hookReceiver.waitForCount(4);

      // Privacy redaction BEFORE claim: senior sees public_dataset, private_data & commands redacted
      const preClaimDetail = await senior.req<QuestDetailResponse>(
        "GET",
        API_PATHS.quest(qId),
      );
      assert.equal(preClaimDetail.status, 200);
      assert.equal(preClaimDetail.body.quest.redactedForViewer, true);
      assert.equal(preClaimDetail.body.quest.spec.commandsRedacted, true);
      assert.equal(preClaimDetail.body.quest.spec.commands.run, "[接取后可见]");
      assert.equal(preClaimDetail.body.quest.spec.inputs[0].id, "imagenet-1k");
      assert.equal(preClaimDetail.body.quest.spec.inputs[1].uri, undefined);
      assert.equal(preClaimDetail.body.quest.spec.inputs[1].access, undefined);
      assert.equal(preClaimDetail.body.quest.spec.inputs[1].redacted, true);

      // fitGpuId query filter returns matching quest
      const fitList = await senior.req<QuestsListResponse>(
        "GET",
        `${API_PATHS.quests}?fitGpuId=${encodeURIComponent(seniorGpuId)}`,
      );
      assert.equal(fitList.status, 200);
      assert.equal(fitList.body.quests.length, 1);
      assert.equal(fitList.body.quests[0].id, qId);

      // Senior's agent submits precheck
      const precheckRes = await seniorAgent.req<PrecheckQuestResponse>(
        "POST",
        API_PATHS.questPrecheck(qId),
        {
          gpuProfileId: seniorGpuId,
          passed: true,
          items: [
            { name: "GPU 匹配", status: "pass", detail: "8×A100 80GB 充裕" },
            {
              name: "imagenet-1k",
              status: "pass",
              detail: "本地已有缓存",
              cachedLocalPath: "/mnt/shared/imagenet-1k",
            },
          ],
          cachedDatasetHits: ["imagenet-1k"],
          missingDatasets: [],
          summary: "硬件与公共数据集缓存全部命中",
        },
      );
      assert.equal(precheckRes.status, 200);
      assert.equal(precheckRes.body.precheck.passed, true);
      assert.ok(precheckRes.body.next?.includes(`/q/${qId}`));
      let ver = precheckRes.body.quest.version;

      // Agent cannot claim -> 403 HUMAN_APPROVAL_REQUIRED
      const agentClaim = await seniorAgent.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questClaim(qId),
        { plan: "tonight", gpuProfileId: seniorGpuId, version: ver },
      );
      assert.equal(agentClaim.status, 403);
      assert.equal(agentClaim.body.error.code, "HUMAN_APPROVAL_REQUIRED");
      assert.ok(agentClaim.body.error.next?.includes(`/q/${qId}`));

      // Human senior claims -> full private_data & commands unlocked for assignee!
      const claimRes = await senior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questClaim(qId),
        { plan: "tonight", gpuProfileId: seniorGpuId, note: "今晚 22 点启动", version: ver },
      );
      assert.equal(claimRes.status, 200);
      assert.equal(claimRes.body.quest.state, "claimed");
      assert.equal(claimRes.body.quest.assigneeId, seniorUser.id);
      assert.equal(claimRes.body.quest.redactedForViewer, false);
      assert.equal(
        claimRes.body.quest.spec.inputs[1].uri,
        "s3://secret-lab-bucket/splits-v2.1.tar.gz",
      );
      assert.ok(claimRes.body.quest.spec.commands.run.includes("torchrun"));
      ver = claimRes.body.quest.version;

      // Third-party viewer STILL sees redacted private data & commands
      const thirdView = await thirdParty.req<QuestDetailResponse>(
        "GET",
        API_PATHS.quest(qId),
      );
      assert.equal(thirdView.status, 200);
      assert.equal(thirdView.body.quest.redactedForViewer, true);
      assert.equal(thirdView.body.quest.spec.inputs[1].uri, undefined);
      assert.equal(thirdView.body.quest.spec.commands.run, "[接取后可见]");

      // Senior's agent updates progress
      const progRes = await seniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questProgress(qId),
        { phase: "smoking", percent: 50, step: "step 25/50" },
      );
      assert.equal(progRes.status, 200);
      assert.equal(progRes.body.quest.phase, "smoking");

      // Senior's agent auto-returns on smoke mismatch -> triggers quest_returned webhook
      const retRes = await seniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questReturn(qId),
        {
          category: "smoke_mismatch",
          phase: "smoking",
          reason: "50 step loss=8.12 超出参考区间 [4.2, 5.0]",
          logExcerpt: "step=50 loss=8.120 grad_norm=nan (INTERNAL_DETAIL)",
        },
      );
      assert.equal(retRes.status, 200);
      assert.deepEqual(retRes.body.quest.flags, ["returned"]);
      ver = retRes.body.quest.version;
      await hookReceiver.waitForCount(5);

      // Third-party viewer does NOT see returnInfo.logExcerpt
      const thirdAfterRet = await thirdParty.req<QuestDetailResponse>(
        "GET",
        API_PATHS.quest(qId),
      );
      assert.equal(thirdAfterRet.body.quest.returnInfo?.logExcerpt, undefined);
      // Owner DOES see returnInfo.logExcerpt
      const ownerAfterRet = await junior.req<QuestDetailResponse>(
        "GET",
        API_PATHS.quest(qId),
      );
      assert.ok(ownerAfterRet.body.quest.returnInfo?.logExcerpt?.includes("step=50"));

      // Junior's agent cannot call /fix -> 403 HUMAN_APPROVAL_REQUIRED
      const agentFix = await juniorAgent.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questFix(qId),
        { fixedCommit: "99aabbcc1122", fixNote: "修复 lr warmup", version: ver },
      );
      assert.equal(agentFix.status, 403);
      assert.equal(agentFix.body.error.code, "HUMAN_APPROVAL_REQUIRED");
      assert.ok(agentFix.body.error.next?.includes(`/q/${qId}`));

      // Human junior marks fixed
      const fixRes = await junior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questFix(qId),
        { fixedCommit: "99aabbcc1122", fixNote: "已修复 lr warmup 溢出", version: ver },
      );
      assert.equal(fixRes.status, 200);
      assert.deepEqual(fixRes.body.quest.flags, []);
      assert.equal(fixRes.body.quest.spec.commit, "99aabbcc1122");
      assert.equal(fixRes.body.quest.spec.revision, 3);
      ver = fixRes.body.quest.version;

      // Agent pauses; agent CANNOT resume; human owner resumes
      const pauseRes = await seniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questPause(qId),
        { reason: "临时确认学习率曲线" },
      );
      assert.equal(pauseRes.status, 200);
      assert.deepEqual(pauseRes.body.quest.flags, ["paused"]);
      ver = pauseRes.body.quest.version;

      const agentResume = await juniorAgent.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questResume(qId),
        { version: ver },
      );
      assert.equal(agentResume.status, 403);
      assert.equal(agentResume.body.error.code, "HUMAN_APPROVAL_REQUIRED");

      const humanResume = await junior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questResume(qId),
        { note: "曲线正常，继续跑", version: ver },
      );
      assert.equal(humanResume.status, 200);
      assert.deepEqual(humanResume.body.quest.flags, []);
      ver = humanResume.body.quest.version;

      // Senior's agent drafts submission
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
            acceptanceChecks: [
              { index: 0, text: "跑满 90 个 epoch", passed: true, evidence: "epochs=90" },
            ],
          },
        },
      );
      assert.equal(draftSub.status, 200);
      assert.equal(draftSub.body.quest.submission?.status, "draft");
      assert.ok(draftSub.body.next?.includes(`/q/${qId}`));
      ver = draftSub.body.quest.version;

      // Agent cannot submit, release, or cancel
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

      // Human senior submits -> reviewing + quest_submitted webhook
      const subRes = await senior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questSubmit(qId),
        { version: ver },
      );
      assert.equal(subRes.status, 200);
      assert.equal(subRes.body.quest.state, "reviewing");
      ver = subRes.body.quest.version;
      await hookReceiver.waitForCount(6);

      // Agent cannot review -> 403 HUMAN_APPROVAL_REQUIRED
      const agentReview = await juniorAgent.req<ApiErrorResponse>(
        "POST",
        API_PATHS.questReview(qId),
        { decision: "accept", version: ver },
      );
      assert.equal(agentReview.status, 403);
      assert.equal(agentReview.body.error.code, "HUMAN_APPROVAL_REQUIRED");

      // Human owner requests changes -> back to claimed -> re-submit -> accept -> done
      const reqChg = await junior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questReview(qId),
        { decision: "request_changes", reason: "请补充 PR 中的评估表", version: ver },
      );
      assert.equal(reqChg.status, 200);
      assert.equal(reqChg.body.quest.state, "claimed");
      ver = reqChg.body.quest.version;

      const resub = await senior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questSubmit(qId),
        { version: ver },
      );
      assert.equal(resub.status, 200);
      ver = resub.body.quest.version;

      const accept = await junior.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questReview(qId),
        { decision: "accept", note: "感谢师兄！", version: ver },
      );
      assert.equal(accept.status, 200);
      assert.equal(accept.body.quest.state, "done");
      assert.ok(accept.body.quest.completedAt);

      // Comment on quest
      const commentRes = await juniorAgent.req("POST", API_PATHS.questComment(qId), {
        body: "已记录最终指标，准备派生第二轮实验",
      });
      assert.equal(commentRes.status, 201);

      // Derive follow-up preserving parentQuestId & reusesEnvFrom
      const deriveRes = await juniorAgent.req<QuestMutationResponse>(
        "POST",
        API_PATHS.questDerive(qId),
        { title: "ViT-L LoRA r=16 追加实验", reusesEnv: true },
      );
      assert.equal(deriveRes.status, 201);
      assert.equal(deriveRes.body.quest.id, "LR-0002");
      assert.equal(deriveRes.body.quest.parentQuestId, "LR-0001");
      assert.equal(deriveRes.body.quest.reusesEnvFrom, "LR-0001");
      assert.equal(deriveRes.body.quest.state, "draft");

      // Delete draft works cleanly
      assert.equal(
        (await junior.req("DELETE", API_PATHS.quest(deriveRes.body.quest.id))).status,
        200,
      );

      // 7. Directed Quest Invisibility & SSE Stream Privacy Filtering
      const sseTarget = await openSseStream(baseUrl, { cookie: senior.cookie! });
      const sseThird = await openSseStream(baseUrl, { cookie: thirdParty.cookie! });

      try {
        const directedDraft = await juniorAgent.req<QuestMutationResponse>(
          "POST",
          API_PATHS.quests,
          {
            manifest: makeManifest({
              title: "指名给韩序的私有数据实验",
              mode: "directed",
              targetUserId: seniorUser.id,
            }),
            pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
          },
        );
        assert.equal(directedDraft.status, 201);
        const dirId = directedDraft.body.quest.id;

        const dirPub = await junior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questPublish(dirId),
          { version: 1 },
        );
        assert.equal(dirPub.status, 200);

        // Target senior CAN see directed quest & receives SSE event
        assert.equal((await senior.req("GET", API_PATHS.quest(dirId))).status, 200);
        await sseTarget.waitForEvent(
          (e) =>
            e.type === "quest.updated" &&
            e.questId === dirId &&
            e.eventType === "published",
        );

        // Third-party member CANNOT see directed quest (404 & omitted from list)
        assert.equal((await thirdParty.req("GET", API_PATHS.quest(dirId))).status, 404);
        const thirdList = await thirdParty.req<QuestsListResponse>("GET", API_PATHS.quests);
        assert.equal(
          thirdList.body.quests.some((q) => q.id === dirId),
          false,
        );

        // Publish an OPEN quest so we confirm sseThird is live & flushed,
        // and assert sseThird NEVER received ANY event for the directed quest or draft!
        const openDraft = await juniorAgent.req<QuestMutationResponse>(
          "POST",
          API_PATHS.quests,
          {
            manifest: makeManifest({ title: "全员可见开放对比实验", mode: "open" }),
            pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
          },
        );
        const openId = openDraft.body.quest.id;
        const openPub = await junior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questPublish(openId),
          { version: 1 },
        );
        assert.equal(openPub.status, 200);

        await sseThird.waitForEvent(
          (e) =>
            e.type === "quest.updated" &&
            e.questId === openId &&
            e.eventType === "published",
        );

        const leakedToThird = sseThird.events.filter(
          (e) =>
            e.type === "quest.updated" &&
            (e.questId === dirId || e.eventType === "created"),
        );
        assert.deepEqual(leakedToThird, []);

        // Also test release + cancel on open quest
        const c2 = await senior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questClaim(openId),
          { plan: "queued", version: openPub.body.quest.version },
        );
        assert.equal(c2.status, 200);
        const rel2 = await senior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questRelease(openId),
          { reason: "机器临时维护，先释放", version: c2.body.quest.version },
        );
        assert.equal(rel2.status, 200);
        assert.equal(rel2.body.quest.state, "open");
        assert.equal(rel2.body.quest.assigneeId, null);

        const cancel2 = await junior.req<QuestMutationResponse>(
          "POST",
          API_PATHS.questCancel(openId),
          { reason: "换方案", version: rel2.body.quest.version },
        );
        assert.equal(cancel2.status, 200);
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

  it("seeds realistic idempotent demo data covering all required personas, GPUs, and 6 quest states", () => {
    const db = openDatabase(":memory:");
    try {
      const r1 = seedDemoData(db);
      assert.equal(r1.seeded, true);
      assert.equal(r1.users, 4);
      assert.equal(r1.gpus, 2);
      assert.equal(r1.quests, 6);

      // Idempotent on second run
      const r2 = seedDemoData(db);
      assert.equal(r2.seeded, false);

      // Verify all 5 non-draft quests pass evaluateReadiness
      for (const id of ["LR-0001", "LR-0002", "LR-0003", "LR-0004", "LR-0005"]) {
        const q = getQuestById(db, id);
        assert.ok(q, `Expected seeded quest ${id}`);
        const report = evaluateReadiness(q.spec, q.pledges);
        assert.equal(
          report.ready,
          true,
          `Seeded quest ${id} failed readiness: ${report.blockers.map((b) => b.id).join(", ")}`,
        );
      }

      // Verify LR-0002 is open, derived from LR-0001 with reusesEnvFrom, and hits 陈牧's local imagenet-1k cache
      const q2 = getQuestById(db, "LR-0002")!;
      const chenmuGpu = getGpuById(db, "gpu_chenmu_a100")!;
      assert.equal(q2.state, "open");
      assert.equal(q2.parentQuestId, "LR-0001");
      assert.equal(q2.reusesEnvFrom, "LR-0001");
      const fit = matchQuestToGpu(q2, chenmuGpu);
      assert.equal(fit.hardwareFit, true);
      assert.deepEqual(fit.datasetCache.cachedHits, ["imagenet-1k"]);

      // Verify LR-0004 is claimed + returned with smoke-mismatch log tail
      const q4 = getQuestById(db, "LR-0004")!;
      assert.equal(q4.state, "claimed");
      assert.deepEqual(q4.flags, ["returned"]);
      assert.equal(q4.returnInfo?.category, "smoke_mismatch");
      assert.ok(q4.returnInfo?.logExcerpt?.includes("loss=nan"));

      // Verify LR-0005 is reviewing with PR link & self-check receipt, LR-0006 is draft
      const q5 = getQuestById(db, "LR-0005")!;
      assert.equal(q5.state, "reviewing");
      assert.equal(q5.submission?.deliverKind, "pr");
      assert.ok((q5.submission?.acceptanceChecks.length ?? 0) >= 2);

      const q6 = getQuestById(db, "LR-0006")!;
      assert.equal(q6.state, "draft");
    } finally {
      db.close();
    }
  });

  it("supports YAML draft ingestion, quest query filters, webhook update/delete, and demo login isolation", async () => {
    const db = openDatabase(":memory:");
    seedDemoData(db);
    const app = createAppServer({ db });

    try {
      const bound = await app.listen(0, "127.0.0.1");
      const chenmu = new TestClient(bound.url);
      const zhouyz = new TestClient(bound.url);

      // Login as seeded admin & junior
      const loginAdmin = await chenmu.req<AuthUserResponse>("POST", API_PATHS.authLogin, {
        username: "chenmu",
        password: "demo1234",
      });
      assert.equal(loginAdmin.status, 200);
      assert.equal(loginAdmin.body.user.role, "admin");

      const loginJunior = await zhouyz.req<AuthUserResponse>("POST", API_PATHS.authLogin, {
        username: "zhouyz",
        password: "demo1234",
      });
      assert.equal(loginJunior.status, 200);

      // Admin sees 5 quests (LR-0006 draft belongs to zhouyz and is strictly hidden)
      const adminList = await chenmu.req<QuestsListResponse>("GET", API_PATHS.quests);
      assert.equal(adminList.body.quests.length, 5);
      assert.equal(
        adminList.body.quests.some((q) => q.id === "LR-0006"),
        false,
      );

      // Junior sees all 6 quests, including own draft LR-0006
      const juniorList = await zhouyz.req<QuestsListResponse>("GET", API_PATHS.quests);
      assert.equal(juniorList.body.quests.length, 6);

      // Query filters: state, q, mine
      const openOnly = await chenmu.req<QuestsListResponse>(
        "GET",
        `${API_PATHS.quests}?state=open&q=imagenet-1k`,
      );
      assert.equal(openOnly.body.quests.length, 1);
      assert.equal(openOnly.body.quests[0].id, "LR-0002");

      const assignedToChenmu = await chenmu.req<QuestsListResponse>(
        "GET",
        `${API_PATHS.quests}?mine=assigned`,
      );
      assert.equal(assignedToChenmu.body.quests.length, 3); // LR-0001, LR-0003, LR-0005

      // Create draft directly via raw YAML -> assigned sequential ID LR-0007
      const yamlBody = `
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
`;
      const yamlDraft = await zhouyz.req<QuestMutationResponse>("POST", API_PATHS.quests, {
        yaml: yamlBody,
      });
      assert.equal(yamlDraft.status, 201);
      assert.equal(yamlDraft.body.quest.id, "LR-0007");

      // Non-draft cannot be deleted
      const delPublished = await zhouyz.req<ApiErrorResponse>(
        "DELETE",
        API_PATHS.quest("LR-0002"),
      );
      assert.equal(delPublished.status, 409);

      // Webhook PATCH & DELETE
      const wh = await chenmu.req<WebhookResponse>("POST", API_PATHS.webhooks, {
        name: "临时通知",
        provider: "generic",
        url: "http://127.0.0.1:1/unreachable",
        events: ["quest_published"],
      });
      assert.equal(wh.status, 201);
      const patched = await chenmu.req<WebhookResponse>(
        "PATCH",
        API_PATHS.webhook(wh.body.webhook.id),
        { enabled: false, name: "已暂停通知" },
      );
      assert.equal(patched.status, 200);
      assert.equal(patched.body.webhook.enabled, false);
      assert.equal(patched.body.webhook.name, "已暂停通知");
      const deleted = await chenmu.req("DELETE", API_PATHS.webhook(wh.body.webhook.id));
      assert.equal(deleted.status, 200);
    } finally {
      await app.close();
      db.close();
    }
  });
});
