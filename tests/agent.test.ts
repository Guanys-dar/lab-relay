import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import {
  deriveFollowUpManifest,
  serializeRelayYaml,
  type GpuProfile,
  type Quest,
  type RelayManifest,
  type User,
} from "../shared";
import { RelayClient } from "../agent/client";
import {
  listAvailableDatasetIds,
  parseDatasetsYaml,
  resolveLocalDatasets,
  toDatasetEnvVarName,
} from "../agent/datasets";
import {
  runPublisherPreflight,
  runQuestExecution,
  runReceiverPrecheck,
} from "../agent/preflight";

const EXPECTED_MCP_TOOL_NAMES = [
  "relay_whoami",
  "relay_todo",
  "relay_quest_list",
  "relay_quest_get",
  "relay_quest_match",
  "relay_quest_draft",
  "relay_quest_derive",
  "relay_gpu_sync",
  "relay_quest_precheck",
  "relay_quest_progress",
  "relay_quest_return",
  "relay_quest_draft_submission",
  "relay_quest_comment",
];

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
      diskGb: 200,
      estHours: 6,
      maxHours: 10,
      resumable: true,
      basis: "单卡 4090 实测 0.64s/step，4×A100 折算约 6 小时，显存峰值 64 GB",
      humanEffort: "约 10 分钟（启动命令并提 PR）",
    },
    inputs: [
      {
        kind: "public_dataset",
        id: "ImageNet-1k",
        version: "2024-06",
        sizeGb: 150,
        sizeLabel: "150 GB",
        envVar: "IMAGENET_DIR",
      },
      {
        kind: "private_data",
        id: "lab-splits",
        version: "v2",
        sizeGb: 2,
        sizeLabel: "2 GB",
        uri: "s3://lab-bucket/splits-v2.tar.gz",
        access: "接取后由委托人线下发只读凭据",
      },
    ],
    commands: {
      prepare: "echo prepare_ok",
      smoke: "echo 'loss_at_50=4.60'",
      run: "echo run_ok",
      verify: "echo verify_ok",
    },
    smokeRef: {
      summary: "50 step 时 loss 落在 4.2-5.0，显存 <= 72 GB",
      maxMinutes: 5,
      metrics: {
        loss_at_50: [4.2, 5.0],
      },
    },
    deliver: {
      kind: "pr",
      target: "https://github.com/zhou-lab/vit-lora",
      branch: "results/vit-lora-r8",
    },
    acceptance: [
      { text: "跑满 90 个 epoch 并输出最终指标", check: "outputs/metrics.json 存在" },
    ],
    deadline: "2026-12-20",
    mode: "open",
    ...overrides,
  };
}

function makeQuest(overrides: Partial<Quest> = {}): Quest {
  const manifest = makeManifest();
  return {
    id: "LR-0001",
    ownerId: "user-junior",
    ownerName: "周一舟",
    assigneeId: "user-senior",
    assigneeName: "陈牧",
    assigneeGpuId: "gpu-a100",
    state: "claimed",
    phase: "preparing",
    flags: [],
    claimPlan: "immediate",
    claimNote: null,
    version: 3,
    spec: { ...manifest, revision: 1 },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: null,
    returnInfo: null,
    progress: null,
    submission: null,
    createdAt: "2026-12-05T10:00:00Z",
    updatedAt: "2026-12-05T10:00:00Z",
    publishedAt: "2026-12-05T10:05:00Z",
    claimedAt: "2026-12-05T10:10:00Z",
    completedAt: null,
    ...overrides,
  };
}

interface RecordedRequest {
  method: string;
  path: string;
  auth?: string;
  body: Record<string, unknown> | null;
}

interface StubRelayServer {
  url: string;
  requests: RecordedRequest[];
  quests: Map<string, Quest>;
  gpus: GpuProfile[];
  user: User;
  close: () => Promise<void>;
}

async function startStubRelayServer(): Promise<StubRelayServer> {
  const requests: RecordedRequest[] = [];
  const user: User = {
    id: "user-senior",
    username: "chenmu",
    displayName: "陈牧",
    role: "admin",
    title: "博四 · 视觉组",
    createdAt: "2026-12-01T00:00:00Z",
  };
  const gpus: GpuProfile[] = [
    {
      id: "gpu-a100",
      userId: "user-senior",
      ownerName: "陈牧",
      label: "8卡A100节点",
      gpuModel: "A100 80GB",
      gpuCount: 8,
      vramGb: 80,
      freeDiskGb: 1500,
      status: "idle_now",
      note: "今晚空闲",
      cachedDatasets: ["imagenet-1k"],
      visible: true,
      updatedAt: "2026-12-05T12:00:00Z",
      updatedVia: "agent",
    },
  ];

  const quests = new Map<string, Quest>();
  quests.set("LR-0001", makeQuest({ id: "LR-0001", state: "claimed" }));
  quests.set(
    "LR-0010",
    makeQuest({
      id: "LR-0010",
      state: "open",
      assigneeId: null,
      assigneeName: null,
      phase: null,
      claimPlan: null,
      claimedAt: null,
    }),
  );

  let nextQuestNum = 20;

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let body: Record<string, unknown> | null = null;
    if (rawBody.trim()) {
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }

    requests.push({
      method,
      path: pathname,
      auth: req.headers.authorization,
      body,
    });

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };

    if (method === "GET" && pathname === "/api/auth/me") {
      if (req.headers.authorization !== "Bearer lr_test_token_1234567890") {
        sendJson(200, { user: null, needsBootstrap: false });
        return;
      }
      sendJson(200, { user, needsBootstrap: false });
      return;
    }

    if (method === "GET" && pathname === "/api/gpus") {
      sendJson(200, { gpus });
      return;
    }

    if (method === "POST" && pathname === "/api/gpus") {
      const gpu: GpuProfile = {
        id: `gpu-${gpus.length + 1}`,
        userId: user.id,
        ownerName: user.displayName,
        gpuModel: String(body?.gpuModel ?? "A100"),
        gpuCount: Number(body?.gpuCount ?? 1),
        vramGb: Number(body?.vramGb ?? 80),
        freeDiskGb: Number(body?.freeDiskGb ?? 500),
        status: (body?.status as GpuProfile["status"]) ?? "idle_now",
        cachedDatasets: Array.isArray(body?.cachedDatasets)
          ? (body.cachedDatasets as string[])
          : [],
        visible: body?.visible !== false,
        updatedAt: new Date().toISOString(),
        updatedVia: "agent",
      };
      gpus.push(gpu);
      sendJson(201, { gpu });
      return;
    }

    const gpuPatch = /^\/api\/gpus\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && gpuPatch) {
      const target = gpus.find((g) => g.id === gpuPatch[1]);
      if (!target) {
        sendJson(404, { error: { code: "NOT_FOUND", message: "GPU not found" } });
        return;
      }
      Object.assign(target, body, { updatedAt: new Date().toISOString(), updatedVia: "agent" });
      sendJson(200, { gpu: target });
      return;
    }

    if (method === "GET" && pathname === "/api/quests") {
      const stateFilter = parsedUrl.searchParams.get("state");
      const list = Array.from(quests.values()).filter((q) =>
        stateFilter ? q.state === stateFilter : true,
      );
      sendJson(200, { quests: list });
      return;
    }

    if (method === "POST" && pathname === "/api/quests") {
      const id = `LR-${String(nextQuestNum++).padStart(4, "0")}`;
      const manifest = (body?.manifest as RelayManifest | undefined) ?? makeManifest();
      const created = makeQuest({
        id,
        ownerId: user.id,
        ownerName: user.displayName,
        assigneeId: null,
        assigneeName: null,
        state: "draft",
        phase: null,
        version: 1,
        spec: { ...manifest, revision: 1 },
      });
      quests.set(id, created);
      sendJson(201, {
        quest: created,
        next: `草稿已创建，请到网页确认发布`,
      });
      return;
    }

    const questMatch = /^\/api\/quests\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname);
    if (questMatch) {
      const questId = decodeURIComponent(questMatch[1]);
      const action = questMatch[2];
      const quest = quests.get(questId);
      if (!quest) {
        sendJson(404, { error: { code: "NOT_FOUND", message: `Quest ${questId} not found` } });
        return;
      }

      if (method === "GET" && !action) {
        sendJson(200, {
          quest,
          events: [],
          readiness: { ready: true, checks: [], blockers: [], warnings: [], findings: [] },
        });
        return;
      }

      if (method === "POST" && action === "precheck") {
        const precheck = {
          id: "pre-1",
          actorId: user.id,
          actorName: user.displayName,
          passed: Boolean(body?.passed),
          items: Array.isArray(body?.items) ? body.items : [],
          cachedDatasetHits: Array.isArray(body?.cachedDatasetHits)
            ? body.cachedDatasetHits
            : [],
          missingDatasets: Array.isArray(body?.missingDatasets) ? body.missingDatasets : [],
          summary: String(body?.summary ?? ""),
          createdAt: new Date().toISOString(),
          via: "agent" as const,
        };
        quest.latestPrecheck = precheck;
        sendJson(200, { quest, precheck, next: "请前往网页确认接取" });
        return;
      }

      if (method === "POST" && action === "progress") {
        quest.phase = (body?.phase as Quest["phase"]) ?? quest.phase;
        quest.progress = {
          phase: quest.phase ?? "running",
          percent: typeof body?.percent === "number" ? body.percent : undefined,
          step: typeof body?.step === "string" ? body.step : undefined,
          updatedAt: new Date().toISOString(),
          updatedVia: "agent",
        };
        quest.version += 1;
        sendJson(200, { quest });
        return;
      }

      if (method === "POST" && action === "return") {
        quest.flags = ["returned"];
        quest.returnInfo = {
          category: (body?.category as Quest["returnInfo"] extends infer R
            ? R extends { category: infer C }
              ? C
              : never
            : never) ?? "code_error",
          phase: (body?.phase as Quest["phase"]) ?? quest.phase ?? "smoking",
          reason: String(body?.reason ?? ""),
          logExcerpt: typeof body?.logExcerpt === "string" ? body.logExcerpt : undefined,
          returnedBy: user.id,
          returnedAt: new Date().toISOString(),
          via: "agent",
        };
        quest.version += 1;
        sendJson(200, { quest });
        return;
      }

      if (method === "POST" && action === "draft-submission") {
        const sub = body?.submission as Record<string, unknown>;
        quest.phase = "collecting";
        quest.submission = {
          status: "draft",
          deliverKind: (sub?.deliverKind as "pr" | "link" | "other") ?? "pr",
          artifactUrl: String(sub?.artifactUrl ?? ""),
          summary: String(sub?.summary ?? ""),
          actualCommit: String(sub?.actualCommit ?? quest.spec.commit),
          gpuUsed: String(sub?.gpuUsed ?? "4×A100"),
          actualGpuHours: typeof sub?.actualGpuHours === "number" ? sub.actualGpuHours : undefined,
          acceptanceChecks: Array.isArray(sub?.acceptanceChecks)
            ? (sub.acceptanceChecks as Quest["submission"] extends infer S
                ? S extends { acceptanceChecks: infer A }
                  ? A
                  : never
                : never)
            : [],
          draftedBy: user.id,
          draftedAt: new Date().toISOString(),
          draftedVia: "agent",
        };
        quest.version += 1;
        sendJson(200, { quest });
        return;
      }

      if (method === "POST" && action === "derive") {
        const derivedId = `LR-${String(nextQuestNum++).padStart(4, "0")}`;
        const derivedManifest = deriveFollowUpManifest(quest, {
          title: typeof body?.title === "string" ? body.title : undefined,
          commit: typeof body?.commit === "string" ? body.commit : undefined,
          reusesEnv: typeof body?.reusesEnv === "boolean" ? body.reusesEnv : true,
        });
        const derived = makeQuest({
          id: derivedId,
          ownerId: user.id,
          ownerName: user.displayName,
          assigneeId: null,
          assigneeName: null,
          state: "draft",
          phase: null,
          version: 1,
          parentQuestId: derivedManifest.parentQuestId ?? quest.id,
          reusesEnvFrom: derivedManifest.reusesEnvFrom ?? null,
          spec: { ...derivedManifest, revision: 1 },
        });
        quests.set(derivedId, derived);
        sendJson(201, { quest: derived });
        return;
      }

      if (method === "POST" && action === "comment") {
        sendJson(201, {
          event: {
            id: "evt-1",
            questId,
            actorId: user.id,
            type: "comment",
            summary: String(body?.body ?? ""),
            via: "agent",
            createdAt: new Date().toISOString(),
          },
        });
        return;
      }
    }

    sendJson(404, { error: { code: "NOT_FOUND", message: `Unhandled ${method} ${pathname}` } });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    quests,
    gpus,
    user,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("agent/datasets local cache mapper", () => {
  let tmpDir = "";
  let imagenetDir = "";
  let llamaDir = "";
  let datasetsFile = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-ds-"));
    imagenetDir = path.join(tmpDir, "imagenet-1k");
    llamaDir = path.join(tmpDir, "llama-3-8b");
    fs.mkdirSync(imagenetDir, { recursive: true });
    fs.mkdirSync(llamaDir, { recursive: true });

    datasetsFile = path.join(tmpDir, "datasets.yaml");
    fs.writeFileSync(
      datasetsFile,
      `datasets:
  imagenet-1k:
    path: ${imagenetDir}
    note: 共享盘镜像
    aliases:
      - ILSVRC2012
  meta-llama/Llama-3-8B: ${llamaDir}
  nuscenes-v1.0:
    path: ${path.join(tmpDir, "missing-nuscenes")}
`,
      "utf8",
    );
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("normalizes dataset IDs, aliases, env var names, and resolves hits with saved GB", () => {
    assert.equal(toDatasetEnvVarName("ImageNet-1k"), "RELAY_DATASET_IMAGENET_1K");
    assert.equal(
      toDatasetEnvVarName("meta-llama/Llama-3-8B"),
      "RELAY_DATASET_META_LLAMA_LLAMA_3_8B",
    );

    const parsed = parseDatasetsYaml(fs.readFileSync(datasetsFile, "utf8"));
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.entries.length, 3);

    // Only directories existing on disk are listed as available for gpu sync
    const availableIds = listAvailableDatasetIds(datasetsFile);
    assert.deepEqual(availableIds, ["imagenet-1k", "meta-llama/Llama-3-8B"]);

    const res = resolveLocalDatasets(
      [
        {
          kind: "public_dataset",
          id: "ImageNet-1k",
          version: "2024",
          sizeGb: 150,
          sizeLabel: "150 GB",
          envVar: "IMAGENET_DIR",
        },
        {
          kind: "public_dataset",
          id: "ILSVRC2012",
          version: "2012",
          sizeGb: 10,
          sizeLabel: "10 GB",
        },
        {
          kind: "public_dataset",
          id: "nuscenes-v1.0",
          version: "v1.0",
          sizeGb: 350,
          sizeLabel: "350 GB",
        },
        {
          kind: "public_dataset",
          id: "cifar-100",
          version: "1.0",
          sizeGb: 1,
          sizeLabel: "1 GB",
        },
        {
          kind: "private_data",
          id: "lab-splits",
          version: "v2",
          sizeGb: 2,
          sizeLabel: "2 GB",
        },
      ],
      datasetsFile,
    );

    assert.equal(res.hits.length, 2);
    assert.equal(res.hits[0].localPath, imagenetDir);
    assert.equal(res.envMap.RELAY_DATASET_IMAGENET_1K, imagenetDir);
    assert.equal(res.envMap.IMAGENET_DIR, imagenetDir);
    assert.equal(res.envMap.RELAY_DATASET_ILSVRC2012, imagenetDir);
    assert.equal(res.savedDownloadGb, 160);
    assert.equal(res.savedDownloadBytes, Math.round(160 * 1024 * 1024 * 1024));

    assert.equal(res.missing.length, 2);
    const nu = res.missing.find((m) => m.id === "nuscenes-v1.0");
    assert.equal(nu?.reason, "path_not_found");
    const cifar = res.missing.find((m) => m.id === "cifar-100");
    assert.equal(cifar?.reason, "unmapped");
  });
});

describe("agent/preflight publisher validation & local smoke", () => {
  let tmpDir = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-pub-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks secrets and hardcoded local paths without running smoke", async () => {
    const badManifest = makeManifest({
      commands: {
        smoke: "HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz123456 python train.py --data /Users/alice/data",
        run: "python train.py --key sk-proj-1234567890abcdefghijklmnop --cache /home/bob/cache",
      },
    });
    const res = await runPublisherPreflight({
      yamlText: serializeRelayYaml(badManifest),
      cwd: tmpDir,
      runSmoke: true,
    });

    assert.equal(res.ok, false);
    assert.ok(res.secretFindings.length >= 2);
    assert.ok(res.localPathFindings.length >= 2);
    assert.equal(res.smoke, undefined);
  });

  it("validates clean relay.yaml and executes local smoke command capturing timing & redacted tail", async () => {
    const okManifest = makeManifest({
      commands: {
        smoke: "echo 'smoke_ok loss_at_50=4.55'",
        run: "echo full_run",
      },
    });
    const filePath = path.join(tmpDir, "relay.yaml");
    fs.writeFileSync(filePath, serializeRelayYaml(okManifest), "utf8");

    const res = await runPublisherPreflight({
      filePath,
      cwd: tmpDir,
      pledges: { codeDebuggedAndSmokePassed: true, dependenciesAccessible: true },
      runSmoke: true,
      smokeTimeoutMs: 10_000,
    });

    assert.equal(res.ok, true);
    assert.equal(res.parseErrors.length, 0);
    assert.equal(res.secretFindings.length, 0);
    assert.equal(res.localPathFindings.length, 0);
    assert.equal(res.readiness?.ready, true);
    assert.equal(res.smoke?.ok, true);
    assert.equal(res.smoke?.exitCode, 0);
    assert.ok((res.smoke?.elapsedSeconds ?? -1) >= 0);
    assert.ok(res.smoke?.tail.includes("smoke_ok"));
  });
});

describe("agent/preflight receiver precheck & guarded stop-loss runner", () => {
  let stub: StubRelayServer;
  let tmpDir = "";
  let imagenetDir = "";
  let datasetsFile = "";

  before(async () => {
    stub = await startStubRelayServer();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-run-"));
    imagenetDir = path.join(tmpDir, "cached-imagenet");
    fs.mkdirSync(imagenetDir, { recursive: true });
    datasetsFile = path.join(tmpDir, "datasets.yaml");
    fs.writeFileSync(datasetsFile, `datasets:\n  imagenet-1k: ${imagenetDir}\n`, "utf8");
  });

  after(async () => {
    await stub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("produces structured PrecheckItem[] with hardware check and local dataset cache hit", () => {
    const quest = makeQuest({ state: "open" });
    const passCheck = runReceiverPrecheck(quest, {
      datasetsFile,
      hardwareOverrides: { gpuModel: "A100 80GB", gpuCount: 8, vramGb: 80, freeDiskGb: 1000 },
    });
    assert.equal(passCheck.passed, true);
    assert.deepEqual(passCheck.cachedDatasetHits, ["ImageNet-1k"]);
    const dsItem = passCheck.items.find((i) => i.name.includes("ImageNet-1k"));
    assert.equal(dsItem?.status, "pass");
    assert.equal(dsItem?.cachedLocalPath, imagenetDir);

    const failCheck = runReceiverPrecheck(quest, {
      datasetsFile,
      hardwareOverrides: { gpuModel: "RTX 4090", gpuCount: 1, vramGb: 24, freeDiskGb: 50 },
    });
    assert.equal(failCheck.passed, false);
    assert.ok(failCheck.items.some((i) => i.status === "fail"));
  });

  it("aborts immediately on smoke failure, calls /return with redacted logs, and NEVER executes run", async () => {
    stub.requests.length = 0;
    const workdir = path.join(tmpDir, "case-oom");
    fs.mkdirSync(workdir, { recursive: true });
    const sentinel = path.join(workdir, "sentinel_must_not_exist.txt");

    const quest = makeQuest({
      id: "LR-0001",
      state: "claimed",
      flags: [],
      spec: {
        ...makeManifest({
          commands: {
            smoke:
              "echo 'torch.OutOfMemoryError: CUDA out of memory (leak hf_1234567890abcdefghijklmnop)' >&2; exit 1",
            run: `echo RAN > "${sentinel}"`,
          },
        }),
        revision: 1,
      },
    });
    stub.quests.set("LR-0001", quest);

    const client = new RelayClient({ url: stub.url, token: "lr_test_token_1234567890" });
    const result = await runQuestExecution(client, quest, {
      workdir,
      datasetsFile,
      hardwareOverrides: { gpuModel: "A100 80GB", gpuCount: 4, vramGb: 80, freeDiskGb: 500 },
    });

    assert.equal(result.status, "returned");
    if (result.status !== "returned") return;
    assert.equal(result.failedStage, "smoke");
    assert.equal(result.category, "oom");
    assert.equal(fs.existsSync(sentinel), false, "run command must NEVER execute after smoke fails");

    const returnReq = stub.requests.find(
      (r) => r.method === "POST" && r.path === "/api/quests/LR-0001/return",
    );
    assert.ok(returnReq, "must call POST /api/quests/:id/return");
    assert.equal(returnReq.body?.category, "oom");
    const excerpt = String(returnReq.body?.logExcerpt ?? "");
    assert.ok(excerpt.includes("[REDACTED_TOKEN]"));
    assert.equal(excerpt.includes("hf_1234567890abcdefghijklmnop"), false);
    assert.ok(excerpt.includes("[Environment Snapshot]"));

    const draftSubReq = stub.requests.find((r) => r.path.endsWith("/draft-submission"));
    assert.equal(draftSubReq, undefined);
  });

  it("aborts immediately on smoke metric out-of-range and NEVER executes run", async () => {
    stub.requests.length = 0;
    const workdir = path.join(tmpDir, "case-metric");
    fs.mkdirSync(workdir, { recursive: true });
    const sentinel = path.join(workdir, "sentinel_metric.txt");

    const quest = makeQuest({
      id: "LR-0001",
      state: "claimed",
      flags: [],
      spec: {
        ...makeManifest({
          commands: {
            smoke: "echo 'step=50 loss_at_50=9.42'",
            run: `echo RAN > "${sentinel}"`,
          },
          smokeRef: {
            summary: "loss_at_50 in [4.2, 5.0]",
            metrics: { loss_at_50: [4.2, 5.0] },
          },
        }),
        revision: 1,
      },
    });
    stub.quests.set("LR-0001", quest);

    const client = new RelayClient({ url: stub.url, token: "lr_test_token_1234567890" });
    const result = await runQuestExecution(client, quest, {
      workdir,
      datasetsFile,
      hardwareOverrides: { gpuModel: "A100 80GB", gpuCount: 4, vramGb: 80, freeDiskGb: 500 },
    });

    assert.equal(result.status, "returned");
    if (result.status !== "returned") return;
    assert.equal(result.category, "smoke_mismatch");
    assert.equal(fs.existsSync(sentinel), false);
  });

  it("executes prepare -> smoke -> run -> verify with injected dataset env vars and uploads draft-submission", async () => {
    stub.requests.length = 0;
    const workdir = path.join(tmpDir, "case-pass");
    fs.mkdirSync(workdir, { recursive: true });
    const artifactFile = path.join(workdir, "metrics.json");

    const quest = makeQuest({
      id: "LR-0001",
      state: "claimed",
      flags: [],
      spec: {
        ...makeManifest({
          commands: {
            prepare: "echo prepare_done",
            smoke: `test "$RELAY_DATASET_IMAGENET_1K" = "${imagenetDir}" && test "$IMAGENET_DIR" = "${imagenetDir}" && echo 'loss_at_50=4.65'`,
            run: `echo '{"epochs":90,"val_top1":81.4}' > "${artifactFile}"`,
            verify: `test -f "${artifactFile}" && echo 'verified_ok'`,
          },
        }),
        revision: 1,
      },
    });
    stub.quests.set("LR-0001", quest);

    const client = new RelayClient({ url: stub.url, token: "lr_test_token_1234567890" });
    const result = await runQuestExecution(client, quest, {
      workdir,
      datasetsFile,
      deliverUrl: "https://github.com/zhou-lab/vit-lora/pull/42",
      hardwareOverrides: { gpuModel: "A100 80GB", gpuCount: 4, vramGb: 80, freeDiskGb: 500 },
    });

    assert.equal(result.status, "draft_submitted");
    if (result.status !== "draft_submitted") return;
    assert.equal(result.submission.artifactUrl, "https://github.com/zhou-lab/vit-lora/pull/42");
    assert.equal(result.submission.acceptanceChecks[0].passed, true);
    assert.ok(result.webUrl.endsWith("/#/q/LR-0001"));

    const progressReqs = stub.requests.filter(
      (r) => r.method === "POST" && r.path === "/api/quests/LR-0001/progress",
    );
    const reportedPhases = progressReqs.map((r) => r.body?.phase);
    assert.ok(reportedPhases.includes("preparing"));
    assert.ok(reportedPhases.includes("smoking"));
    assert.ok(reportedPhases.includes("running"));
    assert.ok(reportedPhases.includes("collecting"));

    const draftSubReq = stub.requests.find(
      (r) => r.method === "POST" && r.path === "/api/quests/LR-0001/draft-submission",
    );
    assert.ok(draftSubReq, "must call POST /api/quests/:id/draft-submission");
    assert.equal(
      stub.requests.some((r) => r.path.endsWith("/submit")),
      false,
      "agent must NEVER call human-only /submit",
    );
  });
});

interface McpTestClient {
  request: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  notify: (method: string, params?: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

function spawnMcpStdioClient(options: {
  url: string;
  token: string;
  datasetsFile: string;
  framing: "jsonl" | "content-length";
}): McpTestClient {
  const tsxBin = path.resolve(
    process.cwd(),
    "node_modules",
    ".bin",
    process.platform === "win32" ? "tsx.cmd" : "tsx",
  );
  const child = spawn(tsxBin, [path.resolve(process.cwd(), "agent/mcp.ts")], {
    env: {
      ...process.env,
      RELAY_URL: options.url,
      RELAY_TOKEN: options.token,
      RELAY_DATASETS_FILE: options.datasetsFile,
      RELAY_GPU_MODEL: "A100 80GB",
      RELAY_GPU_COUNT: "8",
      RELAY_GPU_VRAM_GB: "80",
      RELAY_FREE_DISK_GB: "1200",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  let buf = Buffer.alloc(0);
  let stderrText = "";

  child.stderr.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });

  const handleMessage = (raw: string) => {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const id = parsed.id as number | undefined;
    if (typeof id === "number" && pending.has(id)) {
      const entry = pending.get(id)!;
      pending.delete(id);
      entry.resolve(parsed);
    }
  };

  child.stdout.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      if (options.framing === "content-length") {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep === -1) break;
        const header = buf.subarray(0, sep).toString("ascii");
        const m = /content-length\s*:\s*(\d+)/i.exec(header);
        if (!m) break;
        const len = Number.parseInt(m[1], 10);
        const start = sep + 4;
        if (buf.length < start + len) break;
        const body = buf.subarray(start, start + len).toString("utf8");
        buf = buf.subarray(start + len);
        handleMessage(body);
      } else {
        const nl = buf.indexOf(0x0a);
        if (nl === -1) break;
        const line = buf.subarray(0, nl).toString("utf8").trim();
        buf = buf.subarray(nl + 1);
        if (line) handleMessage(line);
      }
    }
  });

  child.on("exit", (code) => {
    for (const [, waiter] of pending) {
      waiter.reject(new Error(`MCP process exited early (code=${code}): ${stderrText}`));
    }
    pending.clear();
  });

  const sendRaw = (payload: Record<string, unknown>) => {
    const json = JSON.stringify(payload);
    if (options.framing === "content-length") {
      child.stdin.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
    } else {
      child.stdin.write(`${json}\n`);
    }
  };

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP request ${method} timed out. stderr=${stderrText}`));
        }, 10_000);
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        sendRaw({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
      });
    },
    notify(method, params) {
      sendRaw({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
    },
    close() {
      return new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
        child.stdin.end();
      });
    },
  };
}

describe("agent/mcp.ts real stdio server", () => {
  let stub: StubRelayServer;
  let tmpDir = "";
  let imagenetDir = "";
  let datasetsFile = "";

  before(async () => {
    stub = await startStubRelayServer();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-mcp-"));
    imagenetDir = path.join(tmpDir, "imagenet");
    fs.mkdirSync(imagenetDir, { recursive: true });
    datasetsFile = path.join(tmpDir, "datasets.yaml");
    fs.writeFileSync(datasetsFile, `datasets:\n  imagenet-1k: ${imagenetDir}\n`, "utf8");
  });

  after(async () => {
    await stub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports newline-delimited JSON-RPC: initialize, tools/list (all 13 tools), and live tools/call", async () => {
    const mcp = spawnMcpStdioClient({
      url: stub.url,
      token: "lr_test_token_1234567890",
      datasetsFile,
      framing: "jsonl",
    });

    try {
      // 1. initialize
      const initRes = await mcp.request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      const initResult = initRes.result as Record<string, unknown>;
      assert.equal(initResult.protocolVersion, "2024-11-05");
      assert.equal((initResult.serverInfo as Record<string, unknown>).name, "lab-relay");

      mcp.notify("notifications/initialized");

      // 2. ping
      const pingRes = await mcp.request("ping");
      assert.deepEqual(pingRes.result, {});

      // 3. tools/list — verify all 13 tools
      const listRes = await mcp.request("tools/list");
      const tools = ((listRes.result as Record<string, unknown>).tools as Array<{
        name: string;
        inputSchema: { type: string };
      }>);
      assert.equal(tools.length, 13);
      const toolNames = tools.map((t) => t.name);
      for (const expected of EXPECTED_MCP_TOOL_NAMES) {
        assert.ok(toolNames.includes(expected), `missing MCP tool: ${expected}`);
      }

      // 4. tools/call -> relay_whoami
      const whoamiRes = await mcp.request("tools/call", {
        name: "relay_whoami",
        arguments: {},
      });
      const whoamiPayload = JSON.parse(
        ((whoamiRes.result as { content: Array<{ text: string }> }).content[0].text),
      ) as Record<string, unknown>;
      assert.equal((whoamiPayload.user as User).username, "chenmu");
      assert.equal((whoamiPayload.localCachedDatasets as unknown[]).length, 1);

      // 5. tools/call -> relay_quest_draft blocks secret leak BEFORE hitting API
      const beforePostCount = stub.requests.filter(
        (r) => r.method === "POST" && r.path === "/api/quests",
      ).length;
      const secretDraftRes = await mcp.request("tools/call", {
        name: "relay_quest_draft",
        arguments: {
          yaml: serializeRelayYaml(
            makeManifest({
              commands: {
                smoke: "HF_TOKEN=hf_1234567890abcdefghijklmnop python smoke.py",
                run: "python run.py",
              },
            }),
          ),
        },
      });
      assert.equal((secretDraftRes.result as { isError?: boolean }).isError, true);
      const afterPostCount = stub.requests.filter(
        (r) => r.method === "POST" && r.path === "/api/quests",
      ).length;
      assert.equal(afterPostCount, beforePostCount, "secret leak must block upload");

      // 6. tools/call -> relay_quest_draft succeeds for clean YAML
      const cleanDraftRes = await mcp.request("tools/call", {
        name: "relay_quest_draft",
        arguments: {
          yaml: serializeRelayYaml(makeManifest()),
        },
      });
      assert.notEqual((cleanDraftRes.result as { isError?: boolean }).isError, true);
      const draftData = JSON.parse(
        (cleanDraftRes.result as { content: Array<{ text: string }> }).content[0].text,
      ) as Record<string, unknown>;
      assert.ok(String(draftData.webUrl).includes("/#/q/LR-"));
      assert.ok(String(draftData.next).includes("发布"));
      assert.ok(String(draftData.next).includes(String(draftData.webUrl)));

      // 7. tools/call -> relay_quest_match finds open quest with local ImageNet-1k cache hit
      const matchRes = await mcp.request("tools/call", {
        name: "relay_quest_match",
        arguments: { state: "open" },
      });
      const matchData = JSON.parse(
        (matchRes.result as { content: Array<{ text: string }> }).content[0].text,
      ) as { matches: Array<{ questId: string; match: { compatible: boolean; datasetCache: { cachedHits: string[]; savedDownloadGb: number } } }> };
      const openMatch = matchData.matches.find((m) => m.questId === "LR-0010");
      assert.ok(openMatch);
      assert.equal(openMatch.match.compatible, true);
      assert.deepEqual(openMatch.match.datasetCache.cachedHits, ["ImageNet-1k"]);
      assert.equal(openMatch.match.datasetCache.savedDownloadGb, 150);

      // 8. tools/call -> relay_quest_precheck uploads report & returns claim URL
      const precheckRes = await mcp.request("tools/call", {
        name: "relay_quest_precheck",
        arguments: { questId: "LR-0010" },
      });
      const precheckData = JSON.parse(
        (precheckRes.result as { content: Array<{ text: string }> }).content[0].text,
      ) as Record<string, unknown>;
      assert.equal((precheckData.precheck as { passed: boolean }).passed, true);
      assert.ok(String(precheckData.webUrl).endsWith("/#/q/LR-0010"));

      // 9. tools/call -> relay_quest_draft_submission uploads draft & returns submit URL
      const subRes = await mcp.request("tools/call", {
        name: "relay_quest_draft_submission",
        arguments: {
          questId: "LR-0001",
          artifactUrl: "https://github.com/zhou-lab/vit-lora/pull/88",
          summary: "90 epoch 完成，val_top1=81.4%",
        },
      });
      const subData = JSON.parse(
        (subRes.result as { content: Array<{ text: string }> }).content[0].text,
      ) as Record<string, unknown>;
      assert.equal(
        (subData.submission as { artifactUrl: string }).artifactUrl,
        "https://github.com/zhou-lab/vit-lora/pull/88",
      );
      assert.ok(String(subData.next).includes("提交结果"));

      // 10. tools/call -> relay_quest_return redacts leaked secret and attaches env snapshot
      const retRes = await mcp.request("tools/call", {
        name: "relay_quest_return",
        arguments: {
          questId: "LR-0001",
          category: "oom",
          phase: "smoking",
          reason: "显存溢出",
          logExcerpt: "CUDA OOM with token sk-proj-1234567890abcdefghijkl",
        },
      });
      assert.notEqual((retRes.result as { isError?: boolean }).isError, true);
      const retReq = stub.requests.find(
        (r) => r.method === "POST" && r.path === "/api/quests/LR-0001/return",
      );
      assert.ok(retReq);
      assert.ok(String(retReq.body?.logExcerpt).includes("[REDACTED_TOKEN]"));
      assert.ok(String(retReq.body?.logExcerpt).includes("[Environment Snapshot]"));

      // 11. tools/call -> relay_quest_derive preserves parentQuestId & reusesEnvFrom
      const deriveRes = await mcp.request("tools/call", {
        name: "relay_quest_derive",
        arguments: {
          parentQuestId: "LR-0001",
          title: "ViT-L LoRA r=16 消融实验",
        },
      });
      const deriveData = JSON.parse(
        (deriveRes.result as { content: Array<{ text: string }> }).content[0].text,
      ) as { quest: Quest; webUrl: string };
      assert.equal(deriveData.quest.parentQuestId, "LR-0001");
      assert.equal(deriveData.quest.reusesEnvFrom, "LR-0001");
      assert.ok(deriveData.webUrl.includes("/#/q/LR-"));
    } finally {
      await mcp.close();
    }
  });

  it("supports Content-Length framed JSON-RPC stdio", async () => {
    const mcp = spawnMcpStdioClient({
      url: stub.url,
      token: "lr_test_token_1234567890",
      datasetsFile,
      framing: "content-length",
    });

    try {
      const initRes = await mcp.request("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "cl-client", version: "1.0.0" },
      });
      assert.equal((initRes.result as Record<string, unknown>).protocolVersion, "2025-03-26");

      const listRes = await mcp.request("tools/list");
      const tools = (listRes.result as { tools: unknown[] }).tools;
      assert.equal(tools.length, 13);
    } finally {
      await mcp.close();
    }
  });
});

describe("agent/cli.ts login & command flow", () => {
  let stub: StubRelayServer;
  let tmpDir = "";

  before(async () => {
    stub = await startStubRelayServer();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-relay-cli-"));
  });

  after(async () => {
    await stub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports --help, saves config on login, verifies whoami, and blocks secret leaks in draft", async () => {
    const tsxBin = path.resolve(
      process.cwd(),
      "node_modules",
      ".bin",
      process.platform === "win32" ? "tsx.cmd" : "tsx",
    );
    const cliScript = path.resolve(process.cwd(), "agent/cli.ts");
    const configPath = path.join(tmpDir, "config.json");
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.RELAY_URL;
    delete cleanEnv.RELAY_TOKEN;

    const { stdout: helpOut } = await execFileAsync(tsxBin, [cliScript, "--help"], {
      encoding: "utf8",
      env: cleanEnv,
    });
    assert.ok(helpOut.includes("Lab Relay v2 CLI"));
    assert.ok(helpOut.includes("gpu sync"));

    const { stdout: loginOut } = await execFileAsync(
      tsxBin,
      [
        cliScript,
        "login",
        "--url",
        stub.url,
        "--token",
        "lr_test_token_1234567890",
        "--config",
        configPath,
        "--json",
      ],
      { encoding: "utf8", env: cleanEnv },
    );
    const loginParsed = JSON.parse(loginOut) as { ok: boolean; user: User };
    assert.equal(loginParsed.ok, true);
    assert.equal(loginParsed.user.username, "chenmu");
    assert.equal(fs.existsSync(configPath), true);

    const { stdout: whoamiOut } = await execFileAsync(
      tsxBin,
      [cliScript, "whoami", "--config", configPath, "--json"],
      { encoding: "utf8", env: cleanEnv },
    );
    const whoamiParsed = JSON.parse(whoamiOut) as { user: User };
    assert.equal(whoamiParsed.user.username, "chenmu");

    // Draft with local path & secret must exit non-zero and NOT upload
    const badYamlPath = path.join(tmpDir, "bad-relay.yaml");
    fs.writeFileSync(
      badYamlPath,
      serializeRelayYaml(
        makeManifest({
          commands: {
            smoke: "python train.py --data /Users/leak/imagenet",
            run: "python train.py",
          },
        }),
      ),
      "utf8",
    );
    let draftExitCode = 0;
    try {
      await execFileAsync(
        tsxBin,
        [cliScript, "draft", "--file", badYamlPath, "--config", configPath, "--json"],
        { encoding: "utf8", env: cleanEnv },
      );
    } catch (err) {
      draftExitCode = Number((err as { code?: number }).code ?? 1);
    }
    assert.equal(draftExitCode, 1);
  });
});
