import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import type { Quest, QuestEvent } from "../shared";
import { hashPassword } from "./auth";
import {
  getUserCount,
  insertQuest,
  insertQuestEvent,
  openDatabase,
  syncQuestSequence,
  withTransaction,
} from "./db";

export interface SeedResult {
  seeded: boolean;
  users: number;
  gpus: number;
  quests: number;
}

export function seedDemoData(db: DatabaseSync): SeedResult {
  if (getUserCount(db) > 0) {
    return { seeded: false, users: 0, gpus: 0, quests: 0 };
  }

  const demoPassHash = hashPassword("demo1234");

  const users = [
    {
      id: "usr_chenmu",
      username: "chenmu",
      displayName: "陈牧",
      role: "admin",
      title: "20级师兄 · 大厂基础模型算力组",
      createdAt: "2026-11-20T09:00:00.000Z",
    },
    {
      id: "usr_hanxu",
      username: "hanxu",
      displayName: "韩序",
      role: "member",
      title: "21级师兄 · 自动驾驶感知团队",
      createdAt: "2026-11-21T10:30:00.000Z",
    },
    {
      id: "usr_zhouyz",
      username: "zhouyz",
      displayName: "周一舟",
      role: "member",
      title: "研二 · 视觉与多模态方向",
      createdAt: "2026-11-22T14:00:00.000Z",
    },
    {
      id: "usr_xutl",
      username: "xutl",
      displayName: "许听澜",
      role: "member",
      title: "博一 · 高效微调与语音方向",
      createdAt: "2026-11-23T16:15:00.000Z",
    },
  ] as const;

  const gpus = [
    {
      id: "gpu_chenmu_a100",
      userId: "usr_chenmu",
      label: "训练集群 A100 节点",
      gpuModel: "NVIDIA A100 80GB",
      gpuCount: 8,
      vramGb: 80,
      freeDiskGb: 1850,
      status: "idle_now",
      note: "今晚到明早有空闲槽位，4–8 卡可立刻上机；常用视觉/LLM/语音公共数据已在高速共享盘缓存",
      cachedDatasets: ["imagenet-1k", "meta-llama/Llama-3-8B", "whisper-large-v3"],
      visible: 1,
      updatedAt: "2026-12-05T11:30:00.000Z",
      updatedVia: "agent",
    },
    {
      id: "gpu_hanxu_4090",
      userId: "usr_hanxu",
      label: "感知组 4×4090 工作站",
      gpuModel: "RTX 4090 24GB",
      gpuCount: 4,
      vramGb: 24,
      freeDiskGb: 680,
      status: "idle_nights",
      note: "工作日 22:00–08:30 与周末常空，支持后台排队续跑",
      cachedDatasets: ["nuscenes-v1.0", "cifar-100"],
      visible: 1,
      updatedAt: "2026-12-05T10:15:00.000Z",
      updatedVia: "human",
    },
  ] as const;

  // 1. LR-0001: done (parent quest for LR-0002)
  const q1: Quest = {
    id: "LR-0001",
    ownerId: "usr_zhouyz",
    assigneeId: "usr_chenmu",
    assigneeGpuId: "gpu_chenmu_a100",
    state: "done",
    phase: "collecting",
    flags: [],
    claimPlan: "tonight",
    claimNote: "本地已有 ImageNet-1k，今晚 22:00 安排 4×A100 跑",
    version: 7,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "ViT-L LoRA r=8 ImageNet-1k 基线训练",
      goal: "在 ImageNet-1k 上完成 90 epoch LoRA (r=8) 基线训练并输出验证集 Top-1/Top-5 准确率",
      context: "已在校内单卡 4090 上跑通 50 step 冒烟与断点续跑验证，需要 4×A100 补齐论文表 1 基线。",
      commit: "3f2a9c1b4d8e",
      repoUrl: "https://github.com/zhou-lab/vit-lora-ablation",
      env: "PyTorch 2.4.1 / CUDA 12.1 / uv sync --frozen",
      gpu: {
        type: "A100 80GB",
        count: 4,
        vramGb: 80,
        diskGb: 260,
        estHours: 10,
        maxHours: 14,
        resumable: true,
        basis: "校内单卡 4090 实测 0.62s/step，4×A100 DDP 折算 90 epoch 约 10 小时，峰值显存 58 GB",
        humanEffort: "约 10 分钟（启动命令并在跑完后提 PR）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "imagenet-1k",
          version: "2024-06",
          sizeGb: 150,
          sizeLabel: "150 GB",
          envVar: "IMAGENET_DIR",
          access: "标准公共数据集，优先复用本地缓存",
        },
        {
          kind: "private_data",
          id: "lab-vit-splits-v1",
          version: "v1.0",
          sizeGb: 2,
          sizeLabel: "2 GB",
          uri: "s3://zhou-lab-private/vit-splits-v1.tar.gz",
          access: "接取后由周一舟发 24h 只读临时凭据（飞书私聊）",
          envVar: "SPLITS_DIR",
        },
      ],
      commands: {
        prepare: "uv sync --frozen",
        smoke: "uv run python train.py --rank 8 --smoke --max-steps 50 --data $IMAGENET_DIR",
        run: "uv run torchrun --nproc_per_node=4 train.py --rank 8 --epochs 90 --resume auto --data $IMAGENET_DIR --splits $SPLITS_DIR",
        verify: "uv run python scripts/verify_metrics.py --out outputs/r8/metrics.json",
      },
      smokeRef: {
        summary: "50 step 时 train_loss 落在 4.30–4.95，单步耗时 0.45–0.70s，峰值显存 <= 64 GB",
        maxMinutes: 6,
        metrics: {
          loss_at_50: [4.3, 4.95],
          sec_per_step: [0.45, 0.7],
        },
      },
      deliver: {
        kind: "pr",
        target: "https://github.com/zhou-lab/vit-lora-ablation",
        branch: "results/vit-lora-r8",
        note: "提交 outputs/r8/metrics.json 与训练曲线摘要（无需上传大权重）",
      },
      acceptance: [
        { text: "完整跑满 90 个 epoch 并输出最终验证集指标", check: "metrics.json 中 epochs == 90 且 val_top1 > 80.0" },
        { text: "verify_metrics.py 校验退出码为 0", check: "exit_code == 0" },
      ],
      deadline: "2026-12-03",
      thanks: "论文致谢 + 返校请师兄喝手冲咖啡",
      mode: "open",
      adjustable: ["dataloader num_workers"],
      fixed: ["rank=8", "lr=3e-4", "seed=42"],
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: {
      id: "pre_seed_01",
      actorId: "usr_chenmu",
      actorName: "陈牧",
      gpuProfileId: "gpu_chenmu_a100",
      passed: true,
      items: [
        { name: "GPU 与显存", status: "pass", detail: "8×A100 80GB 满足 4×80GB 需求" },
        { name: "可用磁盘", status: "pass", detail: "剩余 1850 GB >= 260 GB" },
        {
          name: "公共数据集 imagenet-1k",
          status: "pass",
          detail: "命中本地高速缓存，免下载 150 GB",
          cachedLocalPath: "/mnt/shared-datasets/imagenet-1k",
        },
      ],
      cachedDatasetHits: ["imagenet-1k"],
      missingDatasets: [],
      summary: "硬件充裕，imagenet-1k 本地已缓存（免下载 150 GB）",
      createdAt: "2026-11-30T12:10:00.000Z",
      via: "agent",
    },
    returnInfo: null,
    progress: {
      phase: "collecting",
      percent: 100,
      step: "epoch 90/90 · val_top1=81.64%",
      checkpoint: "ckpt-epoch-090.pt",
      note: "已通过 verify_metrics.py 并生成 PR",
      updatedAt: "2026-12-01T08:40:00.000Z",
      updatedVia: "agent",
    },
    submission: {
      status: "submitted",
      deliverKind: "pr",
      artifactUrl: "https://github.com/zhou-lab/vit-lora-ablation/pull/12",
      summary: "4×A100 跑满 90 epoch，实际耗时 9.4h（37.6 卡时），val_top1=81.64%，val_top5=95.72%。",
      actualCommit: "3f2a9c1b4d8e",
      gpuUsed: "4×NVIDIA A100 80GB",
      actualGpuHours: 37.6,
      metrics: {
        epochs: 90,
        val_top1: 81.64,
        val_top5: 95.72,
      },
      acceptanceChecks: [
        { index: 0, text: "完整跑满 90 个 epoch 并输出最终验证集指标", passed: true, evidence: "epochs=90, val_top1=81.64%" },
        { index: 1, text: "verify_metrics.py 校验退出码为 0", passed: true, evidence: "PASS (exit 0)" },
      ],
      draftedBy: "usr_chenmu",
      draftedAt: "2026-12-01T08:45:00.000Z",
      draftedVia: "agent",
      submittedBy: "usr_chenmu",
      submittedAt: "2026-12-01T09:05:00.000Z",
    },
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-12-01T11:20:00.000Z",
    publishedAt: "2026-11-30T10:20:00.000Z",
    claimedAt: "2026-11-30T13:00:00.000Z",
    completedAt: "2026-12-01T11:20:00.000Z",
  };

  // 2. LR-0002: open + derived follow-up reusing LR-0001 env + matches 陈牧's imagenet-1k cache!
  const q2: Quest = {
    id: "LR-0002",
    ownerId: "usr_zhouyz",
    assigneeId: null,
    assigneeGpuId: null,
    state: "open",
    phase: null,
    flags: [],
    claimPlan: null,
    claimNote: null,
    version: 2,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "ViT-L LoRA r=16 消融对照实验（复用 LR-0001 环境）",
      goal: "复用 LR-0001 环境与 ImageNet-1k 数据，跑一组 rank=16 对照实验验证容量提升收益",
      context: "基于已结案的 LR-0001，仅调整 LoRA rank 从 8 到 16，代码已推送新 commit 并在 4090 完成 50 step 冒烟，环境与数据零重装。",
      commit: "7c4e8a91b203",
      repoUrl: "https://github.com/zhou-lab/vit-lora-ablation",
      env: "PyTorch 2.4.1 / CUDA 12.1 / uv sync --frozen（与 LR-0001 完全一致）",
      gpu: {
        type: "A100 80GB",
        count: 4,
        vramGb: 80,
        diskGb: 260,
        estHours: 10.5,
        maxHours: 14,
        resumable: true,
        basis: "沿用 LR-0001 4×A100 实测（9.4h），rank=16 增加约 9% 参数量，预估 10.5 小时，显存峰值 62 GB",
        humanEffort: "约 5 分钟（环境与数据均已就绪，直接拉 commit 启动即可）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "imagenet-1k",
          version: "2024-06",
          sizeGb: 150,
          sizeLabel: "150 GB",
          envVar: "IMAGENET_DIR",
          access: "标准公共数据集，直接复用本地缓存",
        },
        {
          kind: "private_data",
          id: "lab-vit-splits-v1",
          version: "v1.0",
          sizeGb: 2,
          sizeLabel: "2 GB",
          uri: "s3://zhou-lab-private/vit-splits-v1.tar.gz",
          access: "与 LR-0001 同一份划分文件，若已下载直接复用",
          envVar: "SPLITS_DIR",
        },
      ],
      commands: {
        prepare: "git fetch origin && git checkout 7c4e8a91b203",
        smoke: "uv run python train.py --rank 16 --smoke --max-steps 50 --data $IMAGENET_DIR",
        run: "uv run torchrun --nproc_per_node=4 train.py --rank 16 --epochs 90 --resume auto --data $IMAGENET_DIR --splits $SPLITS_DIR",
        verify: "uv run python scripts/verify_metrics.py --out outputs/r16/metrics.json",
      },
      smokeRef: {
        summary: "50 step 时 train_loss 落在 4.15–4.85，单步耗时 0.48–0.75s，峰值显存 <= 66 GB",
        maxMinutes: 6,
        metrics: {
          loss_at_50: [4.15, 4.85],
          sec_per_step: [0.48, 0.75],
        },
      },
      deliver: {
        kind: "pr",
        target: "https://github.com/zhou-lab/vit-lora-ablation",
        branch: "results/vit-lora-r16",
        note: "提交 outputs/r16/metrics.json 供论文表 1 对比",
      },
      acceptance: [
        { text: "跑满 90 个 epoch 并输出 r=16 验证指标", check: "metrics.json 中 epochs == 90 且 rank == 16" },
        { text: "与 LR-0001 使用同一随机种子（seed=42）", check: "metrics.json 中 seed == 42" },
      ],
      deadline: "2026-12-12",
      thanks: "论文致谢 + 下周请师兄吃烤肉",
      mode: "open",
      parentQuestId: "LR-0001",
      reusesEnvFrom: "LR-0001",
      adjustable: ["dataloader num_workers"],
      fixed: ["rank=16", "lr=3e-4", "seed=42"],
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: "LR-0001",
    reusesEnvFrom: "LR-0001",
    latestPrecheck: null,
    returnInfo: null,
    progress: null,
    submission: null,
    createdAt: "2026-12-04T15:00:00.000Z",
    updatedAt: "2026-12-05T09:10:00.000Z",
    publishedAt: "2026-12-05T09:10:00.000Z",
    claimedAt: null,
    completedAt: null,
  };

  // 3. LR-0003: claimed / running
  const q3: Quest = {
    id: "LR-0003",
    ownerId: "usr_xutl",
    assigneeId: "usr_chenmu",
    assigneeGpuId: "gpu_chenmu_a100",
    state: "claimed",
    phase: "running",
    flags: [],
    claimPlan: "immediate",
    claimNote: "Llama-3-8B 基座本地已有，先用 4 卡跑起来",
    version: 5,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "Llama-3-8B 学术写作领域 LoRA + DPO 微调",
      goal: "完成 3 epoch 领域指令微调与 1 epoch DPO 对齐，并在校内评测集上输出胜率表",
      context: "已完成数据清洗与单卡 30 step 冒烟，梯度与显存稳定；校内无 80G 卡无法跑 4k 上下文全量训练。",
      commit: "a81d44f0e291",
      repoUrl: "https://github.com/lab-nlp/llama3-academic-dpo",
      env: "PyTorch 2.4 / FlashAttention 2.6 / DeepSpeed ZeRO-2 / pip install -r requirements.lock",
      gpu: {
        type: "A100 80GB",
        count: 4,
        vramGb: 80,
        diskGb: 180,
        estHours: 7.5,
        maxHours: 10,
        resumable: true,
        basis: "校内 4090 跑 seq_len=1024 实测 1.8s/step，4×A100 ZeRO-2 下 3000 step 约 7.5 小时，显存 66 GB",
        humanEffort: "约 10 分钟（启动脚本并导出 eval_summary.json）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "meta-llama/Llama-3-8B",
          version: "main",
          sizeGb: 16,
          sizeLabel: "16 GB",
          envVar: "BASE_MODEL_DIR",
          access: "HuggingFace 标准权重，优先使用本地镜像",
        },
        {
          kind: "private_data",
          id: "academic-dpo-pairs-v3",
          version: "v3.2",
          sizeGb: 1.2,
          sizeLabel: "1.2 GB",
          uri: "oss://lab-nlp-private/dpo-pairs-v3.2.jsonl.zst",
          access: "接取后由许听澜提供 48h 只读签名下载方式",
          envVar: "DPO_DATA_PATH",
        },
      ],
      commands: {
        prepare: "pip install -r requirements.lock",
        smoke: "python scripts/train_dpo.py --smoke --max-steps 30 --model $BASE_MODEL_DIR --data $DPO_DATA_PATH",
        run: "deepspeed --num_gpus=4 scripts/train_dpo.py --epochs 3 --save-steps 300 --resume auto --model $BASE_MODEL_DIR --data $DPO_DATA_PATH",
        verify: "python scripts/eval_suite.py --ckpt outputs/final --out outputs/eval_summary.json",
      },
      smokeRef: {
        summary: "30 step 时 dpo_loss 在 0.58–0.68 之间，rewards/margins > 0.05，峰值显存 <= 70 GB",
        maxMinutes: 7,
        metrics: {
          dpo_loss_at_30: [0.58, 0.68],
          margins_at_30: "> 0.05",
        },
      },
      deliver: {
        kind: "pr",
        target: "https://github.com/lab-nlp/llama3-academic-dpo",
        branch: "results/dpo-v3-2",
        note: "提交 eval_summary.json、LoRA adapter config 与训练日志摘要",
      },
      acceptance: [
        { text: "完成 3000 step 训练并通过评测脚本", check: "eval_summary.json 包含 win_rate 与 ppl 字段" },
        { text: "保存最后一个可加载的 LoRA adapter 目录清单", check: "adapter_config.json 存在且无 NaN" },
      ],
      deadline: "2026-12-10",
      thanks: "ACL 投稿致谢 + 请喝奶茶",
      mode: "open",
      adjustable: ["micro_batch_size (保持 global_batch=64)"],
      fixed: ["beta=0.1", "lr=5e-6", "max_length=4096"],
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: {
      id: "pre_seed_03",
      actorId: "usr_chenmu",
      actorName: "陈牧",
      gpuProfileId: "gpu_chenmu_a100",
      passed: true,
      items: [
        { name: "GPU 与显存", status: "pass", detail: "8×A100 80GB 满足 4×80GB" },
        {
          name: "公共模型 meta-llama/Llama-3-8B",
          status: "pass",
          detail: "命中本地缓存目录",
          cachedLocalPath: "/mnt/shared-models/meta-llama/Llama-3-8B",
        },
      ],
      cachedDatasetHits: ["meta-llama/Llama-3-8B"],
      missingDatasets: [],
      summary: "硬件与本地基座权重均已就绪",
      createdAt: "2026-12-05T04:10:00.000Z",
      via: "agent",
    },
    returnInfo: null,
    progress: {
      phase: "running",
      percent: 62,
      step: "epoch 2/3 · step 1860/3000 · dpo_loss=0.412",
      checkpoint: "outputs/ckpt-step-1800",
      note: "单步 0.91s，显存峰值 64.2 GB，预计约 2.8 小时后完成",
      updatedAt: "2026-12-05T11:45:00.000Z",
      updatedVia: "agent",
    },
    submission: null,
    createdAt: "2026-12-04T19:00:00.000Z",
    updatedAt: "2026-12-05T11:45:00.000Z",
    publishedAt: "2026-12-04T19:20:00.000Z",
    claimedAt: "2026-12-05T04:30:00.000Z",
    completedAt: null,
  };

  // 4. LR-0004: claimed + returned flag (realistic smoke_mismatch log tail)
  const q4: Quest = {
    id: "LR-0004",
    ownerId: "usr_zhouyz",
    assigneeId: "usr_hanxu",
    assigneeGpuId: "gpu_hanxu_4090",
    state: "claimed",
    phase: "smoking",
    flags: ["returned"],
    claimPlan: "tonight",
    claimNote: "感知组工作站本地有完整 nuScenes，晚上先跑冒烟",
    version: 5,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "BEVFormer 轻量化多视角检测 nuScenes 消融",
      goal: "验证时间自注意力降采样版本在 nuScenes val 上的 mAP 与 NDS 变化",
      context: "校内仅放得下 nuScenes-mini，已在 mini 上验证通过；需在完整版 nuScenes-v1.0 上跑 12 epoch 消融。",
      commit: "5d902cc18ae4",
      repoUrl: "https://github.com/zhou-lab/bevformer-lite",
      env: "PyTorch 2.3 / CUDA 12.1 / mmcv 2.1.0 / conda env bev-lite",
      gpu: {
        type: "RTX 4090 24GB",
        count: 4,
        vramGb: 24,
        diskGb: 160,
        estHours: 9,
        maxHours: 12,
        resumable: true,
        basis: "nuScenes-mini 单卡 4090 实测 0.88s/iter，4 卡 12 epoch 约 9 小时，单卡显存 19.8 GB",
        humanEffort: "约 10 分钟（启动命令并上传 eval 表格）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "nuscenes-v1.0",
          version: "v1.0-trainval",
          sizeGb: 340,
          sizeLabel: "340 GB",
          envVar: "NUSCENES_DIR",
          access: "标准公开自动驾驶数据集，优先复用本地共享盘",
        },
      ],
      commands: {
        prepare: "pip install -e . --no-build-isolation",
        smoke: "python tools/train.py configs/bev_lite_r50.py --smoke --max-iters 50 --data-root $NUSCENES_DIR",
        run: "bash tools/dist_train.sh configs/bev_lite_r50.py 4 --resume --data-root $NUSCENES_DIR",
        verify: "python tools/test.py configs/bev_lite_r50.py work_dirs/latest.pth --eval bbox",
      },
      smokeRef: {
        summary: "50 iter 时 total_loss 应在 2.40–3.10 之间，无 NaN，显存 <= 21 GB",
        maxMinutes: 10,
        metrics: {
          loss_at_50: [2.4, 3.1],
        },
      },
      deliver: {
        kind: "link",
        target: "实验室共享网盘 /results/bev-lite-ablation",
        note: "上传 eval_bbox.json 与训练日志",
      },
      acceptance: [
        { text: "12 epoch 跑完并输出 nuScenes val mAP / NDS", check: "eval_bbox.json 包含 mAP 与 NDS 数值" },
      ],
      deadline: "2026-12-15",
      thanks: "论文致谢 + 帮忙整理组会评测脚本",
      mode: "open",
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: {
      id: "pre_seed_04",
      actorId: "usr_hanxu",
      actorName: "韩序",
      gpuProfileId: "gpu_hanxu_4090",
      passed: true,
      items: [
        { name: "GPU 与显存", status: "pass", detail: "4×RTX 4090 24GB 匹配需求" },
        {
          name: "公共数据集 nuscenes-v1.0",
          status: "pass",
          detail: "本地共享盘已缓存，免下载 340 GB",
          cachedLocalPath: "/data/public/nuscenes-v1.0",
        },
      ],
      cachedDatasetHits: ["nuscenes-v1.0"],
      missingDatasets: [],
      summary: "硬件匹配，nuscenes-v1.0 本地已缓存（免下载 340 GB）",
      createdAt: "2026-12-04T14:00:00.000Z",
      via: "agent",
    },
    returnInfo: {
      category: "smoke_mismatch",
      phase: "smoking",
      reason: "50 iter 冒烟未通过：第 38 iter 起 loss 飙升至 6.84 并在第 42 iter 出现 grad_norm=nan（参考区间 2.40–3.10），已按零调试原则立即止损退回。",
      logExcerpt: [
        "[2026-12-04 22:14:02] iter=20/50 loss=3.412 grad_norm=4.81 mem=19.4GB",
        "[2026-12-04 22:14:19] iter=30/50 loss=4.198 grad_norm=18.62 mem=19.5GB",
        "[2026-12-04 22:14:37] iter=38/50 loss=6.841 grad_norm=142.30 mem=19.5GB",
        "[2026-12-04 22:14:44] WARNING: GradScaler detected inf/nan gradients, skipping step 41",
        "[2026-12-04 22:14:46] ERROR: iter=42/50 loss=nan grad_norm=nan — exceeds smokeRef [2.4, 3.1]",
        "[lab-relay] smoke check failed (exit=1). Aborting full run without modifying publisher code.",
      ].join("\n"),
      returnedBy: "usr_hanxu",
      returnedAt: "2026-12-04T22:15:00.000Z",
      via: "agent",
      resolvedAt: null,
      fixedCommit: null,
      fixNote: null,
    },
    progress: {
      phase: "smoking",
      percent: 84,
      step: "smoke iter 42/50（loss=nan 触发止损）",
      updatedAt: "2026-12-04T22:14:50.000Z",
      updatedVia: "agent",
    },
    submission: null,
    createdAt: "2026-12-04T09:30:00.000Z",
    updatedAt: "2026-12-04T22:15:00.000Z",
    publishedAt: "2026-12-04T10:00:00.000Z",
    claimedAt: "2026-12-04T14:20:00.000Z",
    completedAt: null,
  };

  // 5. LR-0005: reviewing (with PR link & acceptance self-check receipt)
  const q5: Quest = {
    id: "LR-0005",
    ownerId: "usr_xutl",
    assigneeId: "usr_chenmu",
    assigneeGpuId: "gpu_chenmu_a100",
    state: "reviewing",
    phase: "collecting",
    flags: [],
    claimPlan: "immediate",
    claimNote: "2 卡 A100 下午插空 3 小时就能跑完",
    version: 6,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "Whisper-large-v3 学术口音微调评测（50h 语料）",
      goal: "在 50 小时学术会议录音语料上微调 Whisper-large-v3，汇报 dev/test 集 WER",
      context: "已完成音频重采样与单卡冒烟，需 2×A100 完成 5 epoch 微调和评测集解码。",
      commit: "e19f73c20b5a",
      repoUrl: "https://github.com/lab-speech/whisper-academic",
      env: "PyTorch 2.4 / transformers 4.46 / uv sync --frozen",
      gpu: {
        type: "A100 80GB",
        count: 2,
        vramGb: 80,
        diskGb: 120,
        estHours: 3,
        maxHours: 4.5,
        resumable: true,
        basis: "单卡 4090 100 step 实测 0.52s/step，2×A100 跑 5 epoch 共 3200 step 约 3 小时",
        humanEffort: "约 8 分钟（跑完并提交评测 PR）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "whisper-large-v3",
          version: "main",
          sizeGb: 6,
          sizeLabel: "6 GB",
          envVar: "WHISPER_DIR",
          access: "公开预训练模型，优先本地缓存",
        },
        {
          kind: "private_data",
          id: "academic-accent-50h",
          version: "v1.4",
          sizeGb: 18,
          sizeLabel: "18 GB",
          uri: "s3://lab-speech-private/academic-50h-v1.4.tar",
          access: "接取后由许听澜授权临时只读访问",
          envVar: "AUDIO_CORPUS_DIR",
        },
      ],
      commands: {
        prepare: "uv sync --frozen",
        smoke: "uv run python finetune.py --smoke --max-steps 40 --model $WHISPER_DIR --corpus $AUDIO_CORPUS_DIR",
        run: "uv run torchrun --nproc_per_node=2 finetune.py --epochs 5 --model $WHISPER_DIR --corpus $AUDIO_CORPUS_DIR",
        verify: "uv run python eval_wer.py --ckpt outputs/best --out outputs/wer_report.json",
      },
      smokeRef: {
        summary: "40 step 时 loss 落在 0.72–0.98，显存峰值 <= 44 GB",
        maxMinutes: 5,
        metrics: {
          loss_at_40: [0.72, 0.98],
        },
      },
      deliver: {
        kind: "pr",
        target: "https://github.com/lab-speech/whisper-academic",
        branch: "results/accent-50h-v1-4",
        note: "提交 wer_report.json 与错误样本抽样表",
      },
      acceptance: [
        { text: "完成 5 epoch 训练并输出 dev/test 集 WER", check: "wer_report.json 包含 wer_dev 与 wer_test" },
        { text: "相对基线模型（WER 11.4%）有明显下降且无空转录", check: "wer_test < 9.0 且 empty_predictions == 0" },
      ],
      deadline: "2026-12-08",
      thanks: "ICASSP 论文致谢 + 返校聚餐",
      mode: "open",
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: true,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: {
      id: "pre_seed_05",
      actorId: "usr_chenmu",
      actorName: "陈牧",
      gpuProfileId: "gpu_chenmu_a100",
      passed: true,
      items: [
        { name: "GPU 与显存", status: "pass", detail: "8×A100 80GB 充裕" },
        {
          name: "公共模型 whisper-large-v3",
          status: "pass",
          detail: "本地已缓存",
          cachedLocalPath: "/mnt/shared-models/whisper-large-v3",
        },
      ],
      cachedDatasetHits: ["whisper-large-v3"],
      missingDatasets: [],
      summary: "硬件与 whisper-large-v3 缓存就绪",
      createdAt: "2026-12-04T06:10:00.000Z",
      via: "agent",
    },
    returnInfo: null,
    progress: {
      phase: "collecting",
      percent: 100,
      step: "epoch 5/5 完成，eval_wer.py 已输出报告",
      checkpoint: "outputs/best",
      updatedAt: "2026-12-05T07:50:00.000Z",
      updatedVia: "agent",
    },
    submission: {
      status: "submitted",
      deliverKind: "pr",
      artifactUrl: "https://github.com/lab-speech/whisper-academic/pull/18",
      summary: "2×A100 跑满 5 epoch，实际耗时 2.7h（5.4 卡时）。dev WER 降至 6.42%，test WER 降至 7.18%，零空转录。",
      actualCommit: "e19f73c20b5a",
      gpuUsed: "2×NVIDIA A100 80GB",
      actualGpuHours: 5.4,
      metrics: {
        epochs: 5,
        wer_dev: 6.42,
        wer_test: 7.18,
        empty_predictions: 0,
      },
      acceptanceChecks: [
        { index: 0, text: "完成 5 epoch 训练并输出 dev/test 集 WER", passed: true, evidence: "wer_dev=6.42%, wer_test=7.18%" },
        { index: 1, text: "相对基线模型（WER 11.4%）有明显下降且无空转录", passed: true, evidence: "7.18 < 9.0, empty_predictions=0" },
      ],
      draftedBy: "usr_chenmu",
      draftedAt: "2026-12-05T07:55:00.000Z",
      draftedVia: "agent",
      submittedBy: "usr_chenmu",
      submittedAt: "2026-12-05T08:15:00.000Z",
    },
    createdAt: "2026-12-03T18:00:00.000Z",
    updatedAt: "2026-12-05T08:15:00.000Z",
    publishedAt: "2026-12-03T18:30:00.000Z",
    claimedAt: "2026-12-04T06:20:00.000Z",
    completedAt: null,
  };

  // 6. LR-0006: draft (owned by 周一舟, 1 pledge unchecked so readiness gate shows live status)
  const q6: Quest = {
    id: "LR-0006",
    ownerId: "usr_zhouyz",
    assigneeId: null,
    assigneeGpuId: null,
    state: "draft",
    phase: null,
    flags: [],
    claimPlan: null,
    claimNote: null,
    version: 1,
    spec: {
      schemaVersion: 2,
      revision: 1,
      title: "CIFAR-100 蒸馏温度超参网格扫描",
      goal: "对比 T∈{2,4,6,8} 四组蒸馏温度在 ResNet-50→ResNet-18 上的泛化差距",
      context: "小体量快速对照实验，适合 4090 夜间顺手跑完；当前草稿待二次核对数据路径承诺后发布。",
      commit: "1b7e904d2c6f",
      repoUrl: "https://github.com/zhou-lab/kd-temperature-sweep",
      env: "PyTorch 2.4 / CUDA 12.1 / uv sync --frozen",
      gpu: {
        type: "RTX 4090 24GB",
        count: 2,
        vramGb: 24,
        diskGb: 30,
        estHours: 3.5,
        maxHours: 5,
        resumable: false,
        basis: "校内单卡实测单组温度 1.6 小时，2 卡并行 4 组预计 3.5 小时，显存峰值 9 GB",
        humanEffort: "约 5 分钟（跑完导出 csv 表格）",
      },
      inputs: [
        {
          kind: "public_dataset",
          id: "cifar-100",
          version: "pytorch-std",
          sizeGb: 0.2,
          sizeLabel: "200 MB",
          envVar: "CIFAR_DIR",
          access: "标准公共数据集，可复用本地缓存",
        },
      ],
      commands: {
        prepare: "uv sync --frozen",
        smoke: "uv run python sweep.py --smoke --temps 2 --epochs 2 --data $CIFAR_DIR",
        run: "uv run python sweep.py --temps 2,4,6,8 --epochs 200 --gpus 2 --data $CIFAR_DIR",
        verify: "uv run python scripts/check_table.py --out outputs/sweep.csv",
      },
      smokeRef: {
        summary: "2 epoch 冒烟时 val_acc 落在 18%–26%，单 epoch <= 18 秒",
        maxMinutes: 2,
        metrics: {
          val_acc_at_2ep: [18, 26],
        },
      },
      deliver: {
        kind: "pr",
        target: "https://github.com/zhou-lab/kd-temperature-sweep",
        branch: "results/temp-sweep",
      },
      acceptance: [
        { text: "输出包含 T=2,4,6,8 四行指标的 sweep.csv", check: "sweep.csv 含 4 行完整记录且无 NaN" },
      ],
      deadline: "2026-12-16",
      thanks: "组会分享完整蒸馏代码与结果",
      mode: "open",
    },
    pledges: {
      codeDebuggedAndSmokePassed: true,
      dependenciesAccessible: false,
    },
    parentQuestId: null,
    reusesEnvFrom: null,
    latestPrecheck: null,
    returnInfo: null,
    progress: null,
    submission: null,
    createdAt: "2026-12-05T10:30:00.000Z",
    updatedAt: "2026-12-05T10:30:00.000Z",
    publishedAt: null,
    claimedAt: null,
    completedAt: null,
  };

  const quests = [q1, q2, q3, q4, q5, q6];

  const events: QuestEvent[] = [
    // LR-0001 events
    {
      id: "evt_seed_101",
      questId: "LR-0001",
      actorId: "usr_zhouyz",
      type: "created",
      summary: "创建了委托草稿「ViT-L LoRA r=8 ImageNet-1k 基线训练」",
      via: "agent",
      createdAt: "2026-11-30T10:00:00.000Z",
    },
    {
      id: "evt_seed_102",
      questId: "LR-0001",
      actorId: "usr_zhouyz",
      type: "published",
      summary: "发布了委托「ViT-L LoRA r=8 ImageNet-1k 基线训练」",
      via: "human",
      createdAt: "2026-11-30T10:20:00.000Z",
    },
    {
      id: "evt_seed_103",
      questId: "LR-0001",
      actorId: "usr_chenmu",
      type: "precheck",
      summary: "完成了前置检查（通过）：硬件充裕，imagenet-1k 本地已缓存（免下载 150 GB）",
      via: "agent",
      createdAt: "2026-11-30T12:10:00.000Z",
    },
    {
      id: "evt_seed_104",
      questId: "LR-0001",
      actorId: "usr_chenmu",
      type: "claimed",
      summary: "接取了委托（计划：tonight）",
      via: "human",
      createdAt: "2026-11-30T13:00:00.000Z",
    },
    {
      id: "evt_seed_105",
      questId: "LR-0001",
      actorId: "usr_chenmu",
      type: "submitted",
      summary: "提交了实验结果：https://github.com/zhou-lab/vit-lora-ablation/pull/12",
      via: "human",
      createdAt: "2026-12-01T09:05:00.000Z",
    },
    {
      id: "evt_seed_106",
      questId: "LR-0001",
      actorId: "usr_zhouyz",
      type: "accepted",
      summary: "验收通过并结案：指标非常稳，谢谢陈师兄！马上基于这单追加 r=16 对照。",
      via: "human",
      createdAt: "2026-12-01T11:20:00.000Z",
    },

    // LR-0002 events
    {
      id: "evt_seed_201",
      questId: "LR-0002",
      actorId: "usr_zhouyz",
      type: "derived",
      summary: "基于 LR-0001 派生了追加实验草稿「ViT-L LoRA r=16 消融对照实验（复用 LR-0001 环境）」",
      payload: { parentQuestId: "LR-0001", reusesEnvFrom: "LR-0001" },
      via: "agent",
      createdAt: "2026-12-04T15:00:00.000Z",
    },
    {
      id: "evt_seed_202",
      questId: "LR-0002",
      actorId: "usr_zhouyz",
      type: "published",
      summary: "发布了委托「ViT-L LoRA r=16 消融对照实验（复用 LR-0001 环境）」",
      via: "human",
      createdAt: "2026-12-05T09:10:00.000Z",
    },

    // LR-0003 events
    {
      id: "evt_seed_301",
      questId: "LR-0003",
      actorId: "usr_xutl",
      type: "published",
      summary: "发布了委托「Llama-3-8B 学术写作领域 LoRA + DPO 微调」",
      via: "human",
      createdAt: "2026-12-04T19:20:00.000Z",
    },
    {
      id: "evt_seed_302",
      questId: "LR-0003",
      actorId: "usr_chenmu",
      type: "claimed",
      summary: "接取了委托（计划：immediate）",
      via: "human",
      createdAt: "2026-12-05T04:30:00.000Z",
    },
    {
      id: "evt_seed_303",
      questId: "LR-0003",
      actorId: "usr_chenmu",
      type: "progress",
      summary: "更新阶段为 running（62%） · epoch 2/3 · step 1860/3000 · dpo_loss=0.412",
      via: "agent",
      createdAt: "2026-12-05T11:45:00.000Z",
    },

    // LR-0004 events
    {
      id: "evt_seed_401",
      questId: "LR-0004",
      actorId: "usr_zhouyz",
      type: "published",
      summary: "发布了委托「BEVFormer 轻量化多视角检测 nuScenes 消融」",
      via: "human",
      createdAt: "2026-12-04T10:00:00.000Z",
    },
    {
      id: "evt_seed_402",
      questId: "LR-0004",
      actorId: "usr_hanxu",
      type: "claimed",
      summary: "接取了委托（计划：tonight）",
      via: "human",
      createdAt: "2026-12-04T14:20:00.000Z",
    },
    {
      id: "evt_seed_403",
      questId: "LR-0004",
      actorId: "usr_hanxu",
      type: "returned",
      summary: "退回给委托人（smoke_mismatch）：50 iter 冒烟未通过：第 38 iter 起 loss 飙升至 6.84 并在第 42 iter 出现 grad_norm=nan",
      via: "agent",
      createdAt: "2026-12-04T22:15:00.000Z",
    },

    // LR-0005 events
    {
      id: "evt_seed_501",
      questId: "LR-0005",
      actorId: "usr_xutl",
      type: "published",
      summary: "发布了委托「Whisper-large-v3 学术口音微调评测（50h 语料）」",
      via: "human",
      createdAt: "2026-12-03T18:30:00.000Z",
    },
    {
      id: "evt_seed_502",
      questId: "LR-0005",
      actorId: "usr_chenmu",
      type: "claimed",
      summary: "接取了委托（计划：immediate）",
      via: "human",
      createdAt: "2026-12-04T06:20:00.000Z",
    },
    {
      id: "evt_seed_503",
      questId: "LR-0005",
      actorId: "usr_chenmu",
      type: "submission_drafted",
      summary: "准备了交付草稿（pr）：https://github.com/lab-speech/whisper-academic/pull/18",
      via: "agent",
      createdAt: "2026-12-05T07:55:00.000Z",
    },
    {
      id: "evt_seed_504",
      questId: "LR-0005",
      actorId: "usr_chenmu",
      type: "submitted",
      summary: "提交了实验结果：https://github.com/lab-speech/whisper-academic/pull/18",
      via: "human",
      createdAt: "2026-12-05T08:15:00.000Z",
    },

    // LR-0006 events
    {
      id: "evt_seed_601",
      questId: "LR-0006",
      actorId: "usr_zhouyz",
      type: "created",
      summary: "创建了委托草稿「CIFAR-100 蒸馏温度超参网格扫描」",
      via: "human",
      createdAt: "2026-12-05T10:30:00.000Z",
    },
  ];

  withTransaction(db, () => {
    const insertUser = db.prepare(
      `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const u of users) {
      insertUser.run(u.id, u.username, u.displayName, u.role, u.title, demoPassHash, u.createdAt);
    }

    // Seed 1 active invite code for admin demo
    db.prepare(
      `INSERT INTO invites (code, created_by, role, note, expires_at, used_by, used_at, created_at)
       VALUES (?, ?, 'member', ?, ?, NULL, NULL, ?)`,
    ).run(
      "LR-DEMO-2026",
      "usr_chenmu",
      "课题组新同学演示邀请码",
      new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      "2026-12-05T08:00:00.000Z",
    );

    const insertGpu = db.prepare(
      `INSERT INTO gpus (
        id, user_id, label, gpu_model, gpu_count, vram_gb, free_disk_gb,
        status, note, cached_datasets_json, visible, updated_at, updated_via
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const g of gpus) {
      insertGpu.run(
        g.id,
        g.userId,
        g.label,
        g.gpuModel,
        g.gpuCount,
        g.vramGb,
        g.freeDiskGb,
        g.status,
        g.note,
        JSON.stringify(g.cachedDatasets),
        g.visible,
        g.updatedAt,
        g.updatedVia,
      );
    }

    for (const q of quests) {
      insertQuest(db, q);
    }
    for (const evt of events) {
      insertQuestEvent(db, evt);
    }
    syncQuestSequence(db, quests.length);
  });

  return {
    seeded: true,
    users: users.length,
    gpus: gpus.length,
    quests: quests.length,
  };
}

// CLI execution entrypoint: `tsx server/seed.ts`
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const dbPath = process.env.RELAY_DB_PATH || "./data/lab-relay.sqlite";
  const db = openDatabase(dbPath);
  try {
    const res = seedDemoData(db);
    if (res.seeded) {
      console.log(
        `[lab-relay] 已写入演示数据到 ${dbPath}：${res.users} 位成员、${res.gpus} 台算力档案、${res.quests} 条委托（登录密码均为 demo1234）`,
      );
    } else {
      console.log(`[lab-relay] 数据库 ${dbPath} 已有成员记录，跳过演示数据填充。`);
    }
  } finally {
    db.close();
  }
}
