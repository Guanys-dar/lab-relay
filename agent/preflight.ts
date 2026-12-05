import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateReadiness,
  matchQuestToGpu,
  parseRelayYaml,
  scanForSecretsAndPaths,
  type AcceptanceCheckResult,
  type DeliverKind,
  type GpuMatchResult,
  type GpuProfile,
  type PrecheckItem,
  type PublisherPledges,
  type Quest,
  type QuestPhase,
  type ReadinessReport,
  type RelayManifest,
  type ReturnCategory,
  type ScanFinding,
  type SubmissionDraftPayload,
} from "../shared";
import { RelayClient } from "./client";
import {
  listAvailableDatasetIds,
  resolveLocalDatasets,
  type LocalDatasetResolution,
} from "./datasets";

export interface GitRepoInfo {
  isGitRepo: boolean;
  headCommit?: string;
  remoteUrl?: string;
  dirty: boolean;
  dirtyFiles: string[];
  commitMatchesHead?: boolean;
}

export interface CommandRunResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  elapsedSeconds: number;
  output: string;
  tail: string;
}

export interface PublisherPreflightOptions {
  filePath?: string;
  yamlText?: string;
  cwd?: string;
  pledges?: Partial<PublisherPledges>;
  runSmoke?: boolean;
  smokeTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface PublisherPreflightResult {
  ok: boolean;
  filePath?: string;
  yamlText: string;
  parseErrors: string[];
  parseWarnings: string[];
  manifest?: RelayManifest;
  readiness?: ReadinessReport;
  secretFindings: ScanFinding[];
  localPathFindings: ScanFinding[];
  git: GitRepoInfo;
  smoke?: CommandRunResult;
}

export interface LocalHardwareProbe {
  gpuDetected: boolean;
  gpuSource: "override" | "env" | "nvidia-smi" | "unavailable";
  gpuModel: string;
  gpuCount: number;
  vramGb: number;
  freeDiskGb: number;
  diskSource: "override" | "env" | "df" | "unavailable";
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  pythonVersion?: string;
  driverVersion?: string;
}

export interface ProbeHardwareOverrides {
  gpuModel?: string;
  gpuCount?: number;
  vramGb?: number;
  freeDiskGb?: number;
  workdir?: string;
}

export interface ReceiverPrecheckResult {
  passed: boolean;
  items: PrecheckItem[];
  cachedDatasetHits: string[];
  missingDatasets: string[];
  summary: string;
  match: GpuMatchResult;
  datasetResolution: LocalDatasetResolution;
  hardware: LocalHardwareProbe;
}

export interface RunQuestExecutionOptions {
  workdir?: string;
  datasetsFile?: string;
  dryRun?: boolean;
  deliverUrl?: string;
  deliverKind?: DeliverKind;
  gpuLabel?: string;
  smokeTimeoutMs?: number;
  runTimeoutMs?: number;
  prepareTimeoutMs?: number;
  verifyTimeoutMs?: number;
  progressIntervalMs?: number;
  hardwareOverrides?: ProbeHardwareOverrides;
  onLog?: (message: string) => void;
}

export interface RunQuestDryRunResult {
  status: "dry_run";
  questId: string;
  workdir: string;
  phases: Array<{ phase: QuestPhase; name: "prepare" | "smoke" | "run" | "verify"; command: string }>;
  injectedEnvKeys: string[];
  datasetResolution: LocalDatasetResolution;
  webUrl: string;
  next: string;
}

export interface RunQuestReturnedResult {
  status: "returned";
  questId: string;
  failedStage: "prepare" | "smoke" | "run" | "verify";
  failedPhase: QuestPhase;
  category: ReturnCategory;
  reason: string;
  logExcerpt: string;
  elapsedSeconds: number;
  webUrl: string;
  next: string;
}

export interface RunQuestDraftSubmittedResult {
  status: "draft_submitted";
  questId: string;
  elapsedSeconds: number;
  actualGpuHours: number;
  submission: SubmissionDraftPayload;
  datasetResolution: LocalDatasetResolution;
  webUrl: string;
  next: string;
}

export type RunQuestExecutionResult =
  | RunQuestDryRunResult
  | RunQuestReturnedResult
  | RunQuestDraftSubmittedResult;

const LOG_REDACT_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bhf_[A-Za-z0-9]{20,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\blr_[A-Za-z0-9_-]{16,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._-]{20,}\b/g,
  /(\b(?:https?|s3|ftp|ssh):\/\/[^/\s:@]{2,}:)[^/\s@]{4,}(@[^\s]+)/gi,
  /([?&](?:X-Amz-Signature|AWSAccessKeyId|X-Oss-Signature|sig)=)[A-Za-z0-9%_+-]{12,}/gi,
  /(\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|HF_TOKEN|WANDB_API_KEY|AWS_SECRET_ACCESS_KEY)\s*[:=]\s*["']?)(?!\$)(?!\{)[A-Za-z0-9._/+-]{12,}(["']?)/g,
];

export function redactSecretsInText(raw: string): string {
  let out = raw;
  out = out.replace(LOG_REDACT_PATTERNS[0], "[REDACTED_PRIVATE_KEY]");
  for (let i = 1; i <= 6; i += 1) {
    out = out.replace(LOG_REDACT_PATTERNS[i], "[REDACTED_TOKEN]");
  }
  out = out.replace(LOG_REDACT_PATTERNS[7], "$1[REDACTED_TOKEN]");
  out = out.replace(LOG_REDACT_PATTERNS[8], "$1[REDACTED_SECRET]$2");
  out = out.replace(LOG_REDACT_PATTERNS[9], "$1[REDACTED_SIG]");
  out = out.replace(LOG_REDACT_PATTERNS[10], "$1[REDACTED_SECRET]$2");
  return out;
}

export function redactLogTail(raw: string, maxLines = 60, maxChars = 4000): string {
  const redacted = redactSecretsInText(raw);
  const lines = redacted.replace(/\r\n/g, "\n").split("\n");
  const sliced = lines.slice(-maxLines).join("\n").trim();
  if (sliced.length <= maxChars) return sliced;
  return `…(truncated)…\n${sliced.slice(-maxChars)}`;
}

export function inspectGitRepo(cwd: string = process.cwd()): GitRepoInfo {
  const runGit = (args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      }).trim();
    } catch {
      return undefined;
    }
  };

  const inside = runGit(["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") {
    return {
      isGitRepo: false,
      dirty: false,
      dirtyFiles: [],
    };
  }

  const headCommit = runGit(["rev-parse", "HEAD"]);
  const remoteUrl = runGit(["remote", "get-url", "origin"]);
  const statusOut = runGit(["status", "--porcelain"]) ?? "";
  const dirtyFiles = statusOut
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    isGitRepo: true,
    ...(headCommit ? { headCommit } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
  };
}

export function scaffoldRelayYaml(cwd: string = process.cwd()): string {
  const git = inspectGitRepo(cwd);
  const repoUrl = git.remoteUrl || "https://github.com/your-lab/your-repo";
  const commit = git.headCommit ? git.headCommit.slice(0, 12) : "000000000000";
  const deadlineDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  return `# Lab Relay v2 委托规格书（relay.yaml）
# 委托人负责：本地调通代码 + 固定 commit + 小样本冒烟实测 + 有依据的算力预估
# 严禁写入任何 Token、私钥、签名链接或本机绝对路径（/Users/...、/home/...）
schemaVersion: 2

title: 请填写实验标题（例如：ViT-L LoRA r=8 图像分类消融实验）
goal: 请写明本次实验的核心目标与要产出的关键指标
context: 说明已完成的小卡调通情况，以及为什么需要当前规模的算力

repoUrl: ${repoUrl}
commit: "${commit}"
env: PyTorch 2.4 / CUDA 12.1 / uv sync --frozen

gpu:
  type: A100 80GB
  count: 4
  vramGb: 80
  diskGb: 200
  estHours: 6
  maxHours: 10
  # 预计超过 8 小时（estHours > 8）时必须为 true
  resumable: true
  # 至少 12 字的实测折算依据，不要拍脑袋估算
  basis: 单卡 4090 实测单步耗时 0.8s、显存峰值 20GB，折算 4 卡 A100 约 6 小时完成
  humanEffort: 约 10 分钟（启动命令并提交结果 PR）

inputs:
  # 公共数据集使用标准 ID，冒险者端会优先命中本地 datasets.yaml 共享缓存，免去 TB 级下载
  - kind: public_dataset
    id: ImageNet-1k
    version: "2024-06"
    sizeGb: 150
    sizeLabel: 150 GB
    envVar: IMAGENET_DIR
    access: 公共数据集，优先复用本地缓存
  # 如有私有数据可取消注释；接取前平台会自动脱敏 uri 和 access，绝不要放明文凭证
  # - kind: private_data
  #   id: lab-custom-splits
  #   version: v1.0
  #   sizeGb: 2
  #   sizeLabel: 2 GB
  #   uri: s3://lab-private-bucket/splits-v1.tar.gz
  #   access: 接取后由委托人线下发只读临时凭据

commands:
  prepare: uv sync --frozen
  smoke: uv run python train.py --smoke --max-steps 50 --data $IMAGENET_DIR
  run: uv run torchrun --nproc_per_node=4 train.py --resume auto --data $IMAGENET_DIR
  verify: uv run python scripts/verify_metrics.py --out outputs/metrics.json

smokeRef:
  summary: 50 step 时 loss 落在 4.2-5.0，单步耗时 0.55-0.80s，显存峰值 <= 72 GB
  maxMinutes: 10
  metrics:
    loss_at_50: [4.2, 5.0]
    sec_per_step: [0.55, 0.8]

deliver:
  kind: pr # pr | link | other
  target: ${repoUrl}
  branch: results/experiment-01
  note: 提交 metrics.json、训练配置与日志摘要

acceptance:
  - text: 完成全部 epoch 训练并输出最终验证集指标
    check: outputs/metrics.json 存在且包含最终评估指标
  - text: 确认代码基于指定 commit 运行并记录关键日志

deadline: "${deadlineDate}"
thanks: 论文致谢 + 返校请喝咖啡
mode: open # open | directed（指名时需填写 targetUserId）
# targetUserId: usr_xxx
adjustable:
  - dataloader num_workers
  - gradient_accumulation_steps
fixed:
  - learning_rate
  - random_seed
`;
}

export async function runShellCommand(options: {
  command: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onLine?: (line: string) => void;
}): Promise<CommandRunResult> {
  const startMs = Date.now();
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const maxCaptureChars = 200_000;

  return new Promise<CommandRunResult>((resolve) => {
    const child = spawn("/bin/sh", ["-c", options.command], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let combined = "";
    let lineBuffer = "";
    let timedOut = false;
    let settled = false;

    const appendChunk = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      combined += text;
      if (combined.length > maxCaptureChars) {
        combined = combined.slice(-maxCaptureChars);
      }
      if (options.onLine) {
        lineBuffer += text;
        const parts = lineBuffer.split(/\r?\n/);
        lineBuffer = parts.pop() ?? "";
        for (const line of parts) {
          const trimmed = line.trim();
          if (trimmed) options.onLine(trimmed);
        }
      }
    };

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);

    const killTree = () => {
      if (child.pid && process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // Fall back to direct kill
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited
      }
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killTree();
          }, timeoutMs)
        : undefined;

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (lineBuffer.trim() && options.onLine) {
        options.onLine(lineBuffer.trim());
      }
      const elapsedSeconds = Math.round(((Date.now() - startMs) / 1000) * 100) / 100;
      const ok = !timedOut && exitCode === 0 && signal === null;
      resolve({
        command: options.command,
        ok,
        exitCode,
        signal,
        timedOut,
        elapsedSeconds,
        output: combined,
        tail: redactLogTail(combined),
      });
    };

    child.on("error", (err) => {
      combined += `\n[spawn error] ${err.message}\n`;
      finish(127, null);
    });

    child.on("close", (code, signal) => {
      finish(code, signal);
    });
  });
}

function dedupeFindings(findings: ScanFinding[]): ScanFinding[] {
  const seen = new Set<string>();
  const out: ScanFinding[] = [];
  for (const item of findings) {
    const key = `${item.kind}|${item.rule}|${item.match}|${item.field ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function runPublisherPreflight(
  options: PublisherPreflightOptions,
): Promise<PublisherPreflightResult> {
  const cwd = options.cwd ?? process.cwd();
  const git = inspectGitRepo(cwd);

  let yamlText = options.yamlText ?? "";
  let filePath = options.filePath;
  if (!yamlText) {
    const resolvedFile = path.resolve(cwd, filePath || "relay.yaml");
    filePath = resolvedFile;
    if (!fs.existsSync(resolvedFile)) {
      return {
        ok: false,
        filePath: resolvedFile,
        yamlText: "",
        parseErrors: [`找不到委托书文件：${resolvedFile}（可先运行 \`lab-relay init\` 生成模板）`],
        parseWarnings: [],
        secretFindings: [],
        localPathFindings: [],
        git,
      };
    }
    yamlText = fs.readFileSync(resolvedFile, "utf8");
  }

  const parsed = parseRelayYaml(yamlText);
  const rawFindings = scanForSecretsAndPaths(yamlText);

  if (!parsed.ok) {
    const secretFindings = dedupeFindings(rawFindings.filter((f) => f.kind === "secret"));
    const localPathFindings = dedupeFindings(rawFindings.filter((f) => f.kind === "local_path"));
    return {
      ok: false,
      ...(filePath ? { filePath } : {}),
      yamlText,
      parseErrors: parsed.errors,
      parseWarnings: [],
      secretFindings,
      localPathFindings,
      git,
    };
  }

  const manifest = parsed.manifest;
  if (git.headCommit && manifest.commit) {
    git.commitMatchesHead =
      git.headCommit.toLowerCase().startsWith(manifest.commit.trim().toLowerCase()) ||
      manifest.commit.trim().toLowerCase().startsWith(git.headCommit.slice(0, 7).toLowerCase());
  }

  const manifestFindings = scanForSecretsAndPaths(manifest);
  // Keep field-attributed manifest findings first, then add any raw YAML findings (e.g. in comments) not already matched
  const matchedPairs = new Set(manifestFindings.map((f) => `${f.kind}|${f.rule}|${f.match}`));
  const extraRaw = rawFindings.filter(
    (f) => !matchedPairs.has(`${f.kind}|${f.rule}|${f.match}`),
  );
  const allFindings = dedupeFindings([...manifestFindings, ...extraRaw]);
  const secretFindings = allFindings.filter((f) => f.kind === "secret");
  const localPathFindings = allFindings.filter((f) => f.kind === "local_path");

  const readiness = evaluateReadiness(manifest, options.pledges);
  const parseWarnings = [...parsed.warnings];
  if (git.isGitRepo && git.dirty) {
    parseWarnings.push(
      `当前 Git 工作区有 ${git.dirtyFiles.length} 处未提交改动，发布前请务必提交并推送固定 commit`,
    );
  }
  if (git.isGitRepo && git.headCommit && git.commitMatchesHead === false) {
    parseWarnings.push(
      `relay.yaml 中的 commit（${manifest.commit}）与当前 HEAD（${git.headCommit.slice(0, 12)}）不一致`,
    );
  }

  let smoke: CommandRunResult | undefined;
  if (options.runSmoke && secretFindings.length === 0 && localPathFindings.length === 0) {
    const defaultTimeout =
      manifest.smokeRef.maxMinutes && manifest.smokeRef.maxMinutes > 0
        ? Math.min(manifest.smokeRef.maxMinutes, 30) * 60_000
        : 10 * 60_000;
    smoke = await runShellCommand({
      command: manifest.commands.smoke,
      cwd,
      env: options.env ?? process.env,
      timeoutMs: options.smokeTimeoutMs ?? defaultTimeout,
    });
  }

  const ok =
    secretFindings.length === 0 &&
    localPathFindings.length === 0 &&
    (!smoke || smoke.ok);

  return {
    ok,
    ...(filePath ? { filePath } : {}),
    yamlText,
    parseErrors: [],
    parseWarnings,
    manifest,
    readiness,
    secretFindings,
    localPathFindings,
    git,
    ...(smoke ? { smoke } : {}),
  };
}

function parsePositiveNumber(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function probeLocalEnvironment(
  overrides: ProbeHardwareOverrides = {},
): LocalHardwareProbe {
  const workdir = overrides.workdir ?? process.cwd();

  let gpuDetected = false;
  let gpuSource: LocalHardwareProbe["gpuSource"] = "unavailable";
  let gpuModel = "unknown";
  let gpuCount = 0;
  let vramGb = 0;
  let driverVersion: string | undefined;

  const envModel = process.env.RELAY_GPU_MODEL?.trim();
  const envCount = parsePositiveNumber(process.env.RELAY_GPU_COUNT);
  const envVram = parsePositiveNumber(process.env.RELAY_GPU_VRAM_GB);

  if (
    overrides.gpuModel !== undefined ||
    overrides.gpuCount !== undefined ||
    overrides.vramGb !== undefined
  ) {
    gpuDetected = true;
    gpuSource = "override";
    gpuModel = overrides.gpuModel?.trim() || envModel || "GPU";
    gpuCount = overrides.gpuCount ?? envCount ?? 1;
    vramGb = overrides.vramGb ?? envVram ?? 24;
  } else if (envModel || envCount || envVram) {
    gpuDetected = true;
    gpuSource = "env";
    gpuModel = envModel || "GPU";
    gpuCount = Math.round(envCount ?? 1);
    vramGb = Math.round(envVram ?? 24);
  } else {
    try {
      const out = execFileSync(
        "nvidia-smi",
        ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 4000,
        },
      ).trim();

      const lines = out
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        const parsedRows = lines
          .map((line) => line.split(",").map((part) => part.trim()))
          .filter((parts) => parts.length >= 2);
        if (parsedRows.length > 0) {
          gpuDetected = true;
          gpuSource = "nvidia-smi";
          gpuModel = parsedRows[0][0] || "NVIDIA GPU";
          gpuCount = parsedRows.length;
          const mems = parsedRows
            .map((parts) => Number(parts[1]))
            .filter((n) => Number.isFinite(n) && n > 0);
          const minMib = mems.length > 0 ? Math.min(...mems) : 0;
          vramGb = minMib > 0 ? Math.round(minMib / 1024) : 0;
          if (parsedRows[0][2]) {
            driverVersion = parsedRows[0][2];
          }
        }
      }
    } catch {
      // Graceful fallback when nvidia-smi is unavailable (e.g. macOS or login node)
    }
  }

  let freeDiskGb = 0;
  let diskSource: LocalHardwareProbe["diskSource"] = "unavailable";
  const envDisk = parsePositiveNumber(process.env.RELAY_FREE_DISK_GB);

  if (overrides.freeDiskGb !== undefined && Number.isFinite(overrides.freeDiskGb)) {
    freeDiskGb = Math.max(0, Math.floor(overrides.freeDiskGb));
    diskSource = "override";
  } else if (envDisk !== undefined) {
    freeDiskGb = Math.floor(envDisk);
    diskSource = "env";
  } else {
    try {
      const targetDir = fs.existsSync(workdir) ? workdir : process.cwd();
      const dfOut = execFileSync("df", ["-Pk", targetDir], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      }).trim();
      const rows = dfOut.split("\n").filter((r) => r.trim().length > 0);
      if (rows.length >= 2) {
        const cols = rows[rows.length - 1].trim().split(/\s+/);
        // POSIX `df -Pk`: Filesystem 1024-blocks Used Available Capacity Mounted-on
        const availKb = Number(cols[3]);
        if (Number.isFinite(availKb) && availKb >= 0) {
          freeDiskGb = Math.floor(availKb / (1024 * 1024));
          diskSource = "df";
        }
      }
    } catch {
      // Ignore if df is unavailable
    }
  }

  let pythonVersion: string | undefined;
  try {
    const pyOut = execFileSync("python3", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 2000,
    }).trim();
    if (pyOut) pythonVersion = pyOut;
  } catch {
    // Optional
  }

  return {
    gpuDetected,
    gpuSource,
    gpuModel,
    gpuCount,
    vramGb,
    freeDiskGb,
    diskSource,
    platform: os.platform(),
    arch: os.arch(),
    nodeVersion: process.version,
    ...(pythonVersion ? { pythonVersion } : {}),
    ...(driverVersion ? { driverVersion } : {}),
  };
}

export function formatEnvironmentSnapshot(
  hardware: LocalHardwareProbe,
  cachedDatasets: string[] = [],
): string {
  // Never include hostname, IP, username, or secret env vars
  const lines = [
    "[Environment Snapshot]",
    `os=${hardware.platform}/${hardware.arch} node=${hardware.nodeVersion}${hardware.pythonVersion ? ` python="${hardware.pythonVersion}"` : ""}`,
    hardware.gpuDetected
      ? `gpu=${hardware.gpuCount}x ${hardware.gpuModel} (${hardware.vramGb} GB VRAM)${hardware.driverVersion ? ` driver=${hardware.driverVersion}` : ""}`
      : "gpu=not_detected",
    `free_disk_gb=${hardware.freeDiskGb}`,
    `cached_datasets=${cachedDatasets.length > 0 ? cachedDatasets.join(",") : "none"}`,
  ];
  return lines.join("\n");
}

export function runReceiverPrecheck(
  quest: Quest,
  options: {
    datasetsFile?: string;
    hardwareOverrides?: ProbeHardwareOverrides;
    gpuProfile?: GpuProfile;
  } = {},
): ReceiverPrecheckResult {
  const hardware = probeLocalEnvironment(options.hardwareOverrides);
  const datasetResolution = resolveLocalDatasets(quest.spec.inputs, options.datasetsFile);
  const allLocalDatasetIds = listAvailableDatasetIds(options.datasetsFile);

  const effectiveGpu: GpuProfile = options.gpuProfile
    ? {
        ...options.gpuProfile,
        cachedDatasets: Array.from(
          new Set([
            ...options.gpuProfile.cachedDatasets,
            ...allLocalDatasetIds,
            ...datasetResolution.hits.map((h) => h.id),
          ]),
        ),
      }
    : {
        id: "local-probe",
        userId: "local",
        gpuModel: hardware.gpuModel,
        gpuCount: hardware.gpuCount,
        vramGb: hardware.vramGb,
        freeDiskGb: hardware.freeDiskGb,
        status: "idle_now",
        cachedDatasets: Array.from(
          new Set([...allLocalDatasetIds, ...datasetResolution.hits.map((h) => h.id)]),
        ),
        visible: true,
        updatedAt: new Date().toISOString(),
        updatedVia: "agent",
      };

  const match = matchQuestToGpu(quest, effectiveGpu);
  const items: PrecheckItem[] = [];
  const req = quest.spec.gpu;

  // 1. GPU count & model
  if (!options.gpuProfile && !hardware.gpuDetected) {
    items.push({
      name: "GPU 数量与型号",
      status: "warn",
      detail: `当前节点未检测到 nvidia-smi（委托要求 ${req.count}×${req.type}），请通过 --gpu/--count 或目标计算节点复核`,
    });
  } else {
    items.push({
      name: "GPU 数量与型号",
      status: match.gpuCountOk ? "pass" : "fail",
      detail: match.gpuCountOk
        ? `满足要求：本机 ${effectiveGpu.gpuCount}×${effectiveGpu.gpuModel}（委托需要 ${req.count}×${req.type}）`
        : `卡数不足：委托需要 ${req.count}×${req.type}，当前仅 ${effectiveGpu.gpuCount}×${effectiveGpu.gpuModel}`,
    });
  }

  // 2. VRAM
  if (!options.gpuProfile && !hardware.gpuDetected) {
    items.push({
      name: "单卡显存",
      status: "warn",
      detail: `未探测到显卡显存（委托要求 >= ${req.vramGb} GB）`,
    });
  } else {
    items.push({
      name: "单卡显存",
      status: match.vramOk ? "pass" : "fail",
      detail: match.vramOk
        ? `满足要求：单卡 ${effectiveGpu.vramGb} GB >= ${req.vramGb} GB`
        : `单卡显存不足：当前 ${effectiveGpu.vramGb} GB < 委托要求 ${req.vramGb} GB`,
    });
  }

  // 3. Free disk
  if (!options.gpuProfile && hardware.diskSource === "unavailable") {
    items.push({
      name: "可用磁盘空间",
      status: "warn",
      detail: `无法探测磁盘空间（委托要求 >= ${req.diskGb} GB）`,
    });
  } else {
    items.push({
      name: "可用磁盘空间",
      status: match.diskOk ? "pass" : "fail",
      detail: match.diskOk
        ? `满足要求：当前可用 ${effectiveGpu.freeDiskGb} GB >= ${req.diskGb} GB`
        : `可用磁盘不足：当前 ${effectiveGpu.freeDiskGb} GB < 委托要求 ${req.diskGb} GB`,
    });
  }

  // 4. Public datasets cache checks
  for (const hit of datasetResolution.hits) {
    const envVars = hit.declaredEnvVar
      ? `${hit.canonicalEnvVar}, ${hit.declaredEnvVar}`
      : hit.canonicalEnvVar;
    items.push({
      name: `公共数据集：${hit.id}`,
      status: "pass",
      detail: `命中本地缓存（${hit.sizeLabel}，免下载；运行时自动注入 ${envVars}）`,
      cachedLocalPath: hit.localPath,
    });
  }

  for (const miss of datasetResolution.missing) {
    if (miss.reason === "path_not_found") {
      items.push({
        name: `公共数据集：${miss.id}`,
        status: "warn",
        detail: `datasets.yaml 中配置的路径不存在或未挂载（${miss.configuredPath}），需确认挂载或自行准备（${miss.sizeLabel}）`,
      });
    } else {
      items.push({
        name: `公共数据集：${miss.id}`,
        status: "warn",
        detail: `本地 datasets.yaml 未映射该数据集（${miss.sizeLabel}），需确认是否可复用共享盘或按需准备`,
      });
    }
  }

  // 5. Private data dependencies
  const privateDeps = quest.spec.inputs.filter((d) => d.kind === "private_data");
  if (privateDeps.length > 0) {
    const anyRedacted = privateDeps.some((d) => d.redacted || !d.uri);
    items.push({
      name: "私有数据依赖",
      status: anyRedacted ? "warn" : "pass",
      detail: anyRedacted
        ? `包含 ${privateDeps.length} 项私有数据（${privateDeps.map((d) => `${d.id} ${d.sizeLabel}`).join("、")}），正式接取后展示地址并由委托人线下授权`
        : `已解锁 ${privateDeps.length} 项私有数据说明（${privateDeps.map((d) => d.id).join("、")}），请确认线下权限已到位`,
    });
  }

  // 6. Code, env & follow-up reuse note
  const reuseHint = quest.reusesEnvFrom
    ? ` · 可复用委托 ${quest.reusesEnvFrom} 的环境与数据`
    : "";
  items.push({
    name: "代码与环境规格",
    status: "pass",
    detail: `Commit ${quest.spec.commit.slice(0, 12)} · ${quest.spec.env}${reuseHint}`,
  });

  // 7. Smoke reference check
  items.push({
    name: "冒烟参考区间",
    status: quest.spec.smokeRef.summary ? "pass" : "warn",
    detail: quest.spec.smokeRef.summary || "委托未提供冒烟参考区间",
  });

  const passed = items.every((item) => item.status !== "fail");
  const cachedDatasetHits = datasetResolution.hits.map((h) => h.id);
  const missingDatasets = datasetResolution.missing.map((m) => m.id);

  const summaryParts: string[] = [];
  summaryParts.push(passed ? "前置检查通过" : "硬件条件未满足，不建议接取");
  if (datasetResolution.publicTotal > 0) {
    summaryParts.push(datasetResolution.summary);
  }
  if (quest.reusesEnvFrom) {
    summaryParts.push(`可复用 ${quest.reusesEnvFrom} 环境`);
  }

  return {
    passed,
    items,
    cachedDatasetHits,
    missingDatasets,
    summary: summaryParts.join("；"),
    match,
    datasetResolution,
    hardware,
  };
}

export function classifyExecutionFailure(params: {
  phase: QuestPhase;
  stage: "prepare" | "smoke" | "run" | "verify";
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
}): { category: ReturnCategory; reason: string } {
  const { phase, stage, exitCode, signal, timedOut, output } = params;
  const text = output || "";

  if (timedOut) {
    if (stage === "smoke") {
      return {
        category: "smoke_mismatch",
        reason: "冒烟命令（smoke）执行超时，超出参考时长，已立即中止并退回委托人",
      };
    }
    return {
      category: "estimate_exceeded",
      reason: `阶段 ${stage} 执行超出时长上限，已中止并退回委托人`,
    };
  }

  if (
    /CUDA out of memory|OutOfMemoryError|CUBLAS_STATUS_ALLOC_FAILED|HIP out of memory|MemoryError|Cannot allocate memory/i.test(
      text,
    ) ||
    exitCode === 137 ||
    signal === "SIGKILL"
  ) {
    return {
      category: "oom",
      reason: `在 ${stage} 阶段触发显存/内存溢出（OOM，exit=${exitCode ?? signal}），已按零调试原则立即退回委托人`,
    };
  }

  if (
    /AccessDenied|403 Forbidden|Permission denied.*(?:data|dataset|s3|oss|mnt)|No such file or directory.*(?:data|dataset|imagenet|nuscenes|split|ckpt)|FileNotFoundError.*(?:data|dataset|split|train|val)/i.test(
      text,
    )
  ) {
    return {
      category: "data_access",
      reason: `在 ${stage} 阶段出现数据路径或权限错误（exit=${exitCode}），已退回委托人核对依赖`,
    };
  }

  if (
    /ModuleNotFoundError|ImportError|No module named|command not found|CUDA driver version is insufficient|libcudart|nvidia-smi has failed|ResolutionImpossible|Could not find a version/i.test(
      text,
    ) ||
    stage === "prepare"
  ) {
    return {
      category: "env_error",
      reason: `在 ${stage} 阶段出现环境/依赖报错（exit=${exitCode}），已按零调试原则退回委托人`,
    };
  }

  if (
    stage === "smoke" &&
    /smoke.?mismatch|out of range|nan\b|loss.*(?:diverg|inf|nan)|metric.*mismatch/i.test(text)
  ) {
    return {
      category: "smoke_mismatch",
      reason: `冒烟验证输出偏离参考区间或出现 NaN（exit=${exitCode}），未进入正式训练，已退回委托人`,
    };
  }

  return {
    category: "code_error",
    reason: `在 ${stage}（${phase}）阶段命令异常退出（exit=${exitCode ?? "null"}${signal ? `, signal=${signal}` : ""}），未做代码排错，已立即退回委托人`,
  };
}

export function checkSmokeMetricsAgainstReference(
  output: string,
  metricsRef?: Record<string, [number, number] | string>,
): { ok: true } | { ok: false; reason: string } {
  if (!metricsRef) return { ok: true };

  for (const [key, expected] of Object.entries(metricsRef)) {
    if (!Array.isArray(expected) || expected.length !== 2) continue;
    const [minVal, maxVal] = expected;
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Match patterns like: loss_at_50=4.5, loss_at_50: 4.5, "loss_at_50": 4.5
    const regex = new RegExp(`["']?${escapedKey}["']?\\s*[:=]\\s*([-+]?\\d+(?:\\.\\d+)?(?:[eE][-+]?\\d+)?)`, "g");
    let lastMatch: number | undefined;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(output)) !== null) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) {
        lastMatch = val;
      }
    }
    if (lastMatch !== undefined && (lastMatch < minVal || lastMatch > maxVal)) {
      return {
        ok: false,
        reason: `冒烟指标 ${key}=${lastMatch} 超出委托参考区间 [${minVal}, ${maxVal}]，已中止进入正式运行并退回委托人`,
      };
    }
  }

  return { ok: true };
}

export async function runQuestExecution(
  client: RelayClient,
  quest: Quest,
  options: RunQuestExecutionOptions = {},
): Promise<RunQuestExecutionResult> {
  const workdir = path.resolve(options.workdir ?? process.cwd());
  const webUrl = client.questUrl(quest.id);
  const log = options.onLog ?? (() => {});

  if (
    quest.spec.commandsRedacted ||
    quest.spec.commands.smoke === "[接取后可见]" ||
    quest.spec.commands.run === "[接取后可见]"
  ) {
    throw new Error(
      `委托 ${quest.id} 的执行命令当前已脱敏（尚未接取）。请先在网页端点击「接取委托」后再运行：${webUrl}`,
    );
  }

  if (quest.state !== "claimed") {
    throw new Error(
      `委托 ${quest.id} 当前状态为 ${quest.state}，只有已接取（claimed）的委托可以执行。网页端：${webUrl}`,
    );
  }

  if (quest.flags.includes("returned")) {
    throw new Error(
      `委托 ${quest.id} 当前处于退回修复中（returned），请等待委托人推送修复并点击「已修复」后再重跑：${webUrl}`,
    );
  }

  const datasetResolution = resolveLocalDatasets(quest.spec.inputs, options.datasetsFile);
  const hardware = probeLocalEnvironment({ ...options.hardwareOverrides, workdir });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...datasetResolution.envMap,
    RELAY_QUEST_ID: quest.id,
    RELAY_COMMIT: quest.spec.commit,
  };

  const phases: Array<{
    phase: QuestPhase;
    name: "prepare" | "smoke" | "run" | "verify";
    command: string;
    percent: number;
    timeoutMs: number;
  }> = [];

  if (quest.spec.commands.prepare?.trim()) {
    phases.push({
      phase: "preparing",
      name: "prepare",
      command: quest.spec.commands.prepare.trim(),
      percent: 5,
      timeoutMs: options.prepareTimeoutMs ?? 20 * 60_000,
    });
  }

  const smokeDefaultMs =
    quest.spec.smokeRef.maxMinutes && quest.spec.smokeRef.maxMinutes > 0
      ? Math.max(quest.spec.smokeRef.maxMinutes, 1) * 60_000
      : 15 * 60_000;
  phases.push({
    phase: "smoking",
    name: "smoke",
    command: quest.spec.commands.smoke.trim(),
    percent: 15,
    timeoutMs: options.smokeTimeoutMs ?? smokeDefaultMs,
  });

  const runDefaultMs =
    quest.spec.gpu.maxHours > 0
      ? Math.round(quest.spec.gpu.maxHours * 3600 * 1000)
      : 24 * 3600 * 1000;
  phases.push({
    phase: "running",
    name: "run",
    command: quest.spec.commands.run.trim(),
    percent: 30,
    timeoutMs: options.runTimeoutMs ?? runDefaultMs,
  });

  if (quest.spec.commands.verify?.trim()) {
    phases.push({
      phase: "collecting",
      name: "verify",
      command: quest.spec.commands.verify.trim(),
      percent: 90,
      timeoutMs: options.verifyTimeoutMs ?? 15 * 60_000,
    });
  }

  const injectedEnvKeys = Object.keys(datasetResolution.envMap);

  if (options.dryRun) {
    return {
      status: "dry_run",
      questId: quest.id,
      workdir,
      phases: phases.map(({ phase, name, command }) => ({ phase, name, command })),
      injectedEnvKeys,
      datasetResolution,
      webUrl,
      next: `已预览执行计划（${phases.length} 个阶段，注入 ${injectedEnvKeys.length} 个本地数据集环境变量）。去掉 --dry-run 后将按先冒烟后运行的护栏执行。`,
    };
  }

  const startedAt = Date.now();
  const cachedIds = datasetResolution.hits.map((h) => h.id);
  const envSnapshot = formatEnvironmentSnapshot(hardware, cachedIds);

  const safeUpdateProgress = async (
    phase: QuestPhase,
    percent: number,
    step: string,
    note?: string,
  ) => {
    try {
      await client.updateProgress(quest.id, {
        phase,
        percent,
        step,
        ...(note ? { note } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`[warn] 进度上报失败（不中断执行）：${msg}`);
    }
  };

  let verifyRanAndPassed = false;
  let lastVerifyTail = "";

  for (const stage of phases) {
    log(`[${quest.id}] >>> 进入阶段 ${stage.name} (${stage.phase}): ${stage.command}`);
    await safeUpdateProgress(
      stage.phase,
      stage.percent,
      `开始执行 ${stage.name} 命令`,
      datasetResolution.hits.length > 0 ? datasetResolution.summary : undefined,
    );

    let lastOutputLine = "";
    const heartbeatMs = options.progressIntervalMs ?? 60_000;
    const heartbeatTimer =
      stage.name === "run" && heartbeatMs > 0
        ? setInterval(() => {
            const elapsedMin = Math.max(1, Math.round((Date.now() - startedAt) / 60_000));
            const stepText = lastOutputLine
              ? `运行中（已耗时约 ${elapsedMin} 分钟）：${redactSecretsInText(lastOutputLine).slice(0, 120)}`
              : `运行中（已耗时约 ${elapsedMin} 分钟）`;
            void safeUpdateProgress("running", 55, stepText);
          }, heartbeatMs)
        : undefined;

    let cmdRes: CommandRunResult;
    try {
      cmdRes = await runShellCommand({
        command: stage.command,
        cwd: workdir,
        env,
        timeoutMs: stage.timeoutMs,
        onLine: (line) => {
          lastOutputLine = line;
        },
      });
    } finally {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    }

    // Check exit status first
    if (!cmdRes.ok) {
      const { category, reason } = classifyExecutionFailure({
        phase: stage.phase,
        stage: stage.name,
        exitCode: cmdRes.exitCode,
        signal: cmdRes.signal,
        timedOut: cmdRes.timedOut,
        output: cmdRes.output,
      });

      const logExcerpt = [
        `[Stage] ${stage.name} (${stage.phase})`,
        `[Exit] code=${cmdRes.exitCode ?? "null"} signal=${cmdRes.signal ?? "none"} timedOut=${cmdRes.timedOut} elapsed=${cmdRes.elapsedSeconds}s`,
        cmdRes.tail ? `[Log Tail]\n${cmdRes.tail}` : "[Log Tail]\n(empty)",
        envSnapshot,
      ].join("\n\n");

      log(`[${quest.id}] !!! 阶段 ${stage.name} 失败（${category}），严格止损退回委托人`);
      await client.returnQuest(quest.id, {
        category,
        phase: stage.phase,
        reason,
        logExcerpt,
      });

      return {
        status: "returned",
        questId: quest.id,
        failedStage: stage.name,
        failedPhase: stage.phase,
        category,
        reason,
        logExcerpt,
        elapsedSeconds: Math.round(((Date.now() - startedAt) / 1000) * 100) / 100,
        webUrl,
        next: `已自动将委托退回给委托人（${category}），未继续执行后续阶段。查看详情：${webUrl}`,
      };
    }

    // After smoke passes exit=0, validate smokeRef.metrics bounds if printed in stdout/stderr
    if (stage.name === "smoke") {
      const metricCheck = checkSmokeMetricsAgainstReference(
        cmdRes.output,
        quest.spec.smokeRef.metrics,
      );
      if (!metricCheck.ok) {
        const logExcerpt = [
          `[Stage] smoke (smoking)`,
          `[Smoke Reference Check Failed] ${metricCheck.reason}`,
          cmdRes.tail ? `[Log Tail]\n${cmdRes.tail}` : "[Log Tail]\n(empty)",
          envSnapshot,
        ].join("\n\n");

        log(`[${quest.id}] !!! 冒烟指标偏离参考区间，严格止损退回委托人`);
        await client.returnQuest(quest.id, {
          category: "smoke_mismatch",
          phase: "smoking",
          reason: metricCheck.reason,
          logExcerpt,
        });

        return {
          status: "returned",
          questId: quest.id,
          failedStage: "smoke",
          failedPhase: "smoking",
          category: "smoke_mismatch",
          reason: metricCheck.reason,
          logExcerpt,
          elapsedSeconds: Math.round(((Date.now() - startedAt) / 1000) * 100) / 100,
          webUrl,
          next: `冒烟指标不符，已自动退回委托人并阻止进入正式训练。查看详情：${webUrl}`,
        };
      }
      log(`[${quest.id}] ✓ 冒烟通过（耗时 ${cmdRes.elapsedSeconds}s）`);
    }

    if (stage.name === "verify") {
      verifyRanAndPassed = true;
      lastVerifyTail = cmdRes.tail;
    }
  }

  // All phases succeeded! Upload progress=collecting(100) and draftSubmission.
  const elapsedSeconds = Math.round(((Date.now() - startedAt) / 1000) * 100) / 100;
  const gpuCount = hardware.gpuDetected && hardware.gpuCount > 0
    ? Math.min(hardware.gpuCount, quest.spec.gpu.count)
    : quest.spec.gpu.count;
  const actualGpuHours = Math.round((elapsedSeconds / 3600) * gpuCount * 100) / 100;
  const gpuUsed =
    options.gpuLabel?.trim() ||
    (hardware.gpuDetected
      ? `${gpuCount}×${hardware.gpuModel} (${hardware.vramGb}GB)`
      : `${quest.spec.gpu.count}×${quest.spec.gpu.type}`);

  await safeUpdateProgress(
    "collecting",
    100,
    "实验运行与核验全部通过，正在生成交付草稿",
  );

  const acceptanceChecks: AcceptanceCheckResult[] = quest.spec.acceptance.map((item, index) => ({
    index,
    text: item.text,
    passed: true,
    evidence: verifyRanAndPassed
      ? `verify 命令通过（exit 0）${item.check ? ` · 参考条件：${item.check}` : ""}`
      : `run 命令成功退出（exit 0，耗时 ${elapsedSeconds}s）${item.check ? ` · 请人工确认：${item.check}` : ""}`,
  }));

  const artifactUrl = options.deliverUrl?.trim() || quest.spec.deliver.target;
  const deliverKind = options.deliverKind ?? quest.spec.deliver.kind;
  const summaryParts = [
    `实验已按 smoke → run${verifyRanAndPassed ? " → verify" : ""} 顺序全部通过（墙钟耗时 ${elapsedSeconds}s，约 ${actualGpuHours} 卡时）。`,
  ];
  if (datasetResolution.hits.length > 0) {
    summaryParts.push(`本地复用公共数据集：${datasetResolution.hits.map((h) => h.id).join(", ")}。`);
  }
  if (!options.deliverUrl?.trim()) {
    summaryParts.push("交付链接暂填默认目标地址，请本人在网页提交前确认或替换为具体 PR / 结果链接。");
  }
  if (lastVerifyTail) {
    summaryParts.push(`verify 尾段：${lastVerifyTail.split("\n").slice(-3).join(" | ").slice(0, 240)}`);
  }

  const submission: SubmissionDraftPayload = {
    deliverKind,
    artifactUrl,
    summary: summaryParts.join(" "),
    actualCommit: quest.spec.commit,
    gpuUsed,
    actualGpuHours,
    acceptanceChecks,
  };

  await client.draftSubmission(quest.id, { submission });

  return {
    status: "draft_submitted",
    questId: quest.id,
    elapsedSeconds,
    actualGpuHours,
    submission,
    datasetResolution,
    webUrl,
    next: `已上传交付草稿与验收自查回执。请本人打开网页复核交付链接后点击「提交结果」：${webUrl}`,
  };
}
