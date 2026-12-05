import crypto from "node:crypto";
import type http from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  API_PATHS,
  canViewQuest,
  deriveFollowUpManifest,
  evaluateReadiness,
  hasPrivateQuestAccess,
  matchQuestToGpu,
  normalizeDatasetId,
  parseRelayYaml,
  redactQuestForViewer,
  transitionQuest,
  type ApiErrorCode,
  type ApiErrorResponse,
  type ClaimPlan,
  type DeliverKind,
  type GpuAvailabilityStatus,
  type GpuProfile,
  type PrecheckItem,
  type PrecheckReport,
  type PublisherPledges,
  type Quest,
  type QuestEvent,
  type QuestPhase,
  type QuestState,
  type QuestTransitionAction,
  type RelayManifest,
  type ReturnCategory,
  type SubmissionDraftPayload,
  type TransitionErrorCode,
  type UserRole,
  type WebhookEventType,
  type WebhookProvider,
} from "../shared";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createPersonalToken,
  createSession,
  deleteSessionByCookie,
  hashPassword,
  isSecureRequest,
  resolveAuth,
  verifyPassword,
  type AuthContext,
} from "./auth";
import {
  findUserPrimaryGpu,
  getGpuById,
  getInviteByCode,
  getQuestById,
  getUserById,
  getUserCount,
  getUserRowByUsername,
  getWebhookRecordById,
  insertQuest,
  insertQuestEvent,
  listAllQuests,
  listGpusForViewer,
  listInvites,
  listQuestEvents,
  listTokensForUser,
  listUsers,
  listWebhooksForUser,
  mapTokenRow,
  nextQuestId,
  updateQuestWithVersionCheck,
  withTransaction,
} from "./db";
import type { SseHub } from "./sse";
import {
  dispatchGpuIdleWebhooks,
  dispatchQuestWebhooks,
  sendTestWebhook,
} from "./webhooks";

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const USERNAME_RE = /^[a-zA-Z0-9._-]{2,32}$/;
const VALID_GPU_STATUSES = new Set<GpuAvailabilityStatus>([
  "idle_now",
  "idle_nights",
  "queued",
  "busy",
]);
const VALID_QUEST_STATES = new Set<QuestState>([
  "draft",
  "open",
  "claimed",
  "reviewing",
  "done",
  "cancelled",
]);
const VALID_CLAIM_PLANS = new Set<ClaimPlan>([
  "immediate",
  "queued",
  "tonight",
  "weekend",
]);
const VALID_PHASES = new Set<QuestPhase>([
  "preparing",
  "queued",
  "smoking",
  "running",
  "collecting",
]);
const VALID_RETURN_CATEGORIES = new Set<ReturnCategory>([
  "code_error",
  "env_error",
  "smoke_mismatch",
  "oom",
  "data_access",
  "estimate_exceeded",
  "other",
]);
const VALID_DELIVER_KINDS = new Set<DeliverKind>(["pr", "link", "other"]);
const VALID_WEBHOOK_PROVIDERS = new Set<WebhookProvider>(["feishu", "generic"]);
const VALID_WEBHOOK_EVENTS = new Set<WebhookEventType>([
  "quest_published",
  "quest_returned",
  "quest_submitted",
  "gpu_idle",
]);

export interface RouteContext {
  db: DatabaseSync;
  sse: SseHub;
  publicUrl?: string;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
    public readonly next?: string,
  ) {
    super(message);
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(extraHeaders ?? {}),
  });
  res.end(body);
}

function sendError(
  res: http.ServerResponse,
  status: number,
  code: ApiErrorCode,
  message: string,
  opts?: { details?: unknown; next?: string },
): void {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(opts?.details !== undefined ? { details: opts.details } : {}),
      ...(opts?.next ? { next: opts.next } : {}),
    },
  };
  sendJson(res, status, body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413 as number, "VALIDATION_ERROR", "请求体过大（上限 2MB）");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "请求体不是合法的 JSON 格式");
  }
  if (!isRecord(parsed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "请求体必须是 JSON 对象");
  }
  return parsed;
}

function getBaseUrl(req: http.IncomingMessage, ctx: RouteContext): string {
  if (ctx.publicUrl) return ctx.publicUrl.replace(/\/+$/, "");
  const protoHeader = req.headers["x-forwarded-proto"];
  const proto =
    typeof protoHeader === "string" && protoHeader.trim()
      ? protoHeader.split(",")[0].trim()
      : "http";
  const hostHeader = req.headers["x-forwarded-host"] ?? req.headers.host;
  const host =
    typeof hostHeader === "string" && hostHeader.trim()
      ? hostHeader.split(",")[0].trim()
      : "127.0.0.1:8787";
  return `${proto}://${host}`;
}

function questWebHint(baseUrl: string, questId: string, actionLabel: string): string {
  return `请本人在网页端打开 /q/${questId}（${baseUrl}/#/q/${questId}）点击确认「${actionLabel}」`;
}

function requireAuth(req: http.IncomingMessage, db: DatabaseSync): AuthContext {
  const auth = resolveAuth(req, db);
  if (!auth) {
    throw new HttpError(401, "UNAUTHORIZED", "请先登录或提供有效的个人 Agent Token");
  }
  return auth;
}

function requireAdmin(auth: AuthContext): void {
  if (auth.user.role !== "admin") {
    throw new HttpError(403, "FORBIDDEN", "仅管理员可执行此操作");
  }
}

function readTrimmedString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

function readOptionalTrimmedString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const s = val.trim();
  return s.length > 0 ? s : undefined;
}

function readFiniteNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  return undefined;
}

function readExpectedVersion(body: JsonRecord): number | undefined {
  const raw = body.expectedVersion ?? body.version;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new HttpError(400, "VALIDATION_ERROR", "version / expectedVersion 必须是正整数");
  }
  return raw;
}

function normalizeDatasetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = normalizeDatasetId(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function validateUsernameAndPassword(
  usernameRaw: unknown,
  displayNameRaw: unknown,
  passwordRaw: unknown,
  titleRaw: unknown,
): { username: string; displayName: string; password: string; title?: string } {
  const username = readTrimmedString(usernameRaw);
  const displayName = readTrimmedString(displayNameRaw);
  const password = typeof passwordRaw === "string" ? passwordRaw : "";
  const title = readOptionalTrimmedString(titleRaw);

  if (!USERNAME_RE.test(username)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "用户名须为 2–32 位字母、数字或 . _ - 字符",
    );
  }
  if (displayName.length < 1 || displayName.length > 40) {
    throw new HttpError(400, "VALIDATION_ERROR", "显示名称须为 1–40 个字符");
  }
  if (password.length < 6 || password.length > 128) {
    throw new HttpError(400, "VALIDATION_ERROR", "密码长度须在 6–128 位之间");
  }
  if (title && title.length > 80) {
    throw new HttpError(400, "VALIDATION_ERROR", "身份简介不能超过 80 字");
  }

  return { username, displayName, password, title };
}

function normalizeDraftManifest(raw: unknown): RelayManifest {
  if (!isRecord(raw)) {
    throw new HttpError(400, "VALIDATION_ERROR", "manifest 必须是对象");
  }
  const title = readTrimmedString(raw.title);
  if (!title) {
    throw new HttpError(400, "VALIDATION_ERROR", "委托标题（title）不能为空");
  }

  const gpuRaw = isRecord(raw.gpu) ? raw.gpu : {};
  const count = readFiniteNumber(gpuRaw.count) ?? 1;
  const vramGb = readFiniteNumber(gpuRaw.vramGb) ?? 24;
  const diskGb = readFiniteNumber(gpuRaw.diskGb) ?? 50;
  const estHours = readFiniteNumber(gpuRaw.estHours) ?? 1;
  const maxHours = readFiniteNumber(gpuRaw.maxHours) ?? estHours;

  if (!Number.isInteger(count) || count < 1) {
    throw new HttpError(400, "VALIDATION_ERROR", "gpu.count 必须是 >= 1 的整数");
  }
  if (vramGb <= 0 || diskGb <= 0 || estHours <= 0 || maxHours <= 0) {
    throw new HttpError(400, "VALIDATION_ERROR", "gpu.vramGb / diskGb / estHours / maxHours 必须为正数");
  }

  const cmdRaw = isRecord(raw.commands) ? raw.commands : {};
  const smokeRefRaw = isRecord(raw.smokeRef) ? raw.smokeRef : {};
  const deliverRaw = isRecord(raw.deliver) ? raw.deliver : {};

  const deliverKindRaw = readTrimmedString(deliverRaw.kind) || "pr";
  if (!VALID_DELIVER_KINDS.has(deliverKindRaw as DeliverKind)) {
    throw new HttpError(400, "VALIDATION_ERROR", "deliver.kind 必须是 pr、link 或 other");
  }

  const modeRaw = readTrimmedString(raw.mode) || "open";
  if (modeRaw !== "open" && modeRaw !== "directed") {
    throw new HttpError(400, "VALIDATION_ERROR", "mode 必须是 open 或 directed");
  }

  const inputs = Array.isArray(raw.inputs)
    ? raw.inputs
        .filter(isRecord)
        .map((dep) => {
          const kind = dep.kind === "private_data" ? "private_data" : "public_dataset";
          const sizeGb = readFiniteNumber(dep.sizeGb);
          const id = readTrimmedString(dep.id);
          const name = readOptionalTrimmedString(dep.name);
          const version = readTrimmedString(dep.version);
          const sizeLabel =
            readTrimmedString(dep.sizeLabel) || (sizeGb !== undefined ? `${sizeGb} GB` : "");
          const uri = readOptionalTrimmedString(dep.uri);
          const access = readOptionalTrimmedString(dep.access);
          const envVar = readOptionalTrimmedString(dep.envVar);
          return {
            kind: kind as "public_dataset" | "private_data",
            id,
            ...(name && name !== id ? { name } : {}),
            version,
            ...(sizeGb !== undefined ? { sizeGb } : {}),
            sizeLabel,
            ...(uri ? { uri } : {}),
            ...(access ? { access } : {}),
            ...(envVar ? { envVar } : {}),
          };
        })
    : [];

  const acceptance = Array.isArray(raw.acceptance)
    ? raw.acceptance
        .map((item) => {
          if (typeof item === "string") {
            const t = item.trim();
            return t ? { text: t } : null;
          }
          if (!isRecord(item)) return null;
          const text = readTrimmedString(item.text);
          if (!text) return null;
          const check = readOptionalTrimmedString(item.check);
          return { text, ...(check ? { check } : {}) };
        })
        .filter((x): x is { text: string; check?: string } => x !== null)
    : [];

  let metrics: Record<string, [number, number] | string> | undefined;
  if (isRecord(smokeRefRaw.metrics)) {
    metrics = {};
    for (const [k, v] of Object.entries(smokeRefRaw.metrics)) {
      if (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "number" &&
        typeof v[1] === "number"
      ) {
        metrics[k] = [v[0], v[1]];
      } else if (typeof v === "string" && v.trim()) {
        metrics[k] = v.trim();
      }
    }
    if (Object.keys(metrics).length === 0) metrics = undefined;
  }

  const maxMinutes = readFiniteNumber(smokeRefRaw.maxMinutes);
  const thanks = readOptionalTrimmedString(raw.thanks);
  const targetUserId = readOptionalTrimmedString(raw.targetUserId);
  const parentQuestId = readOptionalTrimmedString(raw.parentQuestId);
  const reusesEnvFrom = readOptionalTrimmedString(raw.reusesEnvFrom);
  const prepare = readOptionalTrimmedString(cmdRaw.prepare);
  const verify = readOptionalTrimmedString(cmdRaw.verify);
  const deliverBranch = readOptionalTrimmedString(deliverRaw.branch);
  const deliverNote = readOptionalTrimmedString(deliverRaw.note);
  const adjustable = Array.isArray(raw.adjustable)
    ? raw.adjustable.map((x) => readTrimmedString(x)).filter(Boolean)
    : undefined;
  const fixed = Array.isArray(raw.fixed)
    ? raw.fixed.map((x) => readTrimmedString(x)).filter(Boolean)
    : undefined;

  return {
    schemaVersion: readFiniteNumber(raw.schemaVersion) ?? 2,
    title,
    goal: readTrimmedString(raw.goal),
    context: readTrimmedString(raw.context),
    commit: readTrimmedString(raw.commit),
    repoUrl: readTrimmedString(raw.repoUrl),
    env: readTrimmedString(raw.env),
    gpu: {
      type: readTrimmedString(gpuRaw.type),
      count,
      vramGb,
      diskGb,
      estHours,
      maxHours,
      resumable: Boolean(gpuRaw.resumable),
      basis: readTrimmedString(gpuRaw.basis),
      humanEffort: readTrimmedString(gpuRaw.humanEffort),
    },
    inputs,
    commands: {
      ...(prepare ? { prepare } : {}),
      smoke: readTrimmedString(cmdRaw.smoke),
      run: readTrimmedString(cmdRaw.run),
      ...(verify ? { verify } : {}),
    },
    smokeRef: {
      summary: readTrimmedString(smokeRefRaw.summary),
      ...(maxMinutes !== undefined ? { maxMinutes } : {}),
      ...(metrics ? { metrics } : {}),
    },
    deliver: {
      kind: deliverKindRaw as DeliverKind,
      target: readTrimmedString(deliverRaw.target),
      ...(deliverBranch ? { branch: deliverBranch } : {}),
      ...(deliverNote ? { note: deliverNote } : {}),
    },
    acceptance,
    deadline: readTrimmedString(raw.deadline),
    ...(thanks ? { thanks } : {}),
    mode: modeRaw as "open" | "directed",
    ...(targetUserId ? { targetUserId } : {}),
    ...(parentQuestId ? { parentQuestId } : {}),
    ...(reusesEnvFrom ? { reusesEnvFrom } : {}),
    ...(adjustable && adjustable.length > 0 ? { adjustable } : {}),
    ...(fixed && fixed.length > 0 ? { fixed } : {}),
  };
}

function parseManifestFromBody(body: JsonRecord): RelayManifest | null {
  if (typeof body.yaml === "string") {
    const parsed = parseRelayYaml(body.yaml);
    if (!parsed.ok) {
      throw new HttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
        errors: parsed.errors,
      });
    }
    return parsed.manifest;
  }
  if (body.manifest !== undefined) {
    return normalizeDraftManifest(body.manifest);
  }
  return null;
}

function parsePledges(
  raw: unknown,
  fallback: PublisherPledges = {
    codeDebuggedAndSmokePassed: false,
    dependenciesAccessible: false,
  },
): PublisherPledges {
  if (!isRecord(raw)) return { ...fallback };
  return {
    codeDebuggedAndSmokePassed:
      raw.codeDebuggedAndSmokePassed !== undefined
        ? Boolean(raw.codeDebuggedAndSmokePassed)
        : fallback.codeDebuggedAndSmokePassed,
    dependenciesAccessible:
      raw.dependenciesAccessible !== undefined
        ? Boolean(raw.dependenciesAccessible)
        : fallback.dependenciesAccessible,
  };
}

function parseSubmissionDraft(
  raw: unknown,
  fallbackCommit: string,
): SubmissionDraftPayload {
  if (!isRecord(raw)) {
    throw new HttpError(400, "VALIDATION_ERROR", "submission 必须是对象");
  }
  const deliverKindRaw = readTrimmedString(raw.deliverKind);
  if (!VALID_DELIVER_KINDS.has(deliverKindRaw as DeliverKind)) {
    throw new HttpError(400, "VALIDATION_ERROR", "submission.deliverKind 必须是 pr、link 或 other");
  }
  const artifactUrl = readTrimmedString(raw.artifactUrl);
  const summary = readTrimmedString(raw.summary);
  if (!artifactUrl || !summary) {
    throw new HttpError(400, "VALIDATION_ERROR", "交付链接（artifactUrl）与结果摘要（summary）不能为空");
  }
  const actualCommit = readTrimmedString(raw.actualCommit) || fallbackCommit;
  const gpuUsed = readTrimmedString(raw.gpuUsed) || "未注明";
  const actualGpuHours = readFiniteNumber(raw.actualGpuHours);

  let metrics: Record<string, string | number> | undefined;
  if (isRecord(raw.metrics)) {
    metrics = {};
    for (const [k, v] of Object.entries(raw.metrics)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        metrics[k] = v;
      } else if (typeof v === "string" && v.trim()) {
        metrics[k] = v.trim();
      }
    }
    if (Object.keys(metrics).length === 0) metrics = undefined;
  }

  const acceptanceChecks = Array.isArray(raw.acceptanceChecks)
    ? raw.acceptanceChecks
        .filter(isRecord)
        .map((c, idx) => ({
          index: readFiniteNumber(c.index) ?? idx,
          text: readTrimmedString(c.text),
          passed: Boolean(c.passed),
          ...(readOptionalTrimmedString(c.evidence)
            ? { evidence: readOptionalTrimmedString(c.evidence) }
            : {}),
        }))
    : [];

  const adjustments = Array.isArray(raw.adjustments)
    ? raw.adjustments.map((s) => readTrimmedString(s)).filter(Boolean)
    : undefined;

  return {
    deliverKind: deliverKindRaw as DeliverKind,
    artifactUrl,
    summary,
    actualCommit,
    gpuUsed,
    ...(actualGpuHours !== undefined ? { actualGpuHours } : {}),
    ...(metrics ? { metrics } : {}),
    acceptanceChecks,
    ...(adjustments && adjustments.length > 0 ? { adjustments } : {}),
  };
}

function transitionStatusFromCode(code: TransitionErrorCode): number {
  switch (code) {
    case "HUMAN_APPROVAL_REQUIRED":
    case "FORBIDDEN":
      return 403;
    case "INVALID_STATE":
      return 409;
    case "READINESS_FAILED":
      return 422;
    case "VALIDATION_ERROR":
      return 400;
  }
}

function validateGpuPayload(
  body: JsonRecord,
  partial: boolean,
): {
  label?: string;
  gpuModel?: string;
  gpuCount?: number;
  vramGb?: number;
  freeDiskGb?: number;
  status?: GpuAvailabilityStatus;
  note?: string;
  cachedDatasets?: string[];
  visible?: boolean;
} {
  const out: {
    label?: string;
    gpuModel?: string;
    gpuCount?: number;
    vramGb?: number;
    freeDiskGb?: number;
    status?: GpuAvailabilityStatus;
    note?: string;
    cachedDatasets?: string[];
    visible?: boolean;
  } = {};

  if (body.label !== undefined) {
    out.label = readTrimmedString(body.label);
  }
  if (!partial || body.gpuModel !== undefined) {
    const model = readTrimmedString(body.gpuModel);
    if (!model) {
      throw new HttpError(400, "VALIDATION_ERROR", "gpuModel（显卡型号）不能为空");
    }
    out.gpuModel = model;
  }
  if (!partial || body.gpuCount !== undefined) {
    const count = readFiniteNumber(body.gpuCount);
    if (count === undefined || !Number.isInteger(count) || count < 1) {
      throw new HttpError(400, "VALIDATION_ERROR", "gpuCount 必须是 >= 1 的整数");
    }
    out.gpuCount = count;
  }
  if (!partial || body.vramGb !== undefined) {
    const vram = readFiniteNumber(body.vramGb);
    if (vram === undefined || vram <= 0) {
      throw new HttpError(400, "VALIDATION_ERROR", "vramGb 必须是正数");
    }
    out.vramGb = vram;
  }
  if (!partial || body.freeDiskGb !== undefined) {
    const disk = readFiniteNumber(body.freeDiskGb);
    if (disk === undefined || disk < 0) {
      throw new HttpError(400, "VALIDATION_ERROR", "freeDiskGb 必须 >= 0");
    }
    out.freeDiskGb = disk;
  }
  if (!partial || body.status !== undefined) {
    const status = readTrimmedString(body.status) as GpuAvailabilityStatus;
    if (!VALID_GPU_STATUSES.has(status)) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "status 必须是 idle_now、idle_nights、queued 或 busy",
      );
    }
    out.status = status;
  }
  if (body.note !== undefined) {
    out.note = readTrimmedString(body.note);
  }
  if (!partial || body.cachedDatasets !== undefined) {
    if (body.cachedDatasets !== undefined && !Array.isArray(body.cachedDatasets)) {
      throw new HttpError(400, "VALIDATION_ERROR", "cachedDatasets 必须是字符串数组");
    }
    out.cachedDatasets = normalizeDatasetList(body.cachedDatasets ?? []);
  }
  if (body.visible !== undefined) {
    out.visible = Boolean(body.visible);
  }
  return out;
}

function validateWebhookUrl(rawUrl: unknown): string {
  const urlStr = readTrimmedString(rawUrl);
  if (!urlStr) {
    throw new HttpError(400, "VALIDATION_ERROR", "Webhook URL 不能为空");
  }
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "Webhook URL 格式不合法");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "VALIDATION_ERROR", "Webhook URL 仅支持 http:// 或 https://");
  }
  return urlStr;
}

function validateWebhookEvents(raw: unknown): WebhookEventType[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, "VALIDATION_ERROR", "请至少订阅 1 个 Webhook 事件");
  }
  const seen = new Set<WebhookEventType>();
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_WEBHOOK_EVENTS.has(item as WebhookEventType)) {
      throw new HttpError(400, "VALIDATION_ERROR", `不支持的 Webhook 事件类型：${String(item)}`);
    }
    seen.add(item as WebhookEventType);
  }
  return [...seen];
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed");
}

function loadVisibleQuestOrThrow(db: DatabaseSync, id: string, auth: AuthContext): Quest {
  const quest = getQuestById(db, id);
  if (!quest || !canViewQuest(quest, { userId: auth.user.id, role: auth.user.role })) {
    throw new HttpError(404, "NOT_FOUND", `未找到委托 ${id}`);
  }
  return quest;
}

function executeQuestTransition(opts: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  ctx: RouteContext;
  auth: AuthContext;
  questId: string;
  action: QuestTransitionAction;
  actionLabel: string;
  humanOnly?: boolean;
  expectedVersion?: number;
  webhookEvent?: "quest_published" | "quest_returned" | "quest_submitted";
  successNext?: (quest: Quest, baseUrl: string) => string | undefined;
}): void {
  const { req, res, ctx, auth, questId, action, actionLabel, expectedVersion } = opts;
  const baseUrl = getBaseUrl(req, ctx);
  const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);

  // Enforce human-approval boundary FIRST so agents always get 403 HUMAN_APPROVAL_REQUIRED
  if (opts.humanOnly && auth.via !== "human") {
    throw new HttpError(
      403,
      "HUMAN_APPROVAL_REQUIRED",
      "该操作属于承诺类动作，必须由本人在网页端点击确认，Agent 不能代为提交",
      undefined,
      questWebHint(baseUrl, quest.id, actionLabel),
    );
  }

  if (expectedVersion !== undefined && expectedVersion !== quest.version) {
    throw new HttpError(
      409,
      "CONFLICT",
      `委托已被更新（当前版本 v${quest.version}，请求版本 v${expectedVersion}），请刷新后重试`,
      { currentVersion: quest.version },
    );
  }

  const nowIso = new Date().toISOString();
  const result = transitionQuest(
    quest,
    action,
    { userId: auth.user.id, role: auth.user.role, via: auth.via },
    nowIso,
  );

  if (!result.ok) {
    throw new HttpError(
      transitionStatusFromCode(result.code),
      result.code,
      result.message,
      result.details,
      result.code === "HUMAN_APPROVAL_REQUIRED"
        ? questWebHint(baseUrl, quest.id, actionLabel)
        : undefined,
    );
  }

  const event: QuestEvent = {
    id: `evt_${crypto.randomBytes(10).toString("hex")}`,
    ...result.event,
    actorName: auth.user.displayName,
  };

  withTransaction(ctx.db, () => {
    const ok = updateQuestWithVersionCheck(ctx.db, result.quest, quest.version);
    if (!ok) {
      throw new HttpError(409, "CONFLICT", "委托状态已被他人更新，请刷新后重试");
    }
    insertQuestEvent(ctx.db, event);
  });

  const saved = getQuestById(ctx.db, quest.id) ?? result.quest;
  ctx.sse.broadcastQuestUpdate(saved, event);

  if (opts.webhookEvent) {
    dispatchQuestWebhooks(ctx.db, opts.webhookEvent, saved, baseUrl);
  }

  const redacted =
    redactQuestForViewer(saved, { userId: auth.user.id, role: auth.user.role }) ?? saved;
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  const next = opts.successNext ? opts.successNext(saved, baseUrl) : undefined;

  sendJson(res, 200, {
    quest: redacted,
    readiness: redacted.redactedForViewer ? { ...readiness, findings: [] } : readiness,
    ...(next ? { next } : {}),
  });
}

export async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: RouteContext,
): Promise<boolean> {
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/") && pathname !== "/api") {
    return false;
  }

  const method = (req.method ?? "GET").toUpperCase();
  const { db, sse } = ctx;
  const baseUrl = getBaseUrl(req, ctx);

  try {
    // -------------------------------------------------------------------------
    // Auth & Users
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.authMe && method === "GET") {
      const auth = resolveAuth(req, db);
      const needsBootstrap = getUserCount(db) === 0;
      sendJson(res, 200, {
        user: auth?.user ?? null,
        needsBootstrap,
      });
      return true;
    }

    if (pathname === API_PATHS.authBootstrap && method === "POST") {
      const body = await readJsonBody(req);
      const { username, displayName, password, title } = validateUsernameAndPassword(
        body.username,
        body.displayName,
        body.password,
        body.title,
      );

      const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
      const nowIso = new Date().toISOString();
      const passwordHash = hashPassword(password);

      const { user, rawToken } = withTransaction(db, () => {
        if (getUserCount(db) > 0) {
          throw new HttpError(
            409,
            "CONFLICT",
            "系统已完成初始化，请凭邀请码注册或直接登录",
          );
        }
        db.prepare(
          `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
           VALUES (?, ?, ?, 'admin', ?, ?, ?)`,
        ).run(userId, username, displayName, title ?? null, passwordHash, nowIso);

        const session = createSession(db, userId);
        const createdUser = getUserById(db, userId)!;
        return { user: createdUser, rawToken: session.rawToken };
      });

      sendJson(
        res,
        201,
        { user },
        { "Set-Cookie": buildSessionCookie(rawToken, isSecureRequest(req)) },
      );
      return true;
    }

    if (pathname === API_PATHS.authRegister && method === "POST") {
      const body = await readJsonBody(req);
      const inviteCode = readTrimmedString(body.inviteCode);
      if (!inviteCode) {
        throw new HttpError(400, "VALIDATION_ERROR", "私密模式注册必须提供有效邀请码");
      }
      const { username, displayName, password, title } = validateUsernameAndPassword(
        body.username,
        body.displayName,
        body.password,
        body.title,
      );

      const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
      const nowIso = new Date().toISOString();
      const passwordHash = hashPassword(password);

      let result: { user: ReturnType<typeof getUserById>; rawToken: string };
      try {
        result = withTransaction(db, () => {
          const invite = db
            .prepare("SELECT code, role, expires_at, used_by FROM invites WHERE code = ?")
            .get(inviteCode) as
            | { code: string; role: UserRole; expires_at: string; used_by: string | null }
            | undefined;

          if (!invite) {
            throw new HttpError(400, "VALIDATION_ERROR", "邀请码不存在或已被撤销");
          }
          if (invite.used_by !== null) {
            throw new HttpError(400, "VALIDATION_ERROR", "该邀请码已被使用");
          }
          if (invite.expires_at <= nowIso) {
            throw new HttpError(400, "VALIDATION_ERROR", "该邀请码已过期，请联系管理员重新生成");
          }

          db.prepare(
            `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(userId, username, displayName, invite.role, title ?? null, passwordHash, nowIso);

          const consume = db
            .prepare(
              `UPDATE invites SET used_by = ?, used_at = ?
               WHERE code = ? AND used_by IS NULL AND expires_at > ?`,
            )
            .run(userId, nowIso, inviteCode, nowIso);

          if (Number(consume.changes) !== 1) {
            throw new HttpError(409, "CONFLICT", "邀请码状态已变更，请重试");
          }

          const session = createSession(db, userId);
          return { user: getUserById(db, userId), rawToken: session.rawToken };
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new HttpError(409, "CONFLICT", "该用户名已被注册");
        }
        throw err;
      }

      sendJson(
        res,
        201,
        { user: result.user },
        { "Set-Cookie": buildSessionCookie(result.rawToken, isSecureRequest(req)) },
      );
      return true;
    }

    if (pathname === API_PATHS.authLogin && method === "POST") {
      const body = await readJsonBody(req);
      const username = readTrimmedString(body.username);
      const password = typeof body.password === "string" ? body.password : "";
      if (!username || !password) {
        throw new HttpError(400, "VALIDATION_ERROR", "请输入用户名与密码");
      }

      const row = getUserRowByUsername(db, username);
      if (!row || !verifyPassword(password, row.password_hash)) {
        throw new HttpError(401, "UNAUTHORIZED", "用户名或密码错误");
      }

      const session = createSession(db, row.id);
      const user = getUserById(db, row.id)!;
      sendJson(
        res,
        200,
        { user },
        { "Set-Cookie": buildSessionCookie(session.rawToken, isSecureRequest(req)) },
      );
      return true;
    }

    if (pathname === API_PATHS.authLogout && method === "POST") {
      deleteSessionByCookie(db, req);
      sendJson(
        res,
        200,
        { ok: true },
        { "Set-Cookie": buildClearSessionCookie(isSecureRequest(req)) },
      );
      return true;
    }

    if (pathname === API_PATHS.users && method === "GET") {
      requireAuth(req, db);
      sendJson(res, 200, { users: listUsers(db) });
      return true;
    }

    // -------------------------------------------------------------------------
    // Invites (Admin Only)
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.invites && method === "GET") {
      const auth = requireAuth(req, db);
      requireAdmin(auth);
      sendJson(res, 200, { invites: listInvites(db) });
      return true;
    }

    if (pathname === API_PATHS.invites && method === "POST") {
      const auth = requireAuth(req, db);
      requireAdmin(auth);
      const body = await readJsonBody(req);

      const roleRaw = readTrimmedString(body.role) || "member";
      if (roleRaw !== "admin" && roleRaw !== "member") {
        throw new HttpError(400, "VALIDATION_ERROR", "role 必须是 admin 或 member");
      }
      const note = readOptionalTrimmedString(body.note);
      const expiresInHours = readFiniteNumber(body.expiresInHours) ?? 168;
      if (expiresInHours < 1 || expiresInHours > 24 * 90) {
        throw new HttpError(400, "VALIDATION_ERROR", "有效期须在 1 到 2160 小时之间");
      }

      const code = `LR-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      const nowMs = Date.now();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + expiresInHours * 3600 * 1000).toISOString();

      db.prepare(
        `INSERT INTO invites (code, created_by, role, note, expires_at, used_by, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      ).run(code, auth.user.id, roleRaw, note ?? null, expiresAt, createdAt);

      const invite = getInviteByCode(db, code)!;
      sendJson(res, 201, { invite });
      return true;
    }

    const inviteMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
    if (inviteMatch && method === "DELETE") {
      const auth = requireAuth(req, db);
      requireAdmin(auth);
      const code = decodeURIComponent(inviteMatch[1]);
      const existing = getInviteByCode(db, code);
      if (!existing) {
        throw new HttpError(404, "NOT_FOUND", "邀请码不存在");
      }
      if (existing.usedBy !== null) {
        throw new HttpError(409, "CONFLICT", "已使用的邀请码无法撤销");
      }
      db.prepare("DELETE FROM invites WHERE code = ?").run(code);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // -------------------------------------------------------------------------
    // Personal Agent Tokens
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.tokens && method === "GET") {
      const auth = requireAuth(req, db);
      sendJson(res, 200, { tokens: listTokensForUser(db, auth.user.id) });
      return true;
    }

    if (pathname === API_PATHS.tokens && method === "POST") {
      const auth = requireAuth(req, db);
      const body = await readJsonBody(req);
      const name = readTrimmedString(body.name);
      if (!name || name.length > 60) {
        throw new HttpError(400, "VALIDATION_ERROR", "令牌名称须为 1–60 个字符");
      }
      const created = createPersonalToken(db, auth.user.id, name);
      sendJson(res, 201, created);
      return true;
    }

    const tokenMatch = pathname.match(/^\/api\/tokens\/([^/]+)$/);
    if (tokenMatch && method === "DELETE") {
      const auth = requireAuth(req, db);
      const tokenId = decodeURIComponent(tokenMatch[1]);
      const row = db
        .prepare("SELECT * FROM tokens WHERE id = ?")
        .get(tokenId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new HttpError(404, "NOT_FOUND", "未找到指定令牌");
      }
      if (String(row.user_id) !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能吊销自己的个人令牌");
      }
      const nowIso = new Date().toISOString();
      db.prepare(
        "UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
      ).run(nowIso, tokenId);
      const updated = db
        .prepare(
          "SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at FROM tokens WHERE id = ?",
        )
        .get(tokenId) as Record<string, unknown>;
      sendJson(res, 200, { ok: true, token: mapTokenRow(updated) });
      return true;
    }

    // -------------------------------------------------------------------------
    // GPU Status Board
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.gpus && method === "GET") {
      const auth = requireAuth(req, db);
      sendJson(res, 200, { gpus: listGpusForViewer(db, auth.user.id) });
      return true;
    }

    if (pathname === API_PATHS.gpus && (method === "POST" || method === "PUT")) {
      const auth = requireAuth(req, db);
      const body = await readJsonBody(req);
      const fields = validateGpuPayload(body, false);
      const nowIso = new Date().toISOString();

      if (method === "PUT") {
        const existing = findUserPrimaryGpu(db, auth.user.id, fields.label);
        if (existing) {
          const nextVisible = fields.visible ?? existing.visible;
          db.prepare(
            `UPDATE gpus SET
              label = ?, gpu_model = ?, gpu_count = ?, vram_gb = ?,
              free_disk_gb = ?, status = ?, note = ?, cached_datasets_json = ?,
              visible = ?, updated_at = ?, updated_via = ?
             WHERE id = ?`,
          ).run(
            fields.label !== undefined ? (fields.label || null) : (existing.label ?? null),
            fields.gpuModel!,
            fields.gpuCount!,
            fields.vramGb!,
            fields.freeDiskGb!,
            fields.status!,
            fields.note !== undefined ? (fields.note || null) : (existing.note ?? null),
            JSON.stringify(fields.cachedDatasets ?? []),
            nextVisible ? 1 : 0,
            nowIso,
            auth.via,
            existing.id,
          );
          const updated = getGpuById(db, existing.id)!;
          sse.broadcastGpuUpdate(updated);
          const wasIdleVisible = existing.status === "idle_now" && existing.visible;
          const nowIdleVisible = updated.status === "idle_now" && updated.visible;
          if (!wasIdleVisible && nowIdleVisible) {
            dispatchGpuIdleWebhooks(db, updated, baseUrl);
          }
          sendJson(res, 200, { gpu: updated });
          return true;
        }
      }

      const gpuId = `gpu_${crypto.randomBytes(8).toString("hex")}`;
      const visible = fields.visible ?? true;
      db.prepare(
        `INSERT INTO gpus (
          id, user_id, label, gpu_model, gpu_count, vram_gb, free_disk_gb,
          status, note, cached_datasets_json, visible, updated_at, updated_via
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        gpuId,
        auth.user.id,
        fields.label || null,
        fields.gpuModel!,
        fields.gpuCount!,
        fields.vramGb!,
        fields.freeDiskGb!,
        fields.status!,
        fields.note || null,
        JSON.stringify(fields.cachedDatasets ?? []),
        visible ? 1 : 0,
        nowIso,
        auth.via,
      );

      const created = getGpuById(db, gpuId)!;
      sse.broadcastGpuUpdate(created);
      if (created.status === "idle_now" && created.visible) {
        dispatchGpuIdleWebhooks(db, created, baseUrl);
      }
      sendJson(res, 201, { gpu: created });
      return true;
    }

    const gpuMatch = pathname.match(/^\/api\/gpus\/([^/]+)$/);
    if (gpuMatch && (method === "PATCH" || method === "PUT")) {
      const auth = requireAuth(req, db);
      const gpuId = decodeURIComponent(gpuMatch[1]);
      const existing = getGpuById(db, gpuId);
      if (!existing) {
        throw new HttpError(404, "NOT_FOUND", "未找到该算力档案");
      }
      if (existing.userId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能更新自己的算力状态");
      }

      const body = await readJsonBody(req);
      const fields = validateGpuPayload(body, method === "PATCH");
      const nowIso = new Date().toISOString();
      const nextLabel =
        fields.label !== undefined ? (fields.label || null) : (existing.label ?? null);
      const nextNote =
        fields.note !== undefined ? (fields.note || null) : (existing.note ?? null);
      const nextVisible = fields.visible ?? existing.visible;

      db.prepare(
        `UPDATE gpus SET
          label = ?, gpu_model = ?, gpu_count = ?, vram_gb = ?,
          free_disk_gb = ?, status = ?, note = ?, cached_datasets_json = ?,
          visible = ?, updated_at = ?, updated_via = ?
         WHERE id = ?`,
      ).run(
        nextLabel,
        fields.gpuModel ?? existing.gpuModel,
        fields.gpuCount ?? existing.gpuCount,
        fields.vramGb ?? existing.vramGb,
        fields.freeDiskGb ?? existing.freeDiskGb,
        fields.status ?? existing.status,
        nextNote,
        JSON.stringify(fields.cachedDatasets ?? existing.cachedDatasets),
        nextVisible ? 1 : 0,
        nowIso,
        auth.via,
        gpuId,
      );

      const updated = getGpuById(db, gpuId)!;
      sse.broadcastGpuUpdate(updated);
      const wasIdleVisible = existing.status === "idle_now" && existing.visible;
      const nowIdleVisible = updated.status === "idle_now" && updated.visible;
      if (!wasIdleVisible && nowIdleVisible) {
        dispatchGpuIdleWebhooks(db, updated, baseUrl);
      }
      sendJson(res, 200, { gpu: updated });
      return true;
    }

    if (gpuMatch && method === "DELETE") {
      const auth = requireAuth(req, db);
      const gpuId = decodeURIComponent(gpuMatch[1]);
      const existing = getGpuById(db, gpuId);
      if (!existing) {
        throw new HttpError(404, "NOT_FOUND", "未找到该算力档案");
      }
      if (existing.userId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能删除自己的算力档案");
      }
      db.prepare("DELETE FROM gpus WHERE id = ?").run(gpuId);
      sse.broadcastGpuUpdate({ ...existing, status: "busy", updatedAt: new Date().toISOString() });
      sendJson(res, 200, { ok: true });
      return true;
    }

    // -------------------------------------------------------------------------
    // Quests
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.quests && method === "GET") {
      const auth = requireAuth(req, db);
      const viewer = { userId: auth.user.id, role: auth.user.role };

      const stateParam = url.searchParams.get("state")?.trim() || undefined;
      if (stateParam && !VALID_QUEST_STATES.has(stateParam as QuestState)) {
        throw new HttpError(400, "VALIDATION_ERROR", `无效的状态筛选：${stateParam}`);
      }
      const qParam = url.searchParams.get("q")?.trim().toLowerCase() || undefined;
      const mineParam = url.searchParams.get("mine")?.trim() || undefined;
      const fitGpuId = url.searchParams.get("fitGpuId")?.trim() || undefined;

      let fitGpus: GpuProfile[] | null = null;
      if (fitGpuId) {
        if (fitGpuId === "mine") {
          fitGpus = listGpusForViewer(db, auth.user.id).filter(
            (g) => g.userId === auth.user.id,
          );
        } else {
          const gpu = getGpuById(db, fitGpuId);
          if (gpu && (gpu.visible || gpu.userId === auth.user.id)) {
            fitGpus = [gpu];
          } else {
            fitGpus = [];
          }
        }
      }

      const all = listAllQuests(db);
      const visible: Quest[] = [];

      for (const quest of all) {
        const redacted = redactQuestForViewer(quest, viewer);
        if (!redacted) continue;

        if (stateParam && redacted.state !== stateParam) continue;

        if (mineParam === "owned" && redacted.ownerId !== auth.user.id) continue;
        if (mineParam === "assigned" && redacted.assigneeId !== auth.user.id) continue;
        if (
          mineParam === "involved" &&
          redacted.ownerId !== auth.user.id &&
          redacted.assigneeId !== auth.user.id &&
          !(redacted.spec.mode === "directed" && redacted.spec.targetUserId === auth.user.id)
        ) {
          continue;
        }

        if (qParam) {
          const haystack = [
            redacted.id,
            redacted.spec.title,
            redacted.spec.goal,
            redacted.spec.context,
            redacted.spec.gpu.type,
            redacted.ownerName ?? "",
            redacted.assigneeName ?? "",
            ...redacted.spec.inputs.map((i) => i.id),
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(qParam)) continue;
        }

        if (fitGpus !== null) {
          const fitsAny = fitGpus.some((gpu) => matchQuestToGpu(redacted, gpu).hardwareFit);
          if (!fitsAny) continue;
        }

        visible.push(redacted);
      }

      sendJson(res, 200, { quests: visible });
      return true;
    }

    if (pathname === API_PATHS.quests && method === "POST") {
      const auth = requireAuth(req, db);
      const body = await readJsonBody(req);
      const manifest = parseManifestFromBody(body);
      if (!manifest) {
        throw new HttpError(400, "VALIDATION_ERROR", "请提供 manifest 对象或 relay.yaml 内容");
      }

      const pledges = parsePledges(body.pledges);
      const nowIso = new Date().toISOString();

      const { saved, event } = withTransaction(db, () => {
        const questId = nextQuestId(db);
        const quest: Quest = {
          id: questId,
          ownerId: auth.user.id,
          ownerName: auth.user.displayName,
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
          pledges,
          parentQuestId: manifest.parentQuestId ?? null,
          reusesEnvFrom: manifest.reusesEnvFrom ?? null,
          latestPrecheck: null,
          returnInfo: null,
          progress: null,
          submission: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          publishedAt: null,
          claimedAt: null,
          completedAt: null,
        };
        const evt: QuestEvent = {
          id: `evt_${crypto.randomBytes(10).toString("hex")}`,
          questId,
          actorId: auth.user.id,
          actorName: auth.user.displayName,
          type: "created",
          summary: `创建了委托草稿「${quest.spec.title}」`,
          payload: { revision: 1 },
          via: auth.via,
          createdAt: nowIso,
        };
        insertQuest(db, quest);
        insertQuestEvent(db, evt);
        return { saved: getQuestById(db, questId)!, event: evt };
      });

      sse.broadcastQuestUpdate(saved, event);
      const readiness = evaluateReadiness(saved.spec, saved.pledges);
      const next = readiness.ready
        ? questWebHint(baseUrl, saved.id, "发布委托")
        : `草稿已保存（仍有 ${readiness.blockers.length} 项发布阻塞未满足），请在网页打开 /q/${saved.id}（${baseUrl}/#/q/${saved.id}）补全并发布`;

      sendJson(res, 201, {
        quest: { ...saved, redactedForViewer: false },
        readiness,
        next,
      });
      return true;
    }

    const questMatch = pathname.match(/^\/api\/quests\/([^/]+)$/);
    if (questMatch && method === "GET") {
      const auth = requireAuth(req, db);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = loadVisibleQuestOrThrow(db, questId, auth);
      const viewer = { userId: auth.user.id, role: auth.user.role };
      const redacted = redactQuestForViewer(quest, viewer)!;
      const events = listQuestEvents(db, quest.id);
      const readinessRaw = evaluateReadiness(quest.spec, quest.pledges);
      const readiness = redacted.redactedForViewer
        ? { ...readinessRaw, findings: [] }
        : readinessRaw;

      sendJson(res, 200, {
        quest: redacted,
        events,
        readiness,
      });
      return true;
    }

    if (questMatch && method === "PATCH") {
      const auth = requireAuth(req, db);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = loadVisibleQuestOrThrow(db, questId, auth);
      if (quest.ownerId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只有委托人可以编辑草稿");
      }
      if (quest.state !== "draft") {
        throw new HttpError(
          409,
          "INVALID_STATE",
          "只有草稿状态可直接编辑；已发布委托如被退回请通过修复流程提交更新",
        );
      }

      const body = await readJsonBody(req);
      const expectedVersion = readExpectedVersion(body);
      if (expectedVersion !== undefined && expectedVersion !== quest.version) {
        throw new HttpError(
          409,
          "CONFLICT",
          `草稿版本冲突（当前 v${quest.version}，请求 v${expectedVersion}）`,
          { currentVersion: quest.version },
        );
      }

      const nextManifest = parseManifestFromBody(body);
      const nextPledges =
        body.pledges !== undefined ? parsePledges(body.pledges, quest.pledges) : quest.pledges;

      if (!nextManifest && body.pledges === undefined) {
        throw new HttpError(400, "VALIDATION_ERROR", "请提供需要更新的 manifest、yaml 或 pledges");
      }

      const nowIso = new Date().toISOString();
      const nextSpec = nextManifest
        ? { ...nextManifest, revision: quest.spec.revision + 1 }
        : quest.spec;

      const updatedQuest: Quest = {
        ...quest,
        spec: nextSpec,
        pledges: nextPledges,
        parentQuestId: nextSpec.parentQuestId ?? quest.parentQuestId,
        reusesEnvFrom: nextSpec.reusesEnvFrom ?? quest.reusesEnvFrom,
        version: quest.version + 1,
        updatedAt: nowIso,
      };

      const event: QuestEvent = {
        id: `evt_${crypto.randomBytes(10).toString("hex")}`,
        questId: quest.id,
        actorId: auth.user.id,
        actorName: auth.user.displayName,
        type: "updated",
        summary: `更新了委托草稿（修订 r${updatedQuest.spec.revision}）`,
        payload: { revision: updatedQuest.spec.revision },
        via: auth.via,
        createdAt: nowIso,
      };

      withTransaction(db, () => {
        const ok = updateQuestWithVersionCheck(db, updatedQuest, quest.version);
        if (!ok) {
          throw new HttpError(409, "CONFLICT", "草稿已被更新，请刷新后重试");
        }
        insertQuestEvent(db, event);
      });

      const saved = getQuestById(db, quest.id)!;
      sse.broadcastQuestUpdate(saved, event);
      const readiness = evaluateReadiness(saved.spec, saved.pledges);
      const next = readiness.ready
        ? questWebHint(baseUrl, saved.id, "发布委托")
        : `仍有 ${readiness.blockers.length} 项发布阻塞未满足，请在网页打开 /q/${saved.id} 检查`;

      sendJson(res, 200, {
        quest: { ...saved, redactedForViewer: false },
        readiness,
        next,
      });
      return true;
    }

    if (questMatch && method === "DELETE") {
      const auth = requireAuth(req, db);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = loadVisibleQuestOrThrow(db, questId, auth);
      if (quest.ownerId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只有委托人可以删除草稿");
      }
      if (quest.state !== "draft") {
        throw new HttpError(
          409,
          "INVALID_STATE",
          "只有草稿可以直接删除，已发布的委托请使用撤下（cancel）",
        );
      }
      db.prepare("DELETE FROM quests WHERE id = ?").run(quest.id);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // Quest sub-actions: /api/quests/:id/<action>
    const questActionMatch = pathname.match(/^\/api\/quests\/([^/]+)\/([a-z-]+)$/);
    if (questActionMatch && method === "POST") {
      const auth = requireAuth(req, db);
      const questId = decodeURIComponent(questActionMatch[1]);
      const actionName = questActionMatch[2];
      const body = await readJsonBody(req);

      switch (actionName) {
        case "publish": {
          const existing = loadVisibleQuestOrThrow(db, questId, auth);
          const pledges =
            body.pledges !== undefined
              ? parsePledges(body.pledges, existing.pledges)
              : undefined;
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: { type: "publish", pledges },
            actionLabel: "发布委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
            webhookEvent: "quest_published",
          });
          return true;
        }

        case "derive": {
          const parent = loadVisibleQuestOrThrow(db, questId, auth);
          const viewer = { userId: auth.user.id, role: auth.user.role };
          const source = hasPrivateQuestAccess(parent, viewer)
            ? parent
            : redactQuestForViewer(parent, viewer)!;

          const derivedManifest = deriveFollowUpManifest(source, {
            title: readOptionalTrimmedString(body.title),
            goal: readOptionalTrimmedString(body.goal),
            context: readOptionalTrimmedString(body.context),
            commit: readOptionalTrimmedString(body.commit),
            deadline: readOptionalTrimmedString(body.deadline),
            reusesEnv: body.reusesEnv !== undefined ? Boolean(body.reusesEnv) : true,
          });

          const nowIso = new Date().toISOString();
          const { saved, event } = withTransaction(db, () => {
            const newId = nextQuestId(db);
            const draft: Quest = {
              id: newId,
              ownerId: auth.user.id,
              ownerName: auth.user.displayName,
              assigneeId: null,
              assigneeName: null,
              assigneeGpuId: null,
              state: "draft",
              phase: null,
              flags: [],
              claimPlan: null,
              claimNote: null,
              version: 1,
              spec: { ...derivedManifest, revision: 1 },
              pledges: {
                codeDebuggedAndSmokePassed: false,
                dependenciesAccessible: false,
              },
              parentQuestId: parent.id,
              reusesEnvFrom: derivedManifest.reusesEnvFrom ?? null,
              latestPrecheck: null,
              returnInfo: null,
              progress: null,
              submission: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              publishedAt: null,
              claimedAt: null,
              completedAt: null,
            };
            const evt: QuestEvent = {
              id: `evt_${crypto.randomBytes(10).toString("hex")}`,
              questId: newId,
              actorId: auth.user.id,
              actorName: auth.user.displayName,
              type: "derived",
              summary: `基于 ${parent.id} 派生了追加实验草稿「${draft.spec.title}」`,
              payload: {
                parentQuestId: parent.id,
                reusesEnvFrom: draft.reusesEnvFrom,
              },
              via: auth.via,
              createdAt: nowIso,
            };
            insertQuest(db, draft);
            insertQuestEvent(db, evt);
            return { saved: getQuestById(db, newId)!, event: evt };
          });

          sse.broadcastQuestUpdate(saved, event);
          const readiness = evaluateReadiness(saved.spec, saved.pledges);
          sendJson(res, 201, {
            quest: { ...saved, redactedForViewer: false },
            readiness,
            next: questWebHint(baseUrl, saved.id, "发布追加委托"),
          });
          return true;
        }

        case "precheck": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          if (quest.state !== "open" && quest.state !== "claimed" && quest.state !== "draft") {
            throw new HttpError(
              409,
              "INVALID_STATE",
              `当前状态为 ${quest.state}，无法提交前置检查`,
            );
          }
          if (typeof body.passed !== "boolean") {
            throw new HttpError(400, "VALIDATION_ERROR", "passed 必须是布尔值");
          }
          if (!Array.isArray(body.items)) {
            throw new HttpError(400, "VALIDATION_ERROR", "items 必须是检查项数组");
          }
          const summary = readTrimmedString(body.summary);
          if (!summary) {
            throw new HttpError(400, "VALIDATION_ERROR", "summary 不能为空");
          }
          const items: PrecheckItem[] = body.items
            .filter(isRecord)
            .map((item) => {
              const statusRaw = readTrimmedString(item.status);
              const status =
                statusRaw === "pass" || statusRaw === "warn" || statusRaw === "fail"
                  ? statusRaw
                  : "warn";
              const cachedLocalPath = readOptionalTrimmedString(item.cachedLocalPath);
              return {
                name: readTrimmedString(item.name) || "检查项",
                status,
                detail: readTrimmedString(item.detail),
                ...(cachedLocalPath ? { cachedLocalPath } : {}),
              };
            });

          const gpuProfileId = readOptionalTrimmedString(body.gpuProfileId);
          const nowIso = new Date().toISOString();
          const report: PrecheckReport = {
            id: `pre_${crypto.randomBytes(8).toString("hex")}`,
            actorId: auth.user.id,
            actorName: auth.user.displayName,
            ...(gpuProfileId ? { gpuProfileId } : {}),
            passed: body.passed,
            items,
            cachedDatasetHits: normalizeDatasetList(body.cachedDatasetHits ?? []),
            missingDatasets: normalizeDatasetList(body.missingDatasets ?? []),
            summary,
            createdAt: nowIso,
            via: auth.via,
          };

          const updatedQuest: Quest = {
            ...quest,
            latestPrecheck: report,
            version: quest.version + 1,
            updatedAt: nowIso,
          };
          const event: QuestEvent = {
            id: `evt_${crypto.randomBytes(10).toString("hex")}`,
            questId: quest.id,
            actorId: auth.user.id,
            actorName: auth.user.displayName,
            type: "precheck",
            summary: `完成了前置检查（${report.passed ? "通过" : "未通过"}）：${report.summary}`,
            payload: {
              passed: report.passed,
              cachedDatasetHits: report.cachedDatasetHits,
              missingDatasets: report.missingDatasets,
            },
            via: auth.via,
            createdAt: nowIso,
          };

          withTransaction(db, () => {
            const ok = updateQuestWithVersionCheck(db, updatedQuest, quest.version);
            if (!ok) {
              throw new HttpError(409, "CONFLICT", "委托状态已变更，请重试");
            }
            insertQuestEvent(db, event);
          });

          const saved = getQuestById(db, quest.id)!;
          sse.broadcastQuestUpdate(saved, event);
          const redacted = redactQuestForViewer(saved, {
            userId: auth.user.id,
            role: auth.user.role,
          })!;

          sendJson(res, 200, {
            quest: redacted,
            precheck: report,
            next:
              saved.state === "open"
                ? questWebHint(baseUrl, saved.id, "接取委托")
                : undefined,
          });
          return true;
        }

        case "claim": {
          // Check human approval BEFORE strict body validation so agent always gets 403 HUMAN_APPROVAL_REQUIRED
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          if (auth.via !== "human") {
            throw new HttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "接取委托属于承诺类动作，必须由本人在网页端点击确认，Agent 不能代为接取",
              undefined,
              questWebHint(baseUrl, quest.id, "接取委托"),
            );
          }
          const plan = readTrimmedString(body.plan) as ClaimPlan;
          if (!VALID_CLAIM_PLANS.has(plan)) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "plan 必须是 immediate、queued、tonight 或 weekend",
            );
          }
          const gpuProfileId = readOptionalTrimmedString(body.gpuProfileId);
          if (gpuProfileId) {
            const gpu = getGpuById(db, gpuProfileId);
            if (!gpu || gpu.userId !== auth.user.id) {
              throw new HttpError(400, "VALIDATION_ERROR", "指定的 gpuProfileId 不存在或不属于你");
            }
          }
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "claim",
              gpuProfileId,
              plan,
              note: readOptionalTrimmedString(body.note),
            },
            actionLabel: "接取委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "progress": {
          const phase = readTrimmedString(body.phase) as QuestPhase;
          if (!VALID_PHASES.has(phase)) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "phase 必须是 preparing、queued、smoking、running 或 collecting",
            );
          }
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "update_progress",
              phase,
              percent: readFiniteNumber(body.percent),
              step: readOptionalTrimmedString(body.step),
              checkpoint: readOptionalTrimmedString(body.checkpoint),
              note: readOptionalTrimmedString(body.note),
            },
            actionLabel: "更新进度",
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "return": {
          const category = readTrimmedString(body.category) as ReturnCategory;
          if (!VALID_RETURN_CATEGORIES.has(category)) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "category 必须是有效的退回问题类型",
            );
          }
          const phaseRaw = readOptionalTrimmedString(body.phase);
          if (phaseRaw && !VALID_PHASES.has(phaseRaw as QuestPhase)) {
            throw new HttpError(400, "VALIDATION_ERROR", "phase 参数无效");
          }
          const reason = readTrimmedString(body.reason);
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "return_to_owner",
              category,
              phase: phaseRaw as QuestPhase | undefined,
              reason,
              logExcerpt: readOptionalTrimmedString(body.logExcerpt),
            },
            actionLabel: "退回委托人",
            expectedVersion: readExpectedVersion(body),
            webhookEvent: "quest_returned",
            successNext: (q, base) =>
              `已退回给委托人，请委托人在网页打开 /q/${q.id}（${base}/#/q/${q.id}）查看日志并修复`,
          });
          return true;
        }

        case "fix": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          if (auth.via !== "human") {
            throw new HttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "确认修复并通知重跑属于承诺类动作，必须由委托人本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "确认已修复并通知重跑"),
            );
          }
          let updatedManifest: RelayManifest | undefined;
          if (typeof body.updatedYaml === "string" && body.updatedYaml.trim()) {
            const parsed = parseRelayYaml(body.updatedYaml);
            if (!parsed.ok) {
              throw new HttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
                errors: parsed.errors,
              });
            }
            updatedManifest = parsed.manifest;
          } else if (body.updatedManifest !== undefined) {
            updatedManifest = normalizeDraftManifest(body.updatedManifest);
          }

          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "mark_fixed",
              fixedCommit: readOptionalTrimmedString(body.fixedCommit),
              fixNote: readTrimmedString(body.fixNote),
              updatedManifest,
            },
            actionLabel: "确认已修复并通知重跑",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "pause": {
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "pause",
              reason: readTrimmedString(body.reason),
            },
            actionLabel: "暂停委托",
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "resume": {
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "resume",
              note: readOptionalTrimmedString(body.note),
            },
            actionLabel: "恢复运行",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "draft-submission": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          const submission = parseSubmissionDraft(body.submission, quest.spec.commit);
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "draft_submission",
              submission,
            },
            actionLabel: "保存交付草稿",
            expectedVersion: readExpectedVersion(body),
            successNext: (q, base) => questWebHint(base, q.id, "提交结果"),
          });
          return true;
        }

        case "submit": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          if (auth.via !== "human") {
            throw new HttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "正式提交实验结果属于承诺类动作，必须由本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "提交结果"),
            );
          }
          const submission =
            body.submission !== undefined
              ? parseSubmissionDraft(body.submission, quest.spec.commit)
              : undefined;
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "submit",
              submission,
            },
            actionLabel: "提交结果",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
            webhookEvent: "quest_submitted",
          });
          return true;
        }

        case "review": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          if (auth.via !== "human") {
            throw new HttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "验收或要求补充属于承诺类动作，必须由委托人本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "验收评审"),
            );
          }
          const decision = readTrimmedString(body.decision);
          if (decision !== "accept" && decision !== "request_changes") {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "decision 必须是 accept 或 request_changes",
            );
          }
          const action: QuestTransitionAction =
            decision === "accept"
              ? { type: "accept", note: readOptionalTrimmedString(body.note) }
              : {
                  type: "request_changes",
                  reason: readTrimmedString(body.reason) || readTrimmedString(body.note),
                };
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action,
            actionLabel: decision === "accept" ? "确认验收结案" : "要求补充结果",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "release": {
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "release",
              reason: readTrimmedString(body.reason),
            },
            actionLabel: "释放委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "cancel": {
          executeQuestTransition({
            req,
            res,
            ctx,
            auth,
            questId,
            action: {
              type: "cancel",
              reason: readOptionalTrimmedString(body.reason),
            },
            actionLabel: "撤下委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return true;
        }

        case "comment": {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          const text = readTrimmedString(body.body);
          if (!text || text.length > 4000) {
            throw new HttpError(400, "VALIDATION_ERROR", "留言内容不能为空且不超过 4000 字");
          }
          const nowIso = new Date().toISOString();
          const event: QuestEvent = {
            id: `evt_${crypto.randomBytes(10).toString("hex")}`,
            questId: quest.id,
            actorId: auth.user.id,
            actorName: auth.user.displayName,
            type: "comment",
            summary: text,
            payload: { body: text },
            via: auth.via,
            createdAt: nowIso,
          };
          withTransaction(db, () => {
            insertQuestEvent(db, event);
            db.prepare("UPDATE quests SET updated_at = ? WHERE id = ?").run(nowIso, quest.id);
          });
          const refreshed = getQuestById(db, quest.id) ?? quest;
          sse.broadcastQuestUpdate(refreshed, event);
          sendJson(res, 201, { event });
          return true;
        }

        default:
          break;
      }
    }

    // -------------------------------------------------------------------------
    // Webhooks
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.webhooks && method === "GET") {
      const auth = requireAuth(req, db);
      sendJson(res, 200, { webhooks: listWebhooksForUser(db, auth.user.id) });
      return true;
    }

    if (pathname === API_PATHS.webhooks && method === "POST") {
      const auth = requireAuth(req, db);
      const body = await readJsonBody(req);

      const name = readTrimmedString(body.name);
      if (!name || name.length > 60) {
        throw new HttpError(400, "VALIDATION_ERROR", "Webhook 名称须为 1–60 个字符");
      }
      const provider = readTrimmedString(body.provider) as WebhookProvider;
      if (!VALID_WEBHOOK_PROVIDERS.has(provider)) {
        throw new HttpError(400, "VALIDATION_ERROR", "provider 必须是 feishu 或 generic");
      }
      const webhookUrl = validateWebhookUrl(body.url);
      const events = validateWebhookEvents(body.events);
      const secret = readOptionalTrimmedString(body.secret) ?? null;
      const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
      const nowIso = new Date().toISOString();
      const id = `wh_${crypto.randomBytes(8).toString("hex")}`;

      db.prepare(
        `INSERT INTO webhooks (
          id, user_id, name, provider, url, secret, events_json, enabled,
          last_triggered_at, last_status_code, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      ).run(
        id,
        auth.user.id,
        name,
        provider,
        webhookUrl,
        secret,
        JSON.stringify(events),
        enabled ? 1 : 0,
        nowIso,
        nowIso,
      );

      const created = getWebhookRecordById(db, id)!;
      sendJson(res, 201, { webhook: created.config });
      return true;
    }

    const webhookTestMatch = pathname.match(/^\/api\/webhooks\/([^/]+)\/test$/);
    if (webhookTestMatch && method === "POST") {
      const auth = requireAuth(req, db);
      const id = decodeURIComponent(webhookTestMatch[1]);
      const record = getWebhookRecordById(db, id);
      if (!record) {
        throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      }
      if (record.config.userId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能测试自己配置的 Webhook");
      }
      const result = await sendTestWebhook(db, record, baseUrl);
      sendJson(res, 200, result);
      return true;
    }

    const webhookMatch = pathname.match(/^\/api\/webhooks\/([^/]+)$/);
    if (webhookMatch && method === "PATCH") {
      const auth = requireAuth(req, db);
      const id = decodeURIComponent(webhookMatch[1]);
      const existing = getWebhookRecordById(db, id);
      if (!existing) {
        throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      }
      if (existing.config.userId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能修改自己配置的 Webhook");
      }

      const body = await readJsonBody(req);
      const name =
        body.name !== undefined ? readTrimmedString(body.name) : existing.config.name;
      if (!name || name.length > 60) {
        throw new HttpError(400, "VALIDATION_ERROR", "Webhook 名称须为 1–60 个字符");
      }
      const provider =
        body.provider !== undefined
          ? (readTrimmedString(body.provider) as WebhookProvider)
          : existing.config.provider;
      if (!VALID_WEBHOOK_PROVIDERS.has(provider)) {
        throw new HttpError(400, "VALIDATION_ERROR", "provider 必须是 feishu 或 generic");
      }
      const webhookUrl =
        body.url !== undefined ? validateWebhookUrl(body.url) : existing.config.url;
      const events =
        body.events !== undefined
          ? validateWebhookEvents(body.events)
          : existing.config.events;
      const secret =
        body.secret === undefined
          ? existing.secret
          : typeof body.secret === "string" && body.secret.trim()
            ? body.secret.trim()
            : null;
      const enabled =
        body.enabled !== undefined ? Boolean(body.enabled) : existing.config.enabled;
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE webhooks SET
          name = ?, provider = ?, url = ?, secret = ?, events_json = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        name,
        provider,
        webhookUrl,
        secret,
        JSON.stringify(events),
        enabled ? 1 : 0,
        nowIso,
        id,
      );

      const updated = getWebhookRecordById(db, id)!;
      sendJson(res, 200, { webhook: updated.config });
      return true;
    }

    if (webhookMatch && method === "DELETE") {
      const auth = requireAuth(req, db);
      const id = decodeURIComponent(webhookMatch[1]);
      const existing = getWebhookRecordById(db, id);
      if (!existing) {
        throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      }
      if (existing.config.userId !== auth.user.id) {
        throw new HttpError(403, "FORBIDDEN", "只能删除自己配置的 Webhook");
      }
      db.prepare("DELETE FROM webhooks WHERE id = ?").run(id);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // -------------------------------------------------------------------------
    // Real-time SSE Event Stream
    // -------------------------------------------------------------------------
    if (pathname === API_PATHS.eventsStream && method === "GET") {
      const auth = requireAuth(req, db);
      sse.addClient(req, res, { userId: auth.user.id, role: auth.user.role });
      return true;
    }

    sendError(res, 404, "NOT_FOUND", `未知 API 路径：${method} ${pathname}`);
    return true;
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(res, err.status, err.code, err.message, {
        details: err.details,
        next: err.next,
      });
      return true;
    }
    const message = err instanceof Error ? err.message : String(err);
    sendError(res, 500, "INTERNAL_ERROR", `服务端内部错误：${message}`);
    return true;
  }
}
