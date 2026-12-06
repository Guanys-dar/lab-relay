import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type {
  AcceptanceItem,
  DeliverKind,
  Dependency,
  DependencyKind,
  PublisherPledges,
  QuestMode,
  QuestSpec,
  RelayManifest,
  SmokeReference,
} from "./types";

export interface ParseRelayYamlSuccess {
  ok: true;
  manifest: RelayManifest;
  warnings: string[];
}

export interface ParseRelayYamlFailure {
  ok: false;
  errors: string[];
}

export type ParseRelayYamlResult = ParseRelayYamlSuccess | ParseRelayYamlFailure;

export interface ScanFinding {
  kind: "secret" | "local_path";
  rule: string;
  field?: string;
  match: string;
  message: string;
}

export interface ReadinessCheck {
  id: string;
  label: string;
  passed: boolean;
  severity: "blocker" | "warning";
  detail: string;
}

export interface ReadinessReport {
  ready: boolean;
  checks: ReadinessCheck[];
  blockers: ReadinessCheck[];
  warnings: ReadinessCheck[];
  findings: ScanFinding[];
}

type UnknownRecord = Record<string, unknown>;

const VALID_MODES = new Set<QuestMode>(["open", "directed"]);
const VALID_DELIVER_KINDS = new Set<DeliverKind>(["pr", "link", "other"]);
const VALID_DEP_KINDS = new Set<DependencyKind>(["public_dataset", "private_data"]);
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pick(obj: UnknownRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined) {
      return obj[key];
    }
  }
  return undefined;
}

function readString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value).trim();
  return "";
}

function readOptionalString(value: unknown): string | undefined {
  const s = readString(value);
  return s.length > 0 ? s : undefined;
}

function readNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.map((item) => readString(item)).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function parseSmokeRef(raw: unknown, errors: string[]): SmokeReference {
  if (typeof raw === "string") {
    return { summary: raw.trim() };
  }
  if (!isRecord(raw)) {
    errors.push("smokeRef 必须是字符串或包含 summary 的对象");
    return { summary: "" };
  }
  const summary = readString(pick(raw, "summary", "expect", "description"));
  const maxMinutes = readNumber(pick(raw, "maxMinutes", "max_minutes"));
  const rawMetrics = pick(raw, "metrics", "ranges");
  let metrics: Record<string, [number, number] | string> | undefined;

  if (isRecord(rawMetrics)) {
    metrics = {};
    for (const [k, v] of Object.entries(rawMetrics)) {
      if (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof readNumber(v[0]) === "number" &&
        typeof readNumber(v[1]) === "number"
      ) {
        metrics[k] = [readNumber(v[0])!, readNumber(v[1])!];
      } else {
        const s = readString(v);
        if (s) metrics[k] = s;
      }
    }
    if (Object.keys(metrics).length === 0) {
      metrics = undefined;
    }
  }

  return {
    summary,
    ...(maxMinutes !== undefined ? { maxMinutes } : {}),
    ...(metrics ? { metrics } : {}),
  };
}

function parseInputs(raw: unknown, errors: string[]): Dependency[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.push("inputs 必须是依赖列表数组");
    return [];
  }
  const deps: Dependency[] = [];
  raw.forEach((entry, idx) => {
    if (!isRecord(entry)) {
      errors.push(`inputs[${idx}] 必须是对象`);
      return;
    }
    const rawKind = readString(pick(entry, "kind", "type")) as DependencyKind;
    const kind: DependencyKind = VALID_DEP_KINDS.has(rawKind)
      ? rawKind
      : "public_dataset";
    if (!VALID_DEP_KINDS.has(rawKind)) {
      errors.push(`inputs[${idx}].kind 必须是 public_dataset 或 private_data`);
    }
    const id = readString(pick(entry, "id", "datasetId", "dataset_id", "name"));
    const name = readOptionalString(entry.name);
    const version = readString(entry.version);
    const sizeGb = readNumber(pick(entry, "sizeGb", "size_gb"));
    const sizeLabel =
      readString(pick(entry, "sizeLabel", "size_label", "size")) ||
      (sizeGb !== undefined ? `${sizeGb} GB` : "");
    const uri = readOptionalString(entry.uri);
    const access = readOptionalString(entry.access);
    const envVar = readOptionalString(pick(entry, "envVar", "env_var"));

    if (!id) errors.push(`inputs[${idx}].id 不能为空`);
    if (!version) errors.push(`inputs[${idx}].version 不能为空`);
    if (!sizeLabel) errors.push(`inputs[${idx}].sizeLabel 不能为空`);

    deps.push({
      kind,
      id,
      ...(name && name !== id ? { name } : {}),
      version,
      ...(sizeGb !== undefined ? { sizeGb } : {}),
      sizeLabel,
      ...(uri ? { uri } : {}),
      ...(access ? { access } : {}),
      ...(envVar ? { envVar } : {}),
    });
  });
  return deps;
}

function parseAcceptance(raw: unknown, errors: string[]): AcceptanceItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.push("acceptance 必须是验收点数组");
    return [];
  }
  const items: AcceptanceItem[] = [];
  raw.forEach((entry, idx) => {
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) items.push({ text });
      return;
    }
    if (!isRecord(entry)) {
      errors.push(`acceptance[${idx}] 必须是字符串或 { text, check? } 对象`);
      return;
    }
    const text = readString(pick(entry, "text", "description"));
    const check = readOptionalString(entry.check);
    if (!text) {
      errors.push(`acceptance[${idx}].text 不能为空`);
      return;
    }
    items.push({
      text,
      ...(check ? { check } : {}),
    });
  });
  return items;
}

export function parseRelayYaml(yamlText: string): ParseRelayYamlResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!yamlText || !yamlText.trim()) {
    return { ok: false, errors: ["relay.yaml 内容不能为空"] };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`YAML 解析失败：${msg}`] };
  }

  if (!isRecord(parsed)) {
    return { ok: false, errors: ["relay.yaml 顶层必须是键值映射对象"] };
  }

  const schemaVersion = readNumber(pick(parsed, "schemaVersion", "schema_version"));
  const title = readString(parsed.title);
  const goal = readString(parsed.goal);
  const context = readString(parsed.context);
  const commit = readString(parsed.commit);
  const repoUrl = readString(pick(parsed, "repoUrl", "repo_url"));
  const env = readString(parsed.env);
  const deadline = readString(parsed.deadline);
  const thanks = readOptionalString(parsed.thanks);
  const rawMode = readString(parsed.mode) || "open";
  const mode = (VALID_MODES.has(rawMode as QuestMode) ? rawMode : "open") as QuestMode;
  if (!VALID_MODES.has(rawMode as QuestMode)) {
    errors.push("mode 必须是 open 或 directed");
  }
  const targetUserId = readOptionalString(pick(parsed, "targetUserId", "target_user_id"));
  const parentQuestId = readOptionalString(pick(parsed, "parentQuestId", "parent_quest_id"));
  const reusesEnvFrom = readOptionalString(pick(parsed, "reusesEnvFrom", "reuses_env_from"));
  const adjustable = readStringArray(parsed.adjustable);
  const fixed = readStringArray(parsed.fixed);

  if (!title) errors.push("缺少 title（委托标题）");
  if (!goal) errors.push("缺少 goal（实验目标）");

  const rawGpu = parsed.gpu;
  if (!isRecord(rawGpu)) {
    errors.push("缺少 gpu 配置段");
  }
  const gpuObj = isRecord(rawGpu) ? rawGpu : {};
  const gpuType = readString(pick(gpuObj, "type", "model"));
  const gpuCount = readNumber(gpuObj.count);
  const vramGb = readNumber(pick(gpuObj, "vramGb", "vram_gb"));
  const diskGb = readNumber(pick(gpuObj, "diskGb", "disk_gb"));
  const estHours = readNumber(pick(gpuObj, "estHours", "est_hours"));
  const maxHours = readNumber(pick(gpuObj, "maxHours", "max_hours"));
  const resumable = Boolean(gpuObj.resumable);
  const basis = readString(pick(gpuObj, "basis", "estimateBasis", "estimate_basis"));
  const humanEffort = readString(pick(gpuObj, "humanEffort", "human_effort"));

  if (!gpuType) errors.push("gpu.type 不能为空");
  if (gpuCount === undefined || gpuCount < 1 || !Number.isInteger(gpuCount)) {
    errors.push("gpu.count 必须是 >= 1 的整数");
  }
  if (vramGb === undefined || vramGb <= 0) errors.push("gpu.vramGb 必须是正数");
  if (diskGb === undefined || diskGb <= 0) errors.push("gpu.diskGb 必须是正数");
  if (estHours === undefined || estHours <= 0) errors.push("gpu.estHours 必须是正数");
  if (maxHours === undefined || maxHours <= 0) errors.push("gpu.maxHours 必须是正数");
  if (estHours !== undefined && maxHours !== undefined && maxHours < estHours) {
    errors.push("gpu.maxHours 不能小于 gpu.estHours");
  }

  const rawCmds = parsed.commands;
  if (!isRecord(rawCmds)) {
    errors.push("缺少 commands 配置段");
  }
  const cmdObj = isRecord(rawCmds) ? rawCmds : {};
  const prepare = readOptionalString(cmdObj.prepare);
  const smoke = readString(cmdObj.smoke);
  const run = readString(cmdObj.run);
  const verify = readOptionalString(cmdObj.verify);
  if (!smoke) errors.push("commands.smoke 不能为空");
  if (!run) errors.push("commands.run 不能为空");

  const smokeRef = parseSmokeRef(pick(parsed, "smokeRef", "smoke_ref"), errors);

  const rawDeliver = parsed.deliver;
  if (!isRecord(rawDeliver)) {
    errors.push("缺少 deliver 交付配置段");
  }
  const deliverObj = isRecord(rawDeliver) ? rawDeliver : {};
  const rawDeliverKind = readString(deliverObj.kind);
  const deliverKind = (
    VALID_DELIVER_KINDS.has(rawDeliverKind as DeliverKind) ? rawDeliverKind : "pr"
  ) as DeliverKind;
  if (!VALID_DELIVER_KINDS.has(rawDeliverKind as DeliverKind)) {
    errors.push("deliver.kind 必须是 pr、link 或 other");
  }
  const deliverTarget = readString(deliverObj.target);
  const deliverBranch = readOptionalString(deliverObj.branch);
  const deliverNote = readOptionalString(deliverObj.note);
  if (!deliverTarget) errors.push("deliver.target 不能为空");

  const inputs = parseInputs(pick(parsed, "inputs", "deps"), errors);
  const acceptance = parseAcceptance(parsed.acceptance, errors);

  if (mode === "directed" && !targetUserId) {
    warnings.push("mode 为 directed，但尚未填写 targetUserId");
  }
  if (estHours !== undefined && estHours > 8 && !resumable) {
    warnings.push("预计耗时超过 8 小时，发布前需确保支持断点续跑（gpu.resumable: true）");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const manifest: RelayManifest = {
    ...(schemaVersion !== undefined ? { schemaVersion } : { schemaVersion: 2 }),
    title,
    goal,
    context,
    commit,
    repoUrl,
    env,
    gpu: {
      type: gpuType,
      count: gpuCount!,
      vramGb: vramGb!,
      diskGb: diskGb!,
      estHours: estHours!,
      maxHours: maxHours!,
      resumable,
      basis,
      humanEffort,
    },
    inputs,
    commands: {
      ...(prepare ? { prepare } : {}),
      smoke,
      run,
      ...(verify ? { verify } : {}),
    },
    smokeRef,
    deliver: {
      kind: deliverKind,
      target: deliverTarget,
      ...(deliverBranch ? { branch: deliverBranch } : {}),
      ...(deliverNote ? { note: deliverNote } : {}),
    },
    acceptance,
    deadline,
    ...(thanks ? { thanks } : {}),
    mode,
    ...(targetUserId ? { targetUserId } : {}),
    ...(parentQuestId ? { parentQuestId } : {}),
    ...(reusesEnvFrom ? { reusesEnvFrom } : {}),
    ...(adjustable ? { adjustable } : {}),
    ...(fixed ? { fixed } : {}),
  };

  return { ok: true, manifest, warnings };
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as T;
  }
  if (isRecord(value)) {
    const out: UnknownRecord = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function serializeRelayYaml(manifest: RelayManifest): string {
  const clean: RelayManifest = stripUndefinedDeep({
    schemaVersion: manifest.schemaVersion ?? 2,
    title: manifest.title,
    goal: manifest.goal,
    context: manifest.context,
    commit: manifest.commit,
    repoUrl: manifest.repoUrl,
    env: manifest.env,
    gpu: { ...manifest.gpu },
    inputs: manifest.inputs.map(({ redacted: _r, ...dep }) => ({ ...dep })),
    commands: { ...manifest.commands },
    smokeRef: { ...manifest.smokeRef },
    deliver: { ...manifest.deliver },
    acceptance: manifest.acceptance.map((item) => ({ ...item })),
    deadline: manifest.deadline,
    thanks: manifest.thanks,
    mode: manifest.mode,
    targetUserId: manifest.targetUserId,
    parentQuestId: manifest.parentQuestId,
    reusesEnvFrom: manifest.reusesEnvFrom,
    adjustable: manifest.adjustable,
    fixed: manifest.fixed,
  });

  return stringifyYaml(clean, {
    lineWidth: 100,
    indent: 2,
  });
}

interface PatternRule {
  kind: "secret" | "local_path";
  rule: string;
  regex: RegExp;
  message: string;
}

const SCAN_RULES: PatternRule[] = [
  {
    kind: "secret",
    rule: "private_key_block",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    message: "检测到私钥 PEM 内容，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "github_token",
    regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    message: "检测到疑似 GitHub 访问令牌，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "huggingface_token",
    regex: /\bhf_[A-Za-z0-9]{20,}\b/g,
    message: "检测到疑似 HuggingFace 令牌，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "api_key_sk",
    regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
    message: "检测到疑似 API 密钥（sk-...），严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "aws_access_key",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    message: "检测到疑似 AWS Access Key ID，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "lab_relay_token",
    regex: /\blr_[A-Za-z0-9_-]{16,}\b/g,
    message: "检测到疑似 Lab Relay 个人访问令牌，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "bearer_token",
    regex: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/g,
    message: "检测到疑似 Bearer 鉴权令牌，严禁写入委托书",
  },
  {
    kind: "secret",
    rule: "url_credentials",
    regex: /\b(?:https?|s3|ftp|ssh):\/\/[^/\s:@]{2,}:[^/\s@]{4,}@[^\s]+/gi,
    message: "检测到包含明文账号密码的 URL，请改用脱敏说明并线下授权",
  },
  {
    kind: "secret",
    rule: "presigned_url",
    regex: /[?&](?:X-Amz-Signature|AWSAccessKeyId|X-Oss-Signature|sig)=[A-Za-z0-9%_+-]{12,}/gi,
    message: "检测到带签名的临时链接，请勿直接写入委托书",
  },
  {
    kind: "secret",
    rule: "secret_assignment",
    regex:
      /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|HF_TOKEN|WANDB_API_KEY|AWS_SECRET_ACCESS_KEY)\s*[:=]\s*["']?(?!\$)(?!\{)[A-Za-z0-9._/+-]{12,}["']?/g,
    message: "检测到疑似硬编码密钥赋值，请改用环境变量占位（如 $HF_TOKEN）",
  },
  {
    kind: "local_path",
    rule: "local_macos_path",
    regex: /(?<![A-Za-z0-9._:-])\/Users\/[A-Za-z0-9._-]+(?:\/[^\s"'`)]*)?/g,
    message: "检测到本机绝对路径（/Users/...），在冒险者机器上无法复现，请改为相对路径或环境变量",
  },
  {
    kind: "local_path",
    rule: "local_linux_path",
    regex: /(?<![A-Za-z0-9._:-])\/home\/[A-Za-z0-9._-]+(?:\/[^\s"'`)]*)?/g,
    message: "检测到本机绝对路径（/home/...），在冒险者机器上无法复现，请改为相对路径或环境变量",
  },
  {
    kind: "local_path",
    rule: "local_windows_path",
    regex: /\b[A-Za-z]:\\Users\\[A-Za-z0-9._-]+(?:\\[^\s"'`)]*)?/g,
    message: "检测到本机绝对路径（C:\\Users\\...），请改为相对路径或环境变量",
  },
];

function redactSecretPreview(raw: string): string {
  if (raw.length <= 10) return "***";
  return `${raw.slice(0, 4)}…${raw.slice(-3)}`;
}

function scanText(text: string, field: string | undefined, out: ScanFinding[]): void {
  for (const rule of SCAN_RULES) {
    rule.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(text)) !== null) {
      const raw = m[0];
      out.push({
        kind: rule.kind,
        rule: rule.rule,
        ...(field ? { field } : {}),
        match: rule.kind === "secret" ? redactSecretPreview(raw) : raw,
        message: rule.message,
      });
    }
  }
}

function walkAndScan(value: unknown, path: string, out: ScanFinding[]): void {
  if (typeof value === "string") {
    scanText(value, path || undefined, out);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => walkAndScan(item, `${path}[${idx}]`, out));
    return;
  }
  if (isRecord(value)) {
    for (const [key, val] of Object.entries(value)) {
      const nextPath = path ? `${path}.${key}` : key;
      walkAndScan(val, nextPath, out);
    }
  }
}

export function scanForSecretsAndPaths(
  input: string | RelayManifest | QuestSpec,
): ScanFinding[] {
  const findings: ScanFinding[] = [];
  if (typeof input === "string") {
    scanText(input, undefined, findings);
  } else {
    walkAndScan(input, "", findings);
  }
  return findings;
}

export function evaluateReadiness(
  spec: RelayManifest | QuestSpec,
  pledges?: Partial<PublisherPledges>,
): ReadinessReport {
  const checks: ReadinessCheck[] = [];
  const findings = scanForSecretsAndPaths(spec);
  const secretFindings = findings.filter((f) => f.kind === "secret");
  const pathFindings = findings.filter((f) => f.kind === "local_path");

  // Guardrail 1: Reproducible experiment specification
  const specGaps: string[] = [];
  if (spec.title.trim().length < 4 || spec.goal.trim().length < 8 || spec.context.trim().length < 4) {
    specGaps.push("标题(>=4字)/目标(>=8字)/背景");
  }
  const validCommit = COMMIT_SHA_RE.test(spec.commit.trim());
  const validRepo =
    /^https?:\/\/\S+$/i.test(spec.repoUrl.trim()) ||
    /^git@[\w.-]+:[\w./-]+$/i.test(spec.repoUrl.trim());
  if (!validCommit || !validRepo) {
    specGaps.push("仓库地址与 7–40 位 Commit SHA");
  }
  if (spec.env.trim().length < 4) {
    specGaps.push("运行环境说明");
  }
  const hasBadInputs = spec.inputs.some(
    (dep) =>
      !dep.id.trim() ||
      !dep.version.trim() ||
      !dep.sizeLabel.trim() ||
      (dep.kind === "private_data" && (!dep.uri?.trim() || !dep.access?.trim())),
  );
  if (hasBadInputs) {
    specGaps.push("依赖版本/体量（private_data 须填 uri 与 access）");
  }
  if (!spec.commands.smoke.trim() || !spec.commands.run.trim()) {
    specGaps.push("smoke 与 run 命令");
  }
  if (spec.smokeRef.summary.trim().length < 8) {
    specGaps.push("冒烟参考区间(>=8字)");
  }
  if (!VALID_DELIVER_KINDS.has(spec.deliver.kind) || !spec.deliver.target.trim()) {
    specGaps.push("结果交付方式与目标地址");
  }
  const acceptanceOk =
    spec.acceptance.length >= 1 &&
    spec.acceptance.every((a) => a.text.trim().length > 0) &&
    spec.acceptance.some((a) => Boolean(a.check?.trim()));
  if (!acceptanceOk) {
    specGaps.push("至少 1 条含 check 的可核验验收点");
  }
  if (!ISO_DATE_RE.test(spec.deadline.trim())) {
    specGaps.push("有效截止日期(YYYY-MM-DD)");
  }
  if (spec.mode === "directed" && !spec.targetUserId?.trim()) {
    specGaps.push("指名委托目标成员");
  }
  checks.push({
    id: "reproducible_spec",
    label: "可复现规格齐全（提交号、冒烟参考、依赖与可核验验收点）",
    passed: specGaps.length === 0,
    severity: "blocker",
    detail:
      specGaps.length === 0
        ? `已锁定 ${spec.commit.trim().slice(0, 10)}，含 ${spec.inputs.length} 项依赖与 ${spec.acceptance.length} 条验收点`
        : `待补全：${specGaps.join("、")}`,
  });

  // Guardrail 2: Grounded resource estimates & resumability for >8h runs
  const g = spec.gpu;
  const resourceGaps: string[] = [];
  const gpuNumbersOk =
    g.type.trim().length > 0 &&
    Number.isInteger(g.count) &&
    g.count >= 1 &&
    g.vramGb > 0 &&
    g.diskGb > 0 &&
    g.estHours > 0 &&
    g.maxHours >= g.estHours &&
    g.humanEffort.trim().length > 0;
  if (!gpuNumbersOk) {
    resourceGaps.push("GPU 型号/卡数/显存/磁盘/时长/人工投入");
  }
  if (g.basis.trim().length < 12) {
    resourceGaps.push("实测预估依据(>=12字)");
  }
  if (g.estHours > 8 && g.resumable !== true) {
    resourceGaps.push("超过 8 小时必须支持断点续跑(gpu.resumable: true)");
  }
  checks.push({
    id: "resources_and_resumable",
    label: "算力预估有依据且长任务支持续跑（>8 小时必填）",
    passed: resourceGaps.length === 0,
    severity: "blocker",
    detail:
      resourceGaps.length === 0
        ? `${g.count}×${g.type}，预计 ${g.estHours}h（上限 ${g.maxHours}h）${g.resumable ? "，可断点续跑" : ""}`
        : `未满足：${resourceGaps.join("；")}`,
  });

  // Guardrail 3: Zero secret leaks
  checks.push({
    id: "no_secret_leaks",
    label: "无敏感密钥或签名链接泄露",
    passed: secretFindings.length === 0,
    severity: "blocker",
    detail:
      secretFindings.length === 0
        ? "未检测到 Token、私钥或带凭证 URL"
        : `检测到 ${secretFindings.length} 处疑似密钥泄露：${secretFindings
            .map((f) => `${f.field ?? "文本"}(${f.rule})`)
            .join("、")}`,
  });

  // Guardrail 4: Zero hardcoded local paths
  checks.push({
    id: "no_hardcoded_local_paths",
    label: "无本机绝对路径硬编码",
    passed: pathFindings.length === 0,
    severity: "blocker",
    detail:
      pathFindings.length === 0
        ? "未检测到 /Users/、/home/ 或本地绝对路径"
        : `检测到 ${pathFindings.length} 处本机路径：${pathFindings
            .map((f) => `${f.field ?? "文本"}(${f.match})`)
            .join("、")}`,
  });

  // Optional non-blocking warnings
  if (spec.smokeRef.maxMinutes !== undefined && spec.smokeRef.maxMinutes > 15) {
    checks.push({
      id: "smoke_duration_warn",
      label: "冒烟耗时建议",
      passed: false,
      severity: "warning",
      detail: `冒烟预计 ${spec.smokeRef.maxMinutes} 分钟，建议控制在 10–15 分钟内以便快速排雷`,
    });
  }
  if (spec.deliver.kind === "pr" && !spec.deliver.branch?.trim()) {
    checks.push({
      id: "pr_branch_warn",
      label: "PR 目标分支建议",
      passed: false,
      severity: "warning",
      detail: "交付方式为 pr 时，建议同时写明推荐分支名（deliver.branch）",
    });
  }

  // 2 Manual Publisher Pledges
  const pledgeCodeOk = pledges?.codeDebuggedAndSmokePassed === true;
  checks.push({
    id: "pledge_debugged_smoke",
    label: "委托人承诺：代码已调通且小样本冒烟通过",
    passed: pledgeCodeOk,
    severity: "blocker",
    detail: pledgeCodeOk
      ? "委托人已确认本地调通并完成冒烟实测"
      : "发布前必须由本人勾选确认「代码已调通且完成小样本冒烟实测」",
  });

  const pledgeDepsOk = pledges?.dependenciesAccessible === true;
  checks.push({
    id: "pledge_dependencies",
    label: "委托人承诺：依赖可用且接取后及时授权",
    passed: pledgeDepsOk,
    severity: "blocker",
    detail: pledgeDepsOk
      ? "委托人已确认依赖可达并会在接取后开放所需权限"
      : "发布前必须由本人勾选确认「所有依赖有效，接取后按约定开放权限」",
  });

  const blockers = checks.filter((c) => c.severity === "blocker" && !c.passed);
  const warnings = checks.filter((c) => c.severity === "warning" && !c.passed);

  return {
    ready: blockers.length === 0,
    checks,
    blockers,
    warnings,
    findings,
  };
}
