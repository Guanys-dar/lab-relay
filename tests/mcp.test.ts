import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
  API_PATHS,
  type CreateInviteResponse,
  type CreateTokenResponse,
  type QuestDetailResponse,
  type QuestMutationResponse,
} from "../shared";
import { createAppServer } from "../server/app";

interface RpcEnvelope {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

class RestSession {
  cookie: string | null = null;
  constructor(private readonly baseUrl: string) {}

  async post<T = unknown>(apiPath: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.baseUrl}${apiPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as T) : (undefined as T) };
  }

  async del(apiPath: string): Promise<number> {
    const res = await fetch(`${this.baseUrl}${apiPath}`, {
      method: "DELETE",
      headers: this.cookie ? { Cookie: this.cookie } : {},
    });
    return res.status;
  }

  async get<T = unknown>(apiPath: string): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.baseUrl}${apiPath}`, {
      headers: this.cookie ? { Cookie: this.cookie } : {},
    });
    return { status: res.status, body: (await res.json()) as T };
  }
}

async function mcpPost(
  baseUrl: string,
  token: string | null,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}${API_PATHS.mcp}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(extraHeaders ?? {}),
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function mcpToolCall<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  extraHeaders?: Record<string, string>,
): Promise<{ isError: boolean; data: T }> {
  const { status, body } = await mcpPost(
    baseUrl,
    token,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    extraHeaders,
  );
  assert.equal(status, 200);
  const env = body as RpcEnvelope;
  assert.equal(env.error, undefined, `Unexpected JSON-RPC error: ${JSON.stringify(env.error)}`);
  const result = env.result as {
    isError: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent: T;
  };
  return { isError: result.isError, data: result.structuredContent };
}

const VALID_YAML = `
schemaVersion: 2
title: ViT-L LoRA r=8 图像分类实验
goal: 在 ImageNet-1k 上完成 90 epoch 训练并记录 Top-1 准确率
context: 已在单卡 4090 上验证 50 step 冒烟无报错
commit: 3f2a9c1b4d8e
repoUrl: https://github.com/zhou-lab/vit-lora
env: PyTorch 2.4 / CUDA 12.1 / uv sync --frozen
gpu:
  type: A100 80GB
  count: 4
  vramGb: 80
  diskGb: 260
  estHours: 10
  maxHours: 14
  resumable: true
  basis: 单卡 4090 实测 0.62s/step，4×A100 折算约 10 小时，显存峰值 60 GB
  humanEffort: 约 10 分钟（启动并提 PR）
inputs:
  - kind: public_dataset
    id: imagenet-1k
    version: "2024-06"
    sizeGb: 150
    sizeLabel: 150 GB
    envVar: IMAGENET_DIR
  - kind: private_data
    id: lab-splits
    version: v1.0
    sizeGb: 2
    sizeLabel: 2 GB
    uri: s3://lab-private-bucket/splits-v1.tar.gz
    access: 接取后由委托人线下发只读凭据
commands:
  prepare: uv sync --frozen
  smoke: uv run python train.py --smoke --max-steps 50 --data $IMAGENET_DIR
  run: uv run torchrun --nproc_per_node=4 train.py --resume auto --data $IMAGENET_DIR
smokeRef:
  summary: 50 step 时 loss 落在 4.2–5.0，显存 <= 68 GB
  maxMinutes: 8
deliver:
  kind: pr
  target: https://github.com/zhou-lab/vit-lora
  branch: results/vit-lora-r8
acceptance:
  - text: 跑满 90 个 epoch 并输出 metrics.json
    check: metrics.json 中 epochs == 90
deadline: "2026-12-20"
mode: open
`;

describe("Remote Streamable HTTP MCP (/mcp) 5-Tool Integration", () => {
  it("enforces Bearer auth, protocol lifecycle, exact 5 tools, secret blocking, redaction, webhooks, and idempotency", async () => {
    const receivedHooks: Array<Record<string, unknown>> = [];
    const hookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        receivedHooks.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const hookUrl = `http://127.0.0.1:${(hookServer.address() as { port: number }).port}/hook`;

    const app = createAppServer({
      dbPath: ":memory:",
      allowPrivateWebhooks: true,
      webhookRetryDelaysMs: [10],
    });

    try {
      const { url: baseUrl } = await app.listen(0, "127.0.0.1");

      // Setup users: senior (admin), junior, thirdParty
      const seniorWeb = new RestSession(baseUrl);
      await seniorWeb.post(API_PATHS.authBootstrap, {
        username: "chenmu",
        displayName: "陈牧",
        password: "password123",
      });
      const invJunior = (await seniorWeb.post<CreateInviteResponse>(API_PATHS.invites, { note: "junior" }))
        .body.invite.code;
      const invThird = (await seniorWeb.post<CreateInviteResponse>(API_PATHS.invites, { note: "third" }))
        .body.invite.code;

      const juniorWeb = new RestSession(baseUrl);
      await juniorWeb.post(API_PATHS.authRegister, {
        inviteCode: invJunior,
        username: "zhouyz",
        displayName: "周一舟",
        password: "password123",
      });

      const thirdWeb = new RestSession(baseUrl);
      await thirdWeb.post(API_PATHS.authRegister, {
        inviteCode: invThird,
        username: "xutl",
        displayName: "许听澜",
        password: "password123",
      });

      // Register webhook for gpu_idle + quest_returned
      await seniorWeb.post(API_PATHS.webhooks, {
        name: "MCP Test Hook",
        provider: "generic",
        url: hookUrl,
        events: ["gpu_idle", "quest_returned"],
      });

      // Mint personal tokens
      const seniorTok = (await seniorWeb.post<CreateTokenResponse>(API_PATHS.tokens, { name: "Senior MCP" })).body;
      const juniorTok = (await juniorWeb.post<CreateTokenResponse>(API_PATHS.tokens, { name: "Junior MCP" })).body;
      const thirdTok = (await thirdWeb.post<CreateTokenResponse>(API_PATHS.tokens, { name: "Third MCP" })).body;
      const revokedTok = (await seniorWeb.post<CreateTokenResponse>(API_PATHS.tokens, { name: "Revoked" })).body;
      assert.equal(await seniorWeb.del(API_PATHS.token(revokedTok.token.id)), 200);

      // 1. HTTP method semantics & Bearer auth enforcement
      assert.equal((await fetch(`${baseUrl}${API_PATHS.mcp}`)).status, 405);
      assert.equal((await fetch(`${baseUrl}${API_PATHS.mcp}`, { method: "DELETE" })).status, 204);
      assert.equal((await mcpPost(baseUrl, null, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
      assert.equal(
        (await mcpPost(baseUrl, "lr_invalid_token_123456", { jsonrpc: "2.0", id: 1, method: "ping" })).status,
        401,
      );
      assert.equal(
        (await mcpPost(baseUrl, revokedTok.rawToken, { jsonrpc: "2.0", id: 1, method: "ping" })).status,
        401,
      );

      // 2. initialize, notifications/initialized -> 202, ping, batch, and exact 5 tools
      for (const proto of ["2024-11-05", "2025-03-26", "2025-06-18"]) {
        const initRes = await mcpPost(baseUrl, seniorTok.rawToken, {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: proto },
        });
        assert.equal(initRes.status, 200);
        assert.equal((initRes.body as RpcEnvelope).result?.protocolVersion, proto);
      }

      const notifRes = await mcpPost(baseUrl, seniorTok.rawToken, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      assert.equal(notifRes.status, 202);

      const batchRes = await mcpPost(baseUrl, seniorTok.rawToken, [
        { jsonrpc: "2.0", id: "p", method: "ping" },
        { jsonrpc: "2.0", id: "l", method: "tools/list" },
      ]);
      assert.equal(batchRes.status, 200);
      const batchArr = batchRes.body as RpcEnvelope[];
      assert.equal(batchArr.length, 2);
      const tools = (batchArr[1].result as { tools: Array<{ name: string }> }).tools;
      assert.deepEqual(
        tools.map((t) => t.name),
        ["relay_status", "relay_gpu", "relay_draft", "relay_report", "relay_comment"],
      );

      // 3. relay_gpu: read-only, create, and update to idle_now (triggers webhook)
      const gpuEmpty = await mcpToolCall<{ gpus: unknown[] }>(baseUrl, seniorTok.rawToken, "relay_gpu", {});
      assert.equal(gpuEmpty.isError, false);
      assert.equal(gpuEmpty.data.gpus.length, 0);

      const gpuCreate = await mcpToolCall<{ action: string; gpu: { id: string; status: string } }>(
        baseUrl,
        seniorTok.rawToken,
        "relay_gpu",
        {
          label: "A100 节点",
          gpu_model: "NVIDIA A100 80GB",
          gpu_count: 8,
          vram_gb: 80,
          free_disk_gb: 1800,
          status: "busy",
          cached_datasets: ["imagenet-1k", "meta-llama/Llama-3-8B"],
        },
      );
      assert.equal(gpuCreate.isError, false);
      assert.equal(gpuCreate.data.action, "created");

      const gpuIdle = await mcpToolCall<{ action: string; gpu: { id: string; status: string } }>(
        baseUrl,
        seniorTok.rawToken,
        "relay_gpu",
        { status: "idle_now", note: "今晚 8 卡全空" },
      );
      assert.equal(gpuIdle.isError, false);
      assert.equal(gpuIdle.data.action, "updated");
      assert.equal(gpuIdle.data.gpu.status, "idle_now");
      const seniorGpuId = gpuIdle.data.gpu.id;

      // 4. relay_draft: blocks secrets & local paths, creates, updates, deduplicates via idempotency_key
      const secretDraft = await mcpToolCall<{ error: { code: string } }>(
        baseUrl,
        juniorTok.rawToken,
        "relay_draft",
        { yaml: VALID_YAML + "\n# leaked ghp_1234567890abcdefghijklmnopqrstuvwx\n" },
      );
      assert.equal(secretDraft.isError, true);
      assert.equal(secretDraft.data.error.code, "READINESS_FAILED");

      const pathDraft = await mcpToolCall<{ error: { code: string } }>(
        baseUrl,
        juniorTok.rawToken,
        "relay_draft",
        { yaml: VALID_YAML.replace("$IMAGENET_DIR", "/Users/zhou/imagenet") },
      );
      assert.equal(pathDraft.isError, true);
      assert.equal(pathDraft.data.error.code, "READINESS_FAILED");

      const createdDraft = await mcpToolCall<{
        quest: { id: string; state: string; spec: { revision: number } };
        next: { actor: string; action: string; url: string };
      }>(baseUrl, juniorTok.rawToken, "relay_draft", {
        yaml: VALID_YAML,
        idempotency_key: "mcp-draft-1",
      });
      assert.equal(createdDraft.isError, false);
      const qId = createdDraft.data.quest.id;
      assert.equal(qId, "LR-0001");
      assert.equal(createdDraft.data.next.actor, "human");
      assert.equal(createdDraft.data.next.action, "publish");
      assert.ok(createdDraft.data.next.url.includes(`#/q/${qId}`));

      // Idempotency dedup on relay_draft
      const dupDraft = await mcpToolCall<{ quest: { id: string }; replayed?: boolean }>(
        baseUrl,
        juniorTok.rawToken,
        "relay_draft",
        { yaml: VALID_YAML, idempotency_key: "mcp-draft-1" },
      );
      assert.equal(dupDraft.isError, false);
      assert.equal(dupDraft.data.quest.id, qId);
      assert.equal(dupDraft.data.replayed, true);

      // Update draft via quest_id
      const updatedDraft = await mcpToolCall<{ quest: { spec: { revision: number; title: string } } }>(
        baseUrl,
        juniorTok.rawToken,
        "relay_draft",
        {
          quest_id: qId,
          yaml: VALID_YAML.replace("r=8 图像分类实验", "r=8 图像分类基线实验"),
        },
      );
      assert.equal(updatedDraft.isError, false);
      assert.equal(updatedDraft.data.quest.spec.revision, 2);
      assert.ok(updatedDraft.data.quest.spec.title.includes("基线"));

      // Human junior publishes draft via Web API
      const pubRes = await juniorWeb.post<QuestMutationResponse>(API_PATHS.questPublish(qId), {
        pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
        version: 2,
      });
      assert.equal(pubRes.status, 200);

      // 5. relay_status: overview, match=true, and redacted single quest before claim
      const overview = await mcpToolCall<{
        user: { username: string };
        matchingOpenQuests: Array<{ quest: { id: string }; gpuMatch: { datasetCache: { cachedHits: string[] } } }>;
      }>(baseUrl, seniorTok.rawToken, "relay_status", {});
      assert.equal(overview.isError, false);
      assert.equal(overview.data.user.username, "chenmu");
      assert.equal(overview.data.matchingOpenQuests.length, 1);
      assert.deepEqual(overview.data.matchingOpenQuests[0].gpuMatch.datasetCache.cachedHits, ["imagenet-1k"]);

      const matched = await mcpToolCall<{
        quests: Array<{ quest: { id: string; redactedForViewer: boolean; spec: { commands: { run: string } } } }>;
      }>(baseUrl, seniorTok.rawToken, "relay_status", { match: true });
      assert.equal(matched.isError, false);
      assert.equal(matched.data.quests.length, 1);
      assert.equal(matched.data.quests[0].quest.redactedForViewer, true);
      assert.equal(matched.data.quests[0].quest.spec.commands.run, "[接取后可见]");

      const singleBeforeClaim = await mcpToolCall<{
        quest: { redactedForViewer: boolean; spec: { inputs: Array<{ uri?: string; redacted?: boolean }> } };
        next: { actor: string; action: string };
      }>(baseUrl, seniorTok.rawToken, "relay_status", { quest_id: qId });
      assert.equal(singleBeforeClaim.data.quest.redactedForViewer, true);
      assert.equal(singleBeforeClaim.data.quest.spec.inputs[1].uri, undefined);
      assert.equal(singleBeforeClaim.data.next.action, "claim");

      // 6. relay_report: precheck -> human claim -> progress -> return -> human fix -> submit (draft only)
      const precheck = await mcpToolCall<{
        quest: { version: number };
        next: { actor: string; action: string; url: string };
      }>(baseUrl, seniorTok.rawToken, "relay_report", {
        quest_id: qId,
        kind: "precheck",
        gpu_profile_id: seniorGpuId,
        passed: true,
        items: [{ name: "imagenet-1k", status: "pass", detail: "本地已缓存" }],
        cached_dataset_hits: ["imagenet-1k"],
        summary: "本地已有 imagenet-1k，硬件充裕",
      });
      assert.equal(precheck.isError, false);
      assert.equal(precheck.data.next.actor, "human");
      assert.equal(precheck.data.next.action, "claim");

      // Human senior clicks Claim on web
      const claimRes = await seniorWeb.post<QuestMutationResponse>(API_PATHS.questClaim(qId), {
        gpuProfileId: seniorGpuId,
        plan: "immediate",
        version: precheck.data.quest.version,
      });
      assert.equal(claimRes.status, 200);

      // Single quest now unredacted for assignee, still redacted for third party
      const singleAfterClaim = await mcpToolCall<{
        quest: { redactedForViewer: boolean; spec: { inputs: Array<{ uri?: string }> } };
      }>(baseUrl, seniorTok.rawToken, "relay_status", { quest_id: qId });
      assert.equal(singleAfterClaim.data.quest.redactedForViewer, false);
      assert.equal(singleAfterClaim.data.quest.spec.inputs[1].uri, "s3://lab-private-bucket/splits-v1.tar.gz");

      const singleThird = await mcpToolCall<{
        quest: { redactedForViewer: boolean; spec: { inputs: Array<{ uri?: string }> } };
      }>(baseUrl, thirdTok.rawToken, "relay_status", { quest_id: qId });
      assert.equal(singleThird.data.quest.redactedForViewer, true);
      assert.equal(singleThird.data.quest.spec.inputs[1].uri, undefined);

      // Progress -> localized Chinese phase summary
      const prog = await mcpToolCall<{ event: { summary: string } }>(
        baseUrl,
        seniorTok.rawToken,
        "relay_report",
        {
          quest_id: qId,
          kind: "progress",
          phase: "running",
          percent: 55,
          step: "epoch 50/90",
        },
      );
      assert.equal(prog.isError, false);
      assert.ok(prog.data.event.summary.includes("更新阶段为 正式运行（55%）"));

      // Return -> zero-debug stop-loss + triggers quest_returned webhook
      const ret = await mcpToolCall<{
        quest: { version: number; flags: string[] };
        next: { actor: string; action: string };
      }>(baseUrl, seniorTok.rawToken, "relay_report", {
        quest_id: qId,
        kind: "return",
        category: "oom",
        phase: "running",
        reason: "batch=256 显存超限",
        log_tail: "torch.OutOfMemoryError: CUDA out of memory",
      });
      assert.equal(ret.isError, false);
      assert.deepEqual(ret.data.quest.flags, ["returned"]);
      assert.equal(ret.data.next.actor, "human");
      assert.equal(ret.data.next.action, "fix");

      // Human junior fixes on web
      const fixRes = await juniorWeb.post<QuestMutationResponse>(API_PATHS.questFix(qId), {
        fixedCommit: "99aabbcc1122",
        fixNote: "调整 micro_batch=64",
        version: ret.data.quest.version,
      });
      assert.equal(fixRes.status, 200);

      // Submit via relay_report ONLY creates draftSubmission (quest stays claimed!)
      const subDraft = await mcpToolCall<{
        quest: { state: string; submission: { status: string; artifactUrl: string } };
        next: { actor: string; action: string; url: string };
      }>(baseUrl, seniorTok.rawToken, "relay_report", {
        quest_id: qId,
        kind: "submit",
        url: "https://github.com/zhou-lab/vit-lora/pull/15",
        deliver_kind: "pr",
        notes: "90 epoch 完成，val_top1=81.7%",
        actual_gpu: "4×A100 80GB",
        actual_hours: 38.4,
        acceptance_results: [{ index: 0, text: "跑满 90 个 epoch", passed: true, evidence: "epochs=90" }],
      });
      assert.equal(subDraft.isError, false);
      assert.equal(subDraft.data.quest.state, "claimed");
      assert.equal(subDraft.data.quest.submission.status, "draft");
      assert.equal(subDraft.data.next.actor, "human");
      assert.equal(subDraft.data.next.action, "submit");

      // 7. relay_comment + idempotency dedup
      const cm1 = await mcpToolCall<{ event: { id: string } }>(
        baseUrl,
        seniorTok.rawToken,
        "relay_comment",
        { quest_id: qId, body: "PR 已整理完毕，请师弟查收", idempotency_key: "mcp-cmt-1" },
      );
      const cm2 = await mcpToolCall<{ event: { id: string }; replayed?: boolean }>(
        baseUrl,
        seniorTok.rawToken,
        "relay_comment",
        { quest_id: qId, body: "PR 已整理完毕，请师弟查收", idempotency_key: "mcp-cmt-1" },
      );
      assert.equal(cm1.isError, false);
      assert.equal(cm2.data.event.id, cm1.data.event.id);
      assert.equal(cm2.data.replayed, true);

      // 8. relay_draft(from_quest) derives follow-up preserving parentQuestId & reusesEnvFrom
      const derived = await mcpToolCall<{
        quest: { id: string; parentQuestId: string; reusesEnvFrom: string; spec: { title: string } };
      }>(baseUrl, juniorTok.rawToken, "relay_draft", {
        from_quest: qId,
        title: "ViT-L LoRA r=16 追加实验",
        reuses_env: true,
      });
      assert.equal(derived.isError, false);
      assert.equal(derived.data.quest.id, "LR-0002");
      assert.equal(derived.data.quest.parentQuestId, qId);
      assert.equal(derived.data.quest.reusesEnvFrom, qId);

      // Wait briefly for async webhooks (gpu_idle + quest_returned)
      const deadline = Date.now() + 2000;
      while (receivedHooks.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const events = receivedHooks.map((h) => h.event);
      assert.ok(events.includes("gpu_idle"));
      assert.ok(events.includes("quest_returned"));

      // Confirm timeline on REST matches MCP updates
      const finalDetail = await juniorWeb.get<QuestDetailResponse>(API_PATHS.quest(qId));
      assert.ok(finalDetail.body.events.some((e) => e.type === "comment"));
    } finally {
      await new Promise<void>((resolve) => {
        hookServer.close(() => resolve());
        hookServer.closeAllConnections?.();
      });
      await app.close();
    }
  });
});
