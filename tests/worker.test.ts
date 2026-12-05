import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import {
  API_PATHS,
  type ApiErrorResponse,
  type AuthMeResponse,
  type AuthUserResponse,
  type CreateInviteResponse,
  type CreateTokenResponse,
  type QuestDetailResponse,
  type QuestMutationResponse,
} from "../shared";
import { hashPassword as nodeHashPassword, verifyPassword as nodeVerifyPassword } from "../server/auth";
import { hashPassword as workerHashPassword, verifyPassword as workerVerifyPassword } from "../worker/auth";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  WorkerEnv,
  WorkerExecutionContext,
} from "../worker/env";
import worker from "../worker/index";

/**
 * In-memory node:sqlite-backed Cloudflare D1 shim executing migrations/0001_init.sql.
 */
function createSqliteD1Shim(): { db: DatabaseSync; d1: D1Database } {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  db.exec("PRAGMA foreign_keys = ON;");
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), "migrations/0001_init.sql"),
    "utf8",
  );
  db.exec(migrationSql);

  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => {
    const bindParams = () => params.map((p) => (p === undefined ? null : p) as SQLInputValue);
    return {
      bind(...values: unknown[]) {
        return makeStmt(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const row = db.prepare(sql).get(...bindParams()) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async run(): Promise<D1Result> {
        const res = db.prepare(sql).run(...bindParams());
        return {
          results: [],
          success: true,
          meta: {
            changes: Number(res.changes),
            last_row_id: Number(res.lastInsertRowid),
          },
        };
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const rows = db.prepare(sql).all(...bindParams()) as T[];
        return { results: rows, success: true, meta: { rows_read: rows.length } };
      },
    };
  };

  const d1: D1Database = {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const out: D1Result<T>[] = [];
        for (const stmt of statements) {
          out.push((await stmt.run()) as D1Result<T>);
        }
        db.exec("COMMIT");
        return out;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
    },
  };

  return { db, d1 };
}

function createExecContext(): { ctx: WorkerExecutionContext; flush: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  const ctx: WorkerExecutionContext = {
    waitUntil(promise: Promise<unknown>) {
      // Preserve `this` binding check: ensure callers invoke ctx.waitUntil(...) directly
      if (this !== ctx) throw new TypeError("Illegal invocation: ctx was destructured");
      pending.push(promise);
    },
    passThroughOnException() {},
  };
  return {
    ctx,
    flush: async () => {
      await Promise.allSettled(pending.splice(0));
    },
  };
}

class WorkerClient {
  cookie: string | null = null;
  bearerToken: string | null = null;

  constructor(
    private readonly env: WorkerEnv,
    private readonly ctx: WorkerExecutionContext,
    private readonly origin = "https://relay.lab.example",
  ) {}

  async req<T = unknown>(
    method: string,
    reqPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; headers: Headers; body: T }> {
    const headers = new Headers(extraHeaders);
    if (this.bearerToken) headers.set("Authorization", `Bearer ${this.bearerToken}`);
    else if (this.cookie) headers.set("Cookie", this.cookie);
    if (body !== undefined) headers.set("Content-Type", "application/json");

    const request = new Request(`${this.origin}${reqPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await worker.fetch(request, this.env, this.ctx);

    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";")[0];
      this.cookie = pair.endsWith("=") ? null : pair;
    }

    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as T) : (undefined as T);
    return { status: res.status, headers: res.headers, body: parsed };
  }

  asAgent(token: string): WorkerClient {
    const c = new WorkerClient(this.env, this.ctx, this.origin);
    c.bearerToken = token;
    return c;
  }
}

const VALID_YAML = `
schemaVersion: 2
title: ViT-L LoRA r=8 Worker 端到端实验
goal: 在 ImageNet-1k 上完成 90 epoch 训练并输出 Top-1 准确率
context: 本地单卡已验证 50 step 冒烟通过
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
    access: 接取后线下发只读凭据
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

describe("Cloudflare Worker + D1 Full-Stack Integration", () => {
  it("verifies portable PBKDF2 hash compatibility between Node server and Cloudflare Worker", async () => {
    const fromNode = await nodeHashPassword("shared-secret-pw");
    assert.ok(fromNode.startsWith("pbkdf2$100000$"));
    assert.equal(await workerVerifyPassword("shared-secret-pw", fromNode), true);
    assert.equal(await workerVerifyPassword("wrong", fromNode), false);

    const fromWorker = await workerHashPassword("another-secret-pw");
    assert.ok(fromWorker.startsWith("pbkdf2$100000$"));
    assert.equal(await nodeVerifyPassword("another-secret-pw", fromWorker), true);
    assert.equal(await nodeVerifyPassword("wrong", fromWorker), false);
  });

  it("runs health, SKILL.md, 501 SSE, ASSETS, auth, all 5 /mcp tools, human lifecycle, redaction, CSRF, and waitUntil webhooks", async () => {
    const receivedHooks: Array<Record<string, unknown>> = [];
    let failCount = 1;
    const hookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        receivedHooks.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (failCount > 0) {
          failCount -= 1;
          res.writeHead(503);
          res.end("retry me");
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        }
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const hookUrl = `http://127.0.0.1:${(hookServer.address() as { port: number }).port}/hook`;

    const { db, d1 } = createSqliteD1Shim();
    const { ctx, flush } = createExecContext();
    const env: WorkerEnv = {
      DB: d1,
      RELAY_ALLOW_PRIVATE_WEBHOOKS: "0",
      RELAY_WEBHOOK_RETRY_MS: "10,20",
      ASSETS: {
        async fetch(input) {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          return new Response(`<html>SPA:${new URL(url).pathname}</html>`, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        },
      },
    };

    try {
      const admin = new WorkerClient(env, ctx);
      const junior = new WorkerClient(env, ctx);
      const third = new WorkerClient(env, ctx);

      // 1. Health, SKILL.md, datasets.example.yaml, 501 SSE, and ASSETS passthrough
      const health = await admin.req<{ ok: boolean; db: string; runtime: string; version: string }>(
        "GET",
        API_PATHS.health,
      );
      assert.equal(health.status, 200);
      assert.equal(health.body.ok, true);
      assert.equal(health.body.db, "ok");
      assert.equal(health.body.runtime, "cloudflare-workers");
      assert.equal(health.body.version, "2.1.0");

      const skillRes = await worker.fetch(new Request("https://relay.lab.example/SKILL.md"), env, ctx);
      assert.equal(skillRes.status, 200);
      assert.equal(
        (await skillRes.text()).trim(),
        fs.readFileSync(path.resolve(process.cwd(), "agent/SKILL.md"), "utf8").trim(),
      );

      const dsRes = await worker.fetch(
        new Request("https://relay.lab.example/install/datasets.example.yaml"),
        env,
        ctx,
      );
      assert.equal(dsRes.status, 200);
      assert.equal(
        (await dsRes.text()).trim(),
        fs.readFileSync(path.resolve(process.cwd(), "agent/datasets.example.yaml"), "utf8").trim(),
      );

      const sseRes = await admin.req<{ error: { code: string } }>("GET", API_PATHS.eventsStream);
      assert.equal(sseRes.status, 501);
      assert.equal(sseRes.body.error.code, "NOT_SUPPORTED");

      const spaRes = await worker.fetch(new Request("https://relay.lab.example/q/LR-0001"), env, ctx);
      assert.equal(spaRes.status, 200);
      assert.equal(await spaRes.text(), "<html>SPA:/q/LR-0001</html>");

      // 2. Bootstrap, Secure HttpOnly cookie, invite register, login, tokens
      assert.equal((await admin.req<AuthMeResponse>("GET", API_PATHS.authMe)).body.needsBootstrap, true);
      const boot = await admin.req<AuthUserResponse>("POST", API_PATHS.authBootstrap, {
        username: "chenmu",
        displayName: "陈牧",
        password: "password123",
      });
      assert.equal(boot.status, 201);
      assert.ok(boot.headers.get("set-cookie")?.includes("Secure"));
      assert.ok(boot.headers.get("set-cookie")?.includes("HttpOnly"));

      // Second bootstrap fails
      assert.equal(
        (
          await junior.req("POST", API_PATHS.authBootstrap, {
            username: "dup",
            displayName: "Dup",
            password: "password123",
          })
        ).status,
        409,
      );

      const inv1 = (await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "zhouyz" })).body.invite.code;
      const inv2 = (await admin.req<CreateInviteResponse>("POST", API_PATHS.invites, { note: "xutl" })).body.invite.code;

      assert.equal(
        (
          await junior.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
            inviteCode: inv1,
            username: "zhouyz",
            displayName: "周一舟",
            password: "password123",
          })
        ).status,
        201,
      );
      assert.equal(
        (
          await third.req<AuthUserResponse>("POST", API_PATHS.authRegister, {
            inviteCode: inv2,
            username: "xutl",
            displayName: "许听澜",
            password: "password123",
          })
        ).status,
        201,
      );

      // CSRF blocks cross-origin cookie mutation
      const csrfBlocked = await junior.req<ApiErrorResponse>(
        "POST",
        API_PATHS.quests,
        { yaml: VALID_YAML },
        { Origin: "https://evil.attacker.example" },
      );
      assert.equal(csrfBlocked.status, 403);

      // SSRF blocks private webhook by default
      assert.equal(
        (
          await admin.req("POST", API_PATHS.webhooks, {
            name: "Blocked",
            provider: "generic",
            url: "http://127.0.0.1:9999/hook",
            events: ["quest_published"],
          })
        ).status,
        400,
      );

      // Enable private webhook for local mock receiver test
      env.RELAY_ALLOW_PRIVATE_WEBHOOKS = "1";
      assert.equal(
        (
          await admin.req("POST", API_PATHS.webhooks, {
            name: "Local Hook",
            provider: "generic",
            url: hookUrl,
            events: ["quest_published", "quest_returned"],
          })
        ).status,
        201,
      );

      // Mint tokens
      const adminTok = (await admin.req<CreateTokenResponse>("POST", API_PATHS.tokens, { name: "Admin MCP" })).body.rawToken;
      const juniorTok = (await junior.req<CreateTokenResponse>("POST", API_PATHS.tokens, { name: "Junior MCP" })).body.rawToken;
      const thirdTok = (await third.req<CreateTokenResponse>("POST", API_PATHS.tokens, { name: "Third MCP" })).body.rawToken;

      const adminAgent = admin.asAgent(adminTok);
      const juniorAgent = junior.asAgent(juniorTok);
      const thirdAgent = third.asAgent(thirdTok);

      // 3. Remote /mcp auth + protocol + exact 5 tools
      assert.equal((await admin.req("POST", API_PATHS.mcp, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
      assert.equal((await adminAgent.req("GET", API_PATHS.mcp)).status, 405);
      assert.equal((await adminAgent.req("DELETE", API_PATHS.mcp)).status, 204);

      const listTools = await adminAgent.req<{ result: { tools: Array<{ name: string }> } }>(
        "POST",
        API_PATHS.mcp,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
      );
      assert.deepEqual(
        listTools.body.result.tools.map((t) => t.name),
        ["relay_status", "relay_gpu", "relay_draft", "relay_report", "relay_comment"],
      );

      const callTool = async <T = Record<string, unknown>>(
        client: WorkerClient,
        name: string,
        args: Record<string, unknown>,
      ) => {
        const res = await client.req<{ result: { isError: boolean; structuredContent: T } }>(
          "POST",
          API_PATHS.mcp,
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        );
        assert.equal(res.status, 200);
        return { isError: res.body.result.isError, data: res.body.result.structuredContent };
      };

      // 4. relay_gpu sync
      const gpuSync = await callTool<{ action: string; gpu: { id: string } }>(adminAgent, "relay_gpu", {
        label: "A100 节点",
        gpu_model: "NVIDIA A100 80GB",
        gpu_count: 8,
        vram_gb: 80,
        free_disk_gb: 1800,
        status: "idle_now",
        cached_datasets: ["imagenet-1k"],
      });
      assert.equal(gpuSync.isError, false);
      const gpuId = gpuSync.data.gpu.id;

      // 5. relay_draft secret-block + create + idempotency dedup
      const secretFail = await callTool<{ error: { code: string } }>(juniorAgent, "relay_draft", {
        yaml: VALID_YAML + "\n# token ghp_1234567890abcdefghijklmnopqrstuvwx\n",
      });
      assert.equal(secretFail.isError, true);
      assert.equal(secretFail.data.error.code, "READINESS_FAILED");

      const draft1 = await callTool<{ quest: { id: string }; next: { actor: string; action: string } }>(
        juniorAgent,
        "relay_draft",
        { yaml: VALID_YAML, idempotency_key: "w-draft-1" },
      );
      assert.equal(draft1.isError, false);
      const qId = draft1.data.quest.id;
      assert.equal(qId, "LR-0001");
      assert.equal(draft1.data.next.action, "publish");

      const draftDup = await callTool<{ quest: { id: string }; replayed?: boolean }>(
        juniorAgent,
        "relay_draft",
        { yaml: VALID_YAML, idempotency_key: "w-draft-1" },
      );
      assert.equal(draftDup.data.quest.id, qId);
      assert.equal(draftDup.data.replayed, true);

      // Agent cannot publish -> 403 HUMAN_APPROVAL_REQUIRED
      const agentPub = await juniorAgent.req<ApiErrorResponse>("POST", API_PATHS.questPublish(qId), {
        pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
        version: 1,
      });
      assert.equal(agentPub.status, 403);
      assert.equal(agentPub.body.error.code, "HUMAN_APPROVAL_REQUIRED");

      // Human publishes -> triggers waitUntil webhook (with 503 retry -> succeeds on attempt 2!)
      const pubRes = await junior.req<QuestMutationResponse>("POST", API_PATHS.questPublish(qId), {
        pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
        version: 1,
      });
      assert.equal(pubRes.status, 200);
      await flush();
      assert.equal(receivedHooks.length, 2); // 1 failed 503 + 1 retried 200!
      assert.equal(receivedHooks[1].event, "quest_published");

      // 6. relay_status match + privacy redaction before claim
      const matched = await callTool<{
        quests: Array<{ quest: { id: string; redactedForViewer: boolean; spec: { inputs: Array<{ uri?: string }> } } }>;
      }>(adminAgent, "relay_status", { match: true });
      assert.equal(matched.data.quests.length, 1);
      assert.equal(matched.data.quests[0].quest.redactedForViewer, true);
      assert.equal(matched.data.quests[0].quest.spec.inputs[1].uri, undefined);

      // 7. relay_report(precheck) -> human claim -> unredacted for assignee -> progress -> return -> human fix -> submit draft -> human submit -> human accept
      const precheck = await callTool<{ quest: { version: number }; next: { action: string } }>(
        adminAgent,
        "relay_report",
        {
          quest_id: qId,
          kind: "precheck",
          gpu_profile_id: gpuId,
          passed: true,
          items: [{ name: "imagenet-1k", status: "pass", detail: "本地已缓存" }],
          cached_dataset_hits: ["imagenet-1k"],
          summary: "就绪",
        },
      );
      assert.equal(precheck.isError, false);

      const claimRes = await admin.req<QuestMutationResponse>("POST", API_PATHS.questClaim(qId), {
        gpuProfileId: gpuId,
        plan: "immediate",
        version: precheck.data.quest.version,
      });
      assert.equal(claimRes.status, 200);
      assert.equal(claimRes.body.quest.redactedForViewer, false);
      assert.equal(claimRes.body.quest.spec.inputs[1].uri, "s3://lab-private-bucket/splits-v1.tar.gz");

      // Third-party still sees redacted via relay_status
      const thirdStatus = await callTool<{ quest: { redactedForViewer: boolean; spec: { inputs: Array<{ uri?: string }> } } }>(
        thirdAgent,
        "relay_status",
        { quest_id: qId },
      );
      assert.equal(thirdStatus.data.quest.redactedForViewer, true);
      assert.equal(thirdStatus.data.quest.spec.inputs[1].uri, undefined);

      // progress + return + fix + draft-submission
      const prog = await callTool<{ event: { summary: string } }>(adminAgent, "relay_report", {
        quest_id: qId,
        kind: "progress",
        phase: "running",
        percent: 50,
      });
      assert.ok(prog.data.event.summary.includes("更新阶段为 正式运行（50%）"));

      const ret = await callTool<{ quest: { version: number; flags: string[] } }>(adminAgent, "relay_report", {
        quest_id: qId,
        kind: "return",
        category: "oom",
        reason: "显存超限",
        log_tail: "CUDA OOM",
      });
      assert.deepEqual(ret.data.quest.flags, ["returned"]);
      await flush();
      assert.ok(receivedHooks.some((h) => h.event === "quest_returned"));

      const fix = await junior.req<QuestMutationResponse>("POST", API_PATHS.questFix(qId), {
        fixedCommit: "99aabbcc1122",
        fixNote: "减小 batch",
        version: ret.data.quest.version,
      });
      assert.equal(fix.status, 200);

      const subDraft = await callTool<{ quest: { state: string; version: number; submission: { status: string } } }>(
        adminAgent,
        "relay_report",
        {
          quest_id: qId,
          kind: "submit",
          url: "https://github.com/zhou-lab/vit-lora/pull/99",
          notes: "90 epoch 完成",
          actual_gpu: "4×A100 80GB",
          actual_hours: 38,
        },
      );
      assert.equal(subDraft.data.quest.state, "claimed");
      assert.equal(subDraft.data.quest.submission.status, "draft");

      const finalSub = await admin.req<QuestMutationResponse>("POST", API_PATHS.questSubmit(qId), {
        version: subDraft.data.quest.version,
      });
      assert.equal(finalSub.body.quest.state, "reviewing");

      const accepted = await junior.req<QuestMutationResponse>("POST", API_PATHS.questReview(qId), {
        decision: "accept",
        note: "感谢！",
        version: finalSub.body.quest.version,
      });
      assert.equal(accepted.body.quest.state, "done");

      // relay_comment + relay_draft(from_quest)
      const cmt = await callTool<{ event: { id: string } }>(adminAgent, "relay_comment", {
        quest_id: qId,
        body: "已完成交付",
        idempotency_key: "w-cmt-1",
      });
      const cmt2 = await callTool<{ event: { id: string }; replayed?: boolean }>(adminAgent, "relay_comment", {
        quest_id: qId,
        body: "已完成交付",
        idempotency_key: "w-cmt-1",
      });
      assert.equal(cmt2.data.event.id, cmt.data.event.id);
      assert.equal(cmt2.data.replayed, true);

      const derived = await callTool<{ quest: { id: string; parentQuestId: string; reusesEnvFrom: string } }>(
        juniorAgent,
        "relay_draft",
        { from_quest: qId, title: "追加 r=16 实验" },
      );
      assert.equal(derived.data.quest.id, "LR-0002");
      assert.equal(derived.data.quest.parentQuestId, qId);
      assert.equal(derived.data.quest.reusesEnvFrom, qId);

      // Final REST detail check
      const detail = await junior.req<QuestDetailResponse>("GET", API_PATHS.quest(qId));
      assert.equal(detail.status, 200);
      assert.equal(detail.body.quest.state, "done");
    } finally {
      await flush();
      await new Promise<void>((resolve) => {
        hookServer.close(() => resolve());
        hookServer.closeAllConnections?.();
      });
      db.close();
    }
  });
});
