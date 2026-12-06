import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  API_PATHS,
  QUEST_PHASE_LABELS,
  canViewQuest,
  deriveFollowUpManifest,
  evaluateReadiness,
  getQuestGpuHours,
  matchQuestToGpu,
  parseRelayYaml,
  redactQuestForViewer,
  scanForSecretsAndPaths,
  serializeRelayYaml,
  transitionQuest,
  type GpuProfile,
  type PublisherPledges,
  type Quest,
  type RelayManifest,
} from "../shared";

function makeValidManifest(overrides: Partial<RelayManifest> = {}): RelayManifest {
  return {
    schemaVersion: 2,
    title: "ViT-L LoRA r=8 图像分类消融实验",
    goal: "在 ImageNet-1k 上完成 90 epoch 训练并记录 Top-1 准确率",
    context: "已在校内单卡 4090 上验证代码与数据流无报错，需要 8 卡 A100 跑完整训练。",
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
        id: "ImageNet-1k",
        version: "2024-06",
        sizeGb: 150,
        sizeLabel: "150 GB",
        envVar: "IMAGENET_DIR",
        access: "公共数据集，优先复用本地缓存",
      },
      {
        kind: "private_data",
        id: "lab-finetune-splits",
        version: "v2.1",
        sizeGb: 4,
        sizeLabel: "4 GB",
        uri: "s3://lab-private-bucket/splits-v2.1.tar.gz",
        access: "接取后由委托人线下发只读 STS 临时凭据",
      },
    ],
    commands: {
      prepare: "uv sync --frozen",
      smoke: "uv run python train.py --smoke --max-steps 50 --data $IMAGENET_DIR",
      run: "uv run torchrun --nproc_per_node=4 train.py --resume auto --data $IMAGENET_DIR",
      verify: "uv run python scripts/verify_metrics.py --out outputs/metrics.json",
    },
    smokeRef: {
      summary: "50 step 时 loss 落在 4.2–5.0，单步耗时 0.55–0.80s，显存不超过 72 GB",
      maxMinutes: 8,
      metrics: {
        loss_at_50: [4.2, 5.0],
        sec_per_step: [0.55, 0.8],
      },
    },
    deliver: {
      kind: "pr",
      target: "https://github.com/zhou-lab/vit-lora",
      branch: "results/vit-lora-r8",
      note: "提交 metrics.json 与训练日志摘要",
    },
    acceptance: [
      { text: "跑满 90 个 epoch 并输出最终验证集指标", check: "metrics.json 中 epochs == 90" },
      { text: "确认使用指定 commit 与完整日志" },
    ],
    deadline: "2026-12-20",
    thanks: "论文致谢 + 返校请喝咖啡",
    mode: "open",
    adjustable: ["dataloader num_workers", "gradient_accumulation_steps"],
    fixed: ["learning_rate", "random_seed"],
    ...overrides,
  };
}

const ALL_PLEDGES: PublisherPledges = {
  codeDebuggedAndSmokePassed: true,
  dependenciesAccessible: true,
};

function makeQuest(overrides: Partial<Quest> = {}): Quest {
  const manifest = makeValidManifest();
  return {
    id: "LR-0001",
    ownerId: "user-junior",
    ownerName: "小林",
    assigneeId: null,
    assigneeName: null,
    assigneeGpuId: null,
    state: "draft",
    phase: null,
    flags: [],
    claimPlan: null,
    claimNote: null,
    version: 1,
    spec: { ...manifest, revision: 1 },
    pledges: { ...ALL_PLEDGES },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: null,
    returnInfo: null,
    progress: null,
    submission: null,
    createdAt: "2026-12-05T10:00:00Z",
    updatedAt: "2026-12-05T10:00:00Z",
    publishedAt: null,
    claimedAt: null,
    completedAt: null,
    ...overrides,
  };
}

describe("relay.yaml parse & serialize", () => {
  it("round-trips a full RelayManifest losslessly", () => {
    const manifest = makeValidManifest({
      parentQuestId: "LR-0000",
      reusesEnvFrom: "LR-0000",
    });
    const yamlText = serializeRelayYaml(manifest);
    const parsed = parseRelayYaml(yamlText);

    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    assert.deepEqual(parsed.manifest, manifest);
    assert.equal(getQuestGpuHours(parsed.manifest.gpu), 48);
  });

  it("accepts snake_case YAML aliases and shorthand smokeRef/acceptance", () => {
    const raw = `
title: Llama-3-8B SFT 对照实验
goal: 复现指令微调基线并导出评测表
context: 校内 4090 已跑通 100 步冒烟
commit: abc1234
repo_url: https://github.com/lab/llama-sft
env: PyTorch 2.4 + CUDA 12.4
gpu:
  type: A100 80GB
  count: 2
  vram_gb: 80
  disk_gb: 200
  est_hours: 6
  max_hours: 8
  resumable: false
  basis: 单卡实测 1.2s/step，2 卡 6 小时内可跑完
  human_effort: 约 5 分钟
inputs:
  - kind: public_dataset
    id: meta-llama/Llama-3-8B
    version: main
    size_gb: 16
    size_label: 16 GB
commands:
  smoke: python run.py --smoke
  run: python run.py --full
smoke_ref: 50 step loss 在 2.1 到 2.5 之间
deliver:
  kind: link
  target: 实验室 NAS /results/sft-01
acceptance:
  - 输出 eval_table.json
deadline: "2026-12-18"
mode: open
`;
    const parsed = parseRelayYaml(raw);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    assert.equal(parsed.manifest.repoUrl, "https://github.com/lab/llama-sft");
    assert.equal(parsed.manifest.gpu.vramGb, 80);
    assert.equal(parsed.manifest.gpu.estHours, 6);
    assert.equal(parsed.manifest.smokeRef.summary, "50 step loss 在 2.1 到 2.5 之间");
    assert.equal(parsed.manifest.acceptance[0].text, "输出 eval_table.json");
  });

  it("rejects structurally invalid YAML and maxHours < estHours", () => {
    const bad = `
title: 测试
goal: 目标
gpu:
  type: A100
  count: 1
  vramGb: 80
  diskGb: 100
  estHours: 10
  maxHours: 4
commands:
  smoke: ""
  run: python run.py
smokeRef: ok
deliver:
  kind: invalid_kind
  target: ""
`;
    const parsed = parseRelayYaml(bad);
    assert.equal(parsed.ok, false);
    if (parsed.ok) return;

    assert.ok(parsed.errors.some((e) => e.includes("maxHours")));
    assert.ok(parsed.errors.some((e) => e.includes("commands.smoke")));
    assert.ok(parsed.errors.some((e) => e.includes("deliver.kind")));
  });
});

describe("scanForSecretsAndPaths", () => {
  it("detects tokens, private keys, credentialed URLs, and local user paths", () => {
    const manifest = makeValidManifest({
      context: "参考链接 https://alice:SuperSecret99@internal.example.com/data",
      commands: {
        smoke: "HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz123456 python train.py --data /Users/alice/imagenet",
        run: "python train.py --cache /home/bob/.cache/hf --key sk-proj-1234567890abcdefghijkl",
      },
      env: "-----BEGIN OPENSSH PRIVATE KEY-----\nfake",
    });

    const findings = scanForSecretsAndPaths(manifest);
    const rules = new Set(findings.map((f) => f.rule));

    assert.ok(rules.has("url_credentials"));
    assert.ok(rules.has("huggingface_token"));
    assert.ok(rules.has("api_key_sk"));
    assert.ok(rules.has("private_key_block"));
    assert.ok(rules.has("local_macos_path"));
    assert.ok(rules.has("local_linux_path"));

    const macPath = findings.find((f) => f.rule === "local_macos_path");
    assert.equal(macPath?.field, "commands.smoke");
  });

  it("does not false-positive on env var references or normal URLs containing /home/", () => {
    const manifest = makeValidManifest({
      context: "参考文档 https://example.com/home/benchmark-guide",
      commands: {
        smoke: "HF_TOKEN=$HF_TOKEN python train.py --data ${IMAGENET_DIR}",
        run: "WANDB_API_KEY=${WANDB_API_KEY} torchrun train.py",
      },
    });

    const findings = scanForSecretsAndPaths(manifest);
    assert.equal(findings.length, 0);
  });
});

describe("evaluateReadiness", () => {
  it("passes a complete manifest with 4 crisp guardrails and 2 manual pledges", () => {
    const report = evaluateReadiness(makeValidManifest(), ALL_PLEDGES);
    assert.equal(report.ready, true);
    assert.equal(report.blockers.length, 0);
    assert.equal(report.checks.length, 6);
  });

  it("blocks publishing on >8h non-resumable, invalid commit, missing pledges, or secret leaks", () => {
    const badManifest = makeValidManifest({
      commit: "main",
      gpu: {
        ...makeValidManifest().gpu,
        estHours: 14,
        maxHours: 20,
        resumable: false,
        basis: "大概吧",
      },
      acceptance: [{ text: "跑完就行" }],
      commands: {
        smoke: "python smoke.py --dir /Users/lin/data",
        run: "GITHUB_TOKEN=ghp_1234567890abcdefghijklmno python run.py",
      },
    });

    const report = evaluateReadiness(badManifest, {
      codeDebuggedAndSmokePassed: false,
      dependenciesAccessible: true,
    });

    assert.equal(report.ready, false);
    const blockerIds = new Set(report.blockers.map((b) => b.id));
    assert.ok(blockerIds.has("reproducible_spec"));
    assert.ok(blockerIds.has("resources_and_resumable"));
    assert.ok(blockerIds.has("no_secret_leaks"));
    assert.ok(blockerIds.has("no_hardcoded_local_paths"));
    assert.ok(blockerIds.has("pledge_debugged_smoke"));
    const specBlocker = report.blockers.find((b) => b.id === "reproducible_spec");
    assert.ok(specBlocker?.detail.includes("Commit SHA"));
    assert.ok(specBlocker?.detail.includes("check"));
    const resBlocker = report.blockers.find((b) => b.id === "resources_and_resumable");
    assert.ok(resBlocker?.detail.includes("断点续跑"));
  });
});

describe("visibility & privacy redaction", () => {
  it("enforces draft privacy, directed visibility, and private_data/commands redaction", () => {
    const draft = makeQuest({ state: "draft" });
    assert.equal(canViewQuest(draft, null), false);
    assert.equal(canViewQuest(draft, { userId: "user-senior", role: "member" }), false);
    assert.equal(canViewQuest(draft, { userId: "user-admin", role: "admin" }), false);
    assert.equal(canViewQuest(draft, { userId: "user-junior", role: "member" }), true);

    const directed = makeQuest({
      state: "open",
      spec: { ...makeValidManifest({ mode: "directed", targetUserId: "user-senior" }), revision: 1 },
    });
    assert.equal(canViewQuest(directed, { userId: "user-other", role: "member" }), false);
    assert.equal(canViewQuest(directed, { userId: "user-senior", role: "member" }), true);

    // Before claim: target senior sees public_dataset intact, private_data & commands redacted
    const redactedForTarget = redactQuestForViewer(directed, {
      userId: "user-senior",
      role: "member",
    });
    assert.ok(redactedForTarget);
    assert.equal(redactedForTarget.redactedForViewer, true);
    assert.equal(redactedForTarget.spec.commandsRedacted, true);
    assert.equal(redactedForTarget.spec.commands.run, "[接取后可见]");
    assert.equal(redactedForTarget.spec.inputs[0].id, "ImageNet-1k");
    assert.equal(redactedForTarget.spec.inputs[0].redacted, undefined);
    assert.equal(redactedForTarget.spec.inputs[1].uri, undefined);
    assert.equal(redactedForTarget.spec.inputs[1].access, undefined);
    assert.equal(redactedForTarget.spec.inputs[1].redacted, true);

    // After claim: assignee sees full private_data URI and commands
    const claimed = { ...directed, state: "claimed" as const, assigneeId: "user-senior" };
    const fullForAssignee = redactQuestForViewer(claimed, {
      userId: "user-senior",
      role: "member",
    });
    assert.ok(fullForAssignee);
    assert.equal(fullForAssignee.redactedForViewer, false);
    assert.equal(fullForAssignee.spec.inputs[1].uri, "s3://lab-private-bucket/splits-v2.1.tar.gz");
    assert.ok(fullForAssignee.spec.commands.run.includes("torchrun"));

    // Owner always sees unredacted
    const fullForOwner = redactQuestForViewer(directed, {
      userId: "user-junior",
      role: "member",
    });
    assert.equal(fullForOwner?.redactedForViewer, false);
    assert.ok(fullForOwner?.spec.inputs[1].uri?.startsWith("s3://"));
  });
});

describe("state machine transitions & human/agent boundaries", () => {
  const ownerHuman = { userId: "user-junior", role: "member" as const, via: "human" as const };
  const ownerAgent = { userId: "user-junior", role: "member" as const, via: "agent" as const };
  const seniorHuman = { userId: "user-senior", role: "member" as const, via: "human" as const };
  const seniorAgent = { userId: "user-senior", role: "member" as const, via: "agent" as const };

  it("enforces human-only commitment actions and completes full lifecycle with return/fix loop", () => {
    const q0 = makeQuest();

    // Agent cannot publish
    const agentPub = transitionQuest(q0, { type: "publish" }, ownerAgent);
    assert.equal(agentPub.ok, false);
    if (!agentPub.ok) assert.equal(agentPub.code, "HUMAN_APPROVAL_REQUIRED");

    // Human owner publishes
    const pub = transitionQuest(q0, { type: "publish" }, ownerHuman, "2026-12-05T10:05:00Z");
    assert.equal(pub.ok, true);
    if (!pub.ok) return;
    assert.equal(pub.quest.state, "open");
    assert.equal(pub.quest.version, 2);

    // Owner cannot claim own quest
    const selfClaim = transitionQuest(pub.quest, { type: "claim", plan: "tonight" }, ownerHuman);
    assert.equal(selfClaim.ok, false);
    if (!selfClaim.ok) assert.equal(selfClaim.code, "FORBIDDEN");

    // Agent cannot claim
    const agentClaim = transitionQuest(pub.quest, { type: "claim", plan: "tonight" }, seniorAgent);
    assert.equal(agentClaim.ok, false);
    if (!agentClaim.ok) assert.equal(agentClaim.code, "HUMAN_APPROVAL_REQUIRED");

    // Human senior claims
    const claimed = transitionQuest(
      pub.quest,
      { type: "claim", gpuProfileId: "gpu-1", plan: "tonight", note: "今晚 22 点跑" },
      seniorHuman,
      "2026-12-05T10:10:00Z",
    );
    assert.equal(claimed.ok, true);
    if (!claimed.ok) return;
    assert.equal(claimed.quest.state, "claimed");
    assert.equal(claimed.quest.phase, "preparing");
    assert.equal(claimed.quest.assigneeId, "user-senior");
    assert.equal(claimed.event.summary, "接取了委托（计划：预计今晚）");

    // Senior's agent reports progress with localized Chinese phase labels
    const prog = transitionQuest(
      claimed.quest,
      { type: "update_progress", phase: "smoking", percent: 15, step: "step 20/50" },
      seniorAgent,
      "2026-12-05T14:00:00Z",
    );
    assert.equal(prog.ok, true);
    if (!prog.ok) return;
    assert.equal(prog.quest.phase, "smoking");
    assert.equal(prog.event.summary, "更新阶段为 冒烟验证（15%） · step 20/50");

    const runningProg = transitionQuest(
      prog.quest,
      { type: "update_progress", phase: "running", percent: 62 },
      seniorAgent,
      "2026-12-05T14:02:00Z",
    );
    assert.equal(runningProg.ok, true);
    if (!runningProg.ok) return;
    assert.equal(runningProg.event.summary, "更新阶段为 正式运行（62%）");
    assert.equal(QUEST_PHASE_LABELS.collecting, "整理交付");

    // Senior's agent auto-returns on OOM (zero-debug principle)
    const ret = transitionQuest(
      prog.quest,
      {
        type: "return_to_owner",
        category: "oom",
        phase: "smoking",
        reason: "batch=256 显存峰值 82GB 触发 CUDA OOM",
        logExcerpt: "torch.OutOfMemoryError: CUDA out of memory",
      },
      seniorAgent,
      "2026-12-05T14:05:00Z",
    );
    assert.equal(ret.ok, true);
    if (!ret.ok) return;
    assert.deepEqual(ret.quest.flags, ["returned"]);

    // While returned, assignee cannot update progress or submit
    const blockedProg = transitionQuest(
      ret.quest,
      { type: "update_progress", phase: "running", percent: 30 },
      seniorAgent,
    );
    assert.equal(blockedProg.ok, false);

    // Owner marks fixed with new commit
    const fixed = transitionQuest(
      ret.quest,
      {
        type: "mark_fixed",
        fixedCommit: "99aabbcc1122",
        fixNote: "已将默认 micro_batch 调整为 64 并开启 grad checkpointing",
      },
      ownerHuman,
      "2026-12-05T15:00:00Z",
    );
    assert.equal(fixed.ok, true);
    if (!fixed.ok) return;
    assert.deepEqual(fixed.quest.flags, []);
    assert.equal(fixed.quest.phase, "smoking");
    assert.equal(fixed.quest.spec.commit, "99aabbcc1122");
    assert.equal(fixed.quest.spec.revision, 2);

    // Senior's agent drafts submission
    const draftSub = transitionQuest(
      fixed.quest,
      {
        type: "draft_submission",
        submission: {
          deliverKind: "pr",
          artifactUrl: "https://github.com/zhou-lab/vit-lora/pull/42",
          summary: "90 epoch 完成，val_top1=81.4%",
          actualCommit: "99aabbcc1122",
          gpuUsed: "4×A100 80GB",
          actualGpuHours: 46.5,
          acceptanceChecks: [
            { index: 0, text: "跑满 90 个 epoch", passed: true, evidence: "epochs=90" },
          ],
        },
      },
      seniorAgent,
      "2026-12-06T02:00:00Z",
    );
    assert.equal(draftSub.ok, true);
    if (!draftSub.ok) return;
    assert.equal(draftSub.quest.state, "claimed");
    assert.equal(draftSub.quest.submission?.status, "draft");

    // Agent cannot finalize submit; human senior clicks submit
    const agentSubmit = transitionQuest(draftSub.quest, { type: "submit" }, seniorAgent);
    assert.equal(agentSubmit.ok, false);
    if (!agentSubmit.ok) assert.equal(agentSubmit.code, "HUMAN_APPROVAL_REQUIRED");

    const submitted = transitionQuest(
      draftSub.quest,
      { type: "submit" },
      seniorHuman,
      "2026-12-06T02:10:00Z",
    );
    assert.equal(submitted.ok, true);
    if (!submitted.ok) return;
    assert.equal(submitted.quest.state, "reviewing");
    assert.equal(submitted.quest.submission?.status, "submitted");

    // Owner requests changes -> back to claimed, then re-submits -> owner accepts
    const reqChanges = transitionQuest(
      submitted.quest,
      { type: "request_changes", reason: "请补充 PR 中的训练配置文件" },
      ownerHuman,
      "2026-12-06T03:00:00Z",
    );
    assert.equal(reqChanges.ok, true);
    if (!reqChanges.ok) return;
    assert.equal(reqChanges.quest.state, "claimed");

    const resub = transitionQuest(reqChanges.quest, { type: "submit" }, seniorHuman);
    assert.equal(resub.ok, true);
    if (!resub.ok) return;

    const accepted = transitionQuest(
      resub.quest,
      { type: "accept", note: "指标完整，非常感谢师兄！" },
      ownerHuman,
      "2026-12-06T04:00:00Z",
    );
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    assert.equal(accepted.quest.state, "done");
    assert.equal(accepted.quest.completedAt, "2026-12-06T04:00:00Z");

    // Follow-up derivation from completed quest
    const followUp = deriveFollowUpManifest(accepted.quest, {
      title: "ViT-L LoRA r=16 对照实验",
    });
    assert.equal(followUp.parentQuestId, "LR-0001");
    assert.equal(followUp.reusesEnvFrom, "LR-0001");
    assert.equal(followUp.title, "ViT-L LoRA r=16 对照实验");
  });

  it("supports release back to open and owner cancel", () => {
    const openQuest = makeQuest({ state: "open" });
    const claimed = transitionQuest(openQuest, { type: "claim", plan: "queued" }, seniorHuman);
    assert.equal(claimed.ok, true);
    if (!claimed.ok) return;

    const released = transitionQuest(
      claimed.quest,
      { type: "release", reason: "集群临时维护，先释放给其他同学" },
      seniorHuman,
    );
    assert.equal(released.ok, true);
    if (!released.ok) return;
    assert.equal(released.quest.state, "open");
    assert.equal(released.quest.assigneeId, null);
    assert.equal(released.quest.phase, null);

    const cancelled = transitionQuest(
      released.quest,
      { type: "cancel", reason: "实验方案调整" },
      ownerHuman,
    );
    assert.equal(cancelled.ok, true);
    if (!cancelled.ok) return;
    assert.equal(cancelled.quest.state, "cancelled");
  });

  it("exposes v2.1 remote MCP, health, skill, and datasetsExample paths without pause/resume", () => {
    assert.equal(API_PATHS.health, "/api/health");
    assert.equal(API_PATHS.mcp, "/mcp");
    assert.equal(API_PATHS.skill, "/SKILL.md");
    assert.equal(API_PATHS.datasetsExample, "/install/datasets.example.yaml");
    assert.equal("questPause" in API_PATHS, false);
    assert.equal("questResume" in API_PATHS, false);
  });
});

describe("matchQuestToGpu & cached dataset matching", () => {
  const baseGpu: GpuProfile = {
    id: "gpu-a100",
    userId: "user-senior",
    ownerName: "陈师兄",
    label: "A100 节点",
    gpuModel: "A100 80GB",
    gpuCount: 8,
    vramGb: 80,
    freeDiskGb: 1200,
    status: "idle_now",
    note: "今晚空闲",
    cachedDatasets: ["imagenet-1k", "meta-llama/Llama-3-8B"],
    visible: true,
    updatedAt: "2026-12-05T12:00:00Z",
    updatedVia: "agent",
  };

  it("matches compatible GPU and reports case-insensitive cached public dataset hits", () => {
    const quest = makeQuest({ state: "open" });
    const fit = matchQuestToGpu(quest, baseGpu);

    assert.equal(fit.compatible, true);
    assert.equal(fit.hardwareFit, true);
    assert.equal(fit.availableNow, true);
    assert.deepEqual(fit.datasetCache.cachedHits, ["ImageNet-1k"]);
    assert.deepEqual(fit.datasetCache.missingPublic, []);
    assert.equal(fit.datasetCache.allPublicCached, true);
    assert.equal(fit.datasetCache.privateTotal, 1);
    assert.equal(fit.datasetCache.savedDownloadGb, 150);
    assert.ok(fit.summary.includes("本地已有全部 1 个公共数据集"));
  });

  it("reports specific hardware insufficiency reasons and busy status", () => {
    const smallGpu: GpuProfile = {
      ...baseGpu,
      id: "gpu-4090",
      gpuModel: "RTX 4090",
      gpuCount: 2,
      vramGb: 24,
      freeDiskGb: 120,
      status: "busy",
      cachedDatasets: [],
    };
    const quest = makeQuest({ state: "open" });
    const fit = matchQuestToGpu(quest, smallGpu);

    assert.equal(fit.compatible, false);
    assert.equal(fit.hardwareFit, false);
    assert.equal(fit.availableNow, false);
    assert.equal(fit.gpuCountOk, false);
    assert.equal(fit.vramOk, false);
    assert.equal(fit.diskOk, false);
    assert.equal(fit.reasons.length, 4);
    assert.deepEqual(fit.datasetCache.missingPublic, ["ImageNet-1k"]);
  });
});
