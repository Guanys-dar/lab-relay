import { serializeRelayYaml, type RelayManifest } from "../../shared";

function defaultDeadline(): string {
  const d = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function createSampleManifest(): RelayManifest {
  return {
    schemaVersion: 2,
    title: "ViT-B LoRA rank=8 消融实验",
    goal: "对比 LoRA rank=8 与全量微调在 ImageNet-1k 的 Top-1 精度差，补齐论文表 3。",
    context:
      "已在实验室单卡 4090 上调通代码与数据加载并完成 50 step 冒烟测试，需要 4×A100 跑完 90 epoch 正式训练。",
    commit: "3f2a9c1b4d8e",
    repoUrl: "https://github.com/your-lab/vit-lora",
    env: "PyTorch 2.4 / CUDA 12.1 / uv sync --frozen",
    gpu: {
      type: "A100 80G",
      count: 4,
      vramGb: 80,
      diskGb: 300,
      estHours: 12,
      maxHours: 18,
      resumable: true,
      basis: "单卡 4090 实测 0.64s/step，4×A100 折算约 12 小时，显存峰值 68 GB",
      humanEffort: "约 15 分钟（核对数据路径并提 PR）",
    },
    inputs: [
      {
        kind: "public_dataset",
        id: "imagenet-1k",
        name: "ImageNet-1k",
        version: "2024-06",
        sizeGb: 150,
        sizeLabel: "150 GB",
        envVar: "IMAGENET_DIR",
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
      metrics: {
        loss_at_50: [4.2, 5.0],
        sec_per_step: [0.55, 0.8],
      },
    },
    deliver: {
      kind: "pr",
      target: "https://github.com/your-lab/vit-lora",
      branch: "results/vit-lora-r8",
      note: "提交 outputs/metrics.json 与关键训练日志摘要即可，无需上传大模型权重",
    },
    acceptance: [
      {
        text: "完成 90 epoch 训练并输出最终验证集 Top-1 / Top-5 指标",
        check: "outputs/metrics.json 中 epochs == 90 且无 NaN",
      },
      {
        text: "保留最终评估日志与配置文件",
        check: "PR 包含 outputs/eval_summary.md 与实际使用的 config.yaml",
      },
    ],
    deadline: defaultDeadline(),
    thanks: "论文致谢，回校请喝咖啡",
    mode: "open",
    adjustable: ["batch_size（显存紧时可减半并保持梯度累积）", "num_workers"],
    fixed: ["lr=3e-4", "lora_rank=8", "seed=42"],
  };
}

export function createSampleYaml(): string {
  return serializeRelayYaml(createSampleManifest());
}

export function createEmptyManifest(): RelayManifest {
  return {
    schemaVersion: 2,
    title: "",
    goal: "",
    context: "",
    commit: "",
    repoUrl: "",
    env: "PyTorch 2.4 / CUDA 12.1",
    gpu: {
      type: "RTX 4090 / A100",
      count: 1,
      vramGb: 24,
      diskGb: 100,
      estHours: 4,
      maxHours: 8,
      resumable: true,
      basis: "",
      humanEffort: "约 15 分钟",
    },
    inputs: [],
    commands: {
      prepare: "",
      smoke: "",
      run: "",
      verify: "",
    },
    smokeRef: {
      summary: "",
      maxMinutes: 10,
    },
    deliver: {
      kind: "pr",
      target: "",
      branch: "",
      note: "",
    },
    acceptance: [{ text: "", check: "" }],
    deadline: defaultDeadline(),
    thanks: "",
    mode: "open",
  };
}
