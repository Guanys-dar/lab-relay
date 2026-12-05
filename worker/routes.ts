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
  type ReadinessReport,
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
  parseCookies,
  randomHex,
  resolveAuth,
  SESSION_COOKIE_NAME,
  verifyPassword,
  type AuthContext,
} from "./auth";
import {
  findUserPrimaryGpu,
  getGpuById,
  getIdempotencyRecord,
  getInviteByCode,
  getQuestById,
  getUserById,
  getUserCount,
  getUserRowByUsername,
  getWebhookRecordById,
  insertQuestAndEvent,
  listAllQuests,
  listGpusForViewer,
  listInvites,
  listQuestEvents,
  listTokensForUser,
  listUsers,
  listWebhooksForUser,
  mapTokenRow,
  nextQuestId,
  saveIdempotencyRecord,
  updateQuestAndEventWithVersionCheck,
} from "./db";
import type { WorkerEnv, WorkerExecutionContext } from "./env";
import {
  scheduleGpuIdleWebhooks,
  scheduleQuestWebhooks,
  sendTestWebhook,
  validateWebhookUrl,
} from "./webhooks";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const USERNAME_RE = /^[a-zA-Z0-9._-]{2,32}$/;
const VALID_GPU_STATUSES = new Set<GpuAvailabilityStatus>(["idle_now", "idle_nights", "queued", "busy"]);
export const VALID_QUEST_STATES = new Set<QuestState>(["draft", "open", "claimed", "reviewing", "done", "cancelled"]);
export const VALID_CLAIM_PLANS = new Set<ClaimPlan>(["immediate", "queued", "tonight", "weekend"]);
export const VALID_PHASES = new Set<QuestPhase>(["preparing", "queued", "smoking", "running", "collecting"]);
export const VALID_RETURN_CATEGORIES = new Set<ReturnCategory>([
  "code_error",
  "env_error",
  "smoke_mismatch",
  "oom",
  "data_access",
  "estimate_exceeded",
  "other",
]);
export const VALID_DELIVER_KINDS = new Set<DeliverKind>(["pr", "link", "other"]);
const VALID_WEBHOOK_PROVIDERS = new Set<WebhookProvider>(["feishu", "generic"]);
const VALID_WEBHOOK_EVENTS = new Set<WebhookEventType>([
  "quest_published",
  "quest_returned",
  "quest_submitted",
  "gpu_idle",
]);

export type JsonRecord = Record<string, unknown>;

export class WorkerHttpError extends Error {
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

export function isRecord(v: unknown): v is JsonRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function jsonResponse(
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

export function errorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  opts?: { details?: unknown; next?: string },
): Response {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(opts?.details !== undefined ? { details: opts.details } : {}),
      ...(opts?.next ? { next: opts.next } : {}),
    },
  };
  return jsonResponse(status, body);
}

export async function readBoundedText(req: Request): Promise<string> {
  const clHeader = req.headers.get("content-length");
  if (clHeader && Number(clHeader) > MAX_BODY_BYTES) {
    throw new WorkerHttpError(413, "VALIDATION_ERROR", "请求体过大（上限 2MB）");
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new WorkerHttpError(413, "VALIDATION_ERROR", "请求体过大（上限 2MB）");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function readJsonBody(req: Request): Promise<JsonRecord> {
  const text = (await readBoundedText(req)).trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "请求体不是合法的 JSON 格式");
  }
  if (!isRecord(parsed)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "请求体必须是 JSON 对象");
  }
  return parsed;
}

export function getBaseUrl(req: Request, env: WorkerEnv): string {
  if (env.RELAY_PUBLIC_URL) return env.RELAY_PUBLIC_URL.replace(/\/+$/, "");
  const u = new URL(req.url);
  return u.origin;
}

export function questWebUrl(baseUrl: string, questId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/q/${encodeURIComponent(questId)}`;
}

export function questWebHint(baseUrl: string, questId: string, actionLabel: string): string {
  return `请本人在网页端打开 /q/${questId}（${questWebUrl(baseUrl, questId)}）点击确认「${actionLabel}」`;
}

export function readTrimmedString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

export function readOptionalTrimmedString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const s = val.trim();
  return s.length > 0 ? s : undefined;
}

export function readFiniteNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

export function readExpectedVersion(body: JsonRecord): number | undefined {
  const raw = body.expectedVersion ?? body.version;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "version / expectedVersion 必须是正整数");
  }
  return raw;
}

export function normalizeDatasetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const t = item.trim();
    if (!t) continue;
    const key = normalizeDatasetId(t);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function readIdempotencyKey(req: Request, explicitKey?: unknown): string | null {
  const raw =
    typeof explicitKey === "string" && explicitKey.trim()
      ? explicitKey.trim()
      : (req.headers.get("idempotency-key") ?? "").trim();
  if (!raw) return null;
  if (raw.length > 128) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "Idempotency-Key 长度不能超过 128 字符");
  }
  return raw;
}

export async function runWithIdempotency<T>(opts: {
  env: WorkerEnv;
  userId: string;
  method: string;
  path: string;
  key: string | null;
  execute: () => Promise<{ status: number; body: T }>;
}): Promise<{ status: number; body: T; replayed: boolean }> {
  if (!opts.key) {
    const out = await opts.execute();
    return { ...out, replayed: false };
  }
  const scopeKey = `${opts.userId}:${opts.method.toUpperCase()}:${opts.path}:${opts.key}`;
  const cached = await getIdempotencyRecord(opts.env.DB, scopeKey);
  if (cached) {
    return {
      status: cached.statusCode,
      body: JSON.parse(cached.responseJson) as T,
      replayed: true,
    };
  }
  const out = await opts.execute();
  if (out.status >= 200 && out.status < 300) {
    await saveIdempotencyRecord(opts.env.DB, {
      scopeKey,
      userId: opts.userId,
      method: opts.method.toUpperCase(),
      path: opts.path,
      statusCode: out.status,
      responseJson: JSON.stringify(out.body),
    });
  }
  return { ...out, replayed: false };
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function assertCsrfSafe(req: Request, env: WorkerEnv): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return;
  const authHeader = req.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) return;

  const cookies = parseCookies(req.headers.get("cookie"));
  const hasCookie = Boolean(cookies[SESSION_COOKIE_NAME]);
  const secFetchSite = (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  const originHeader = (req.headers.get("origin") ?? "").trim();

  if (!hasCookie && !originHeader && !secFetchSite) return;
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    throw new WorkerHttpError(403, "FORBIDDEN", "跨站写请求已被 CSRF 安全策略拦截（Sec-Fetch-Site）");
  }
  if (!originHeader) return;

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    throw new WorkerHttpError(403, "FORBIDDEN", "非法 Origin 请求头，已被 CSRF 安全策略拦截");
  }

  const reqUrl = new URL(req.url);
  if (originUrl.host.toLowerCase() === reqUrl.host.toLowerCase()) return;
  if (env.RELAY_PUBLIC_URL) {
    try {
      if (originUrl.origin === new URL(env.RELAY_PUBLIC_URL).origin) return;
    } catch {
      // ignore
    }
  }
  const allowed = (env.RELAY_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.includes(originUrl.origin)) return;
  if (secFetchSite === "same-origin" && isLoopback(originUrl.hostname) && isLoopback(reqUrl.hostname)) {
    return;
  }
  throw new WorkerHttpError(403, "FORBIDDEN", "跨源写请求已被 CSRF 安全策略拦截（Origin 不匹配）");
}

async function requireAuth(req: Request, env: WorkerEnv): Promise<AuthContext> {
  const auth = await resolveAuth(req, env.DB);
  if (!auth) throw new WorkerHttpError(401, "UNAUTHORIZED", "请先登录或提供有效的个人 Agent Token");
  return auth;
}

function requireAdmin(auth: AuthContext): void {
  if (auth.user.role !== "admin") throw new WorkerHttpError(403, "FORBIDDEN", "仅管理员可执行此操作");
}

function isUniqueError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed");
}

function validateCredentials(body: JsonRecord) {
  const username = readTrimmedString(body.username);
  const displayName = readTrimmedString(body.displayName);
  const password = typeof body.password === "string" ? body.password : "";
  const title = readOptionalTrimmedString(body.title);
  if (!USERNAME_RE.test(username)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "用户名须为 2–32 位字母、数字或 . _ - 字符");
  }
  if (displayName.length < 1 || displayName.length > 40) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "显示名称须为 1–40 个字符");
  }
  if (password.length < 6 || password.length > 128) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "密码长度须在 6–128 位之间");
  }
  if (title && title.length > 80) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "身份简介不能超过 80 字");
  }
  return { username, displayName, password, title };
}

// --- Shared GPU service ---

export async function upsertGpuProfile(opts: {
  env: WorkerEnv;
  execCtx: WorkerExecutionContext;
  auth: AuthContext;
  baseUrl: string;
  body: JsonRecord;
  mode: "create" | "upsert" | "patch";
  gpuId?: string;
}): Promise<{ action: "created" | "updated"; gpu: GpuProfile }> {
  const { env, execCtx, auth, baseUrl, body, mode } = opts;
  const nowIso = new Date().toISOString();

  let target: GpuProfile | null = null;
  if (opts.gpuId) {
    target = await getGpuById(env.DB, opts.gpuId);
    if (!target) throw new WorkerHttpError(404, "NOT_FOUND", "未找到该算力档案");
    if (target.userId !== auth.user.id) {
      throw new WorkerHttpError(403, "FORBIDDEN", "只能更新自己的算力状态");
    }
  } else if (mode === "upsert") {
    target = await findUserPrimaryGpu(
      env.DB,
      auth.user.id,
      typeof body.label === "string" ? body.label : undefined,
      typeof body.gpuModel === "string" ? body.gpuModel : undefined,
    );
  }

  const partial = Boolean(target) && mode !== "create";
  const label = body.label !== undefined ? readTrimmedString(body.label) : undefined;
  let gpuModel: string | undefined;
  if (!partial || body.gpuModel !== undefined) {
    gpuModel = readTrimmedString(body.gpuModel);
    if (!gpuModel) throw new WorkerHttpError(400, "VALIDATION_ERROR", "gpuModel（显卡型号）不能为空");
  }
  let gpuCount: number | undefined;
  if (!partial || body.gpuCount !== undefined) {
    gpuCount = readFiniteNumber(body.gpuCount);
    if (gpuCount === undefined || !Number.isInteger(gpuCount) || gpuCount < 1) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "gpuCount 必须是 >= 1 的整数");
    }
  }
  let vramGb: number | undefined;
  if (!partial || body.vramGb !== undefined) {
    vramGb = readFiniteNumber(body.vramGb);
    if (vramGb === undefined || vramGb <= 0) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "vramGb 必须是正数");
    }
  }
  let freeDiskGb: number | undefined;
  if (!partial || body.freeDiskGb !== undefined) {
    freeDiskGb = readFiniteNumber(body.freeDiskGb);
    if (freeDiskGb === undefined || freeDiskGb < 0) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "freeDiskGb 必须 >= 0");
    }
  }
  let status: GpuAvailabilityStatus | undefined;
  if (!partial || body.status !== undefined) {
    status = readTrimmedString(body.status) as GpuAvailabilityStatus;
    if (!VALID_GPU_STATUSES.has(status)) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "status 必须是 idle_now、idle_nights、queued 或 busy");
    }
  }
  const note = body.note !== undefined ? readTrimmedString(body.note) : undefined;
  let cachedDatasets: string[] | undefined;
  if (!partial || body.cachedDatasets !== undefined) {
    if (body.cachedDatasets !== undefined && !Array.isArray(body.cachedDatasets)) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "cachedDatasets 必须是字符串数组");
    }
    cachedDatasets = normalizeDatasetList(body.cachedDatasets ?? []);
  }
  const visible = body.visible !== undefined ? Boolean(body.visible) : undefined;

  if (target) {
    const nextVisible = visible ?? target.visible;
    await env.DB.prepare(
      `UPDATE gpus SET
        label = ?, gpu_model = ?, gpu_count = ?, vram_gb = ?, free_disk_gb = ?,
        status = ?, note = ?, cached_datasets_json = ?, visible = ?, updated_at = ?, updated_via = ?
       WHERE id = ?`,
    )
      .bind(
        label !== undefined ? label || null : target.label ?? null,
        gpuModel ?? target.gpuModel,
        gpuCount ?? target.gpuCount,
        vramGb ?? target.vramGb,
        freeDiskGb ?? target.freeDiskGb,
        status ?? target.status,
        note !== undefined ? note || null : target.note ?? null,
        JSON.stringify(cachedDatasets ?? target.cachedDatasets),
        nextVisible ? 1 : 0,
        nowIso,
        auth.via,
        target.id,
      )
      .run();

    const updated = (await getGpuById(env.DB, target.id))!;
    const wasIdleVisible = target.status === "idle_now" && target.visible;
    const nowIdleVisible = updated.status === "idle_now" && updated.visible;
    if (!wasIdleVisible && nowIdleVisible) {
      scheduleGpuIdleWebhooks(env.DB, env, execCtx, updated, baseUrl);
    }
    return { action: "updated", gpu: updated };
  }

  const gpuId = `gpu_${randomHex(8)}`;
  const nextVisible = visible ?? true;
  await env.DB.prepare(
    `INSERT INTO gpus (
      id, user_id, label, gpu_model, gpu_count, vram_gb, free_disk_gb,
      status, note, cached_datasets_json, visible, updated_at, updated_via
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      gpuId,
      auth.user.id,
      label || null,
      gpuModel!,
      gpuCount!,
      vramGb!,
      freeDiskGb!,
      status!,
      note || null,
      JSON.stringify(cachedDatasets ?? []),
      nextVisible ? 1 : 0,
      nowIso,
      auth.via,
    )
    .run();

  const created = (await getGpuById(env.DB, gpuId))!;
  if (created.status === "idle_now" && created.visible) {
    scheduleGpuIdleWebhooks(env.DB, env, execCtx, created, baseUrl);
  }
  return { action: "created", gpu: created };
}

// --- Shared Quest services ---

function normalizeDraftManifest(raw: unknown): RelayManifest {
  if (!isRecord(raw)) throw new WorkerHttpError(400, "VALIDATION_ERROR", "manifest 必须是对象");
  const title = readTrimmedString(raw.title);
  if (!title) throw new WorkerHttpError(400, "VALIDATION_ERROR", "委托标题（title）不能为空");

  const gpuRaw = isRecord(raw.gpu) ? raw.gpu : {};
  const count = readFiniteNumber(gpuRaw.count) ?? 1;
  const vramGb = readFiniteNumber(gpuRaw.vramGb) ?? 24;
  const diskGb = readFiniteNumber(gpuRaw.diskGb) ?? 50;
  const estHours = readFiniteNumber(gpuRaw.estHours) ?? 1;
  const maxHours = readFiniteNumber(gpuRaw.maxHours) ?? estHours;
  if (!Number.isInteger(count) || count < 1 || vramGb <= 0 || diskGb <= 0 || estHours <= 0 || maxHours <= 0) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "gpu 规格数值无效");
  }

  const cmdRaw = isRecord(raw.commands) ? raw.commands : {};
  const smokeRefRaw = isRecord(raw.smokeRef) ? raw.smokeRef : {};
  const deliverRaw = isRecord(raw.deliver) ? raw.deliver : {};
  const deliverKindRaw = readTrimmedString(deliverRaw.kind) || "pr";
  if (!VALID_DELIVER_KINDS.has(deliverKindRaw as DeliverKind)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "deliver.kind 必须是 pr、link 或 other");
  }
  const modeRaw = readTrimmedString(raw.mode) || "open";
  if (modeRaw !== "open" && modeRaw !== "directed") {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "mode 必须是 open 或 directed");
  }

  const inputs = Array.isArray(raw.inputs)
    ? raw.inputs.filter(isRecord).map((dep) => {
        const sizeGb = readFiniteNumber(dep.sizeGb);
        const id = readTrimmedString(dep.id);
        const name = readOptionalTrimmedString(dep.name);
        const sizeLabel =
          readTrimmedString(dep.sizeLabel) || (sizeGb !== undefined ? `${sizeGb} GB` : "");
        return {
          kind: (dep.kind === "private_data" ? "private_data" : "public_dataset") as
            | "public_dataset"
            | "private_data",
          id,
          ...(name && name !== id ? { name } : {}),
          version: readTrimmedString(dep.version),
          ...(sizeGb !== undefined ? { sizeGb } : {}),
          sizeLabel,
          ...(readOptionalTrimmedString(dep.uri) ? { uri: readOptionalTrimmedString(dep.uri) } : {}),
          ...(readOptionalTrimmedString(dep.access) ? { access: readOptionalTrimmedString(dep.access) } : {}),
          ...(readOptionalTrimmedString(dep.envVar) ? { envVar: readOptionalTrimmedString(dep.envVar) } : {}),
        };
      })
    : [];

  const acceptance = Array.isArray(raw.acceptance)
    ? raw.acceptance
        .map((item) => {
          if (typeof item === "string") return item.trim() ? { text: item.trim() } : null;
          if (!isRecord(item)) return null;
          const text = readTrimmedString(item.text);
          if (!text) return null;
          const check = readOptionalTrimmedString(item.check);
          return { text, ...(check ? { check } : {}) };
        })
        .filter((x): x is { text: string; check?: string } => x !== null)
    : [];

  const maxMinutes = readFiniteNumber(smokeRefRaw.maxMinutes);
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
      ...(readOptionalTrimmedString(cmdRaw.prepare) ? { prepare: readOptionalTrimmedString(cmdRaw.prepare) } : {}),
      smoke: readTrimmedString(cmdRaw.smoke),
      run: readTrimmedString(cmdRaw.run),
      ...(readOptionalTrimmedString(cmdRaw.verify) ? { verify: readOptionalTrimmedString(cmdRaw.verify) } : {}),
    },
    smokeRef: {
      summary: readTrimmedString(smokeRefRaw.summary),
      ...(maxMinutes !== undefined ? { maxMinutes } : {}),
    },
    deliver: {
      kind: deliverKindRaw as DeliverKind,
      target: readTrimmedString(deliverRaw.target),
      ...(readOptionalTrimmedString(deliverRaw.branch) ? { branch: readOptionalTrimmedString(deliverRaw.branch) } : {}),
      ...(readOptionalTrimmedString(deliverRaw.note) ? { note: readOptionalTrimmedString(deliverRaw.note) } : {}),
    },
    acceptance,
    deadline: readTrimmedString(raw.deadline),
    ...(readOptionalTrimmedString(raw.thanks) ? { thanks: readOptionalTrimmedString(raw.thanks) } : {}),
    mode: modeRaw as "open" | "directed",
    ...(readOptionalTrimmedString(raw.targetUserId) ? { targetUserId: readOptionalTrimmedString(raw.targetUserId) } : {}),
    ...(readOptionalTrimmedString(raw.parentQuestId) ? { parentQuestId: readOptionalTrimmedString(raw.parentQuestId) } : {}),
    ...(readOptionalTrimmedString(raw.reusesEnvFrom) ? { reusesEnvFrom: readOptionalTrimmedString(raw.reusesEnvFrom) } : {}),
  };
}

function parseManifestFromBody(body: JsonRecord): RelayManifest | null {
  if (typeof body.yaml === "string") {
    const parsed = parseRelayYaml(body.yaml);
    if (!parsed.ok) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
        errors: parsed.errors,
      });
    }
    return parsed.manifest;
  }
  if (body.manifest !== undefined) return normalizeDraftManifest(body.manifest);
  return null;
}

function parsePledges(
  raw: unknown,
  fallback: PublisherPledges = { codeDebuggedAndSmokePassed: false, dependenciesAccessible: false },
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

export function parseSubmissionDraft(
  raw: unknown,
  fallbackCommit: string,
  fallbackDeliverKind?: DeliverKind,
): SubmissionDraftPayload {
  if (!isRecord(raw)) throw new WorkerHttpError(400, "VALIDATION_ERROR", "submission 必须是对象");
  const deliverKindRaw = readTrimmedString(raw.deliverKind) || fallbackDeliverKind || "pr";
  if (!VALID_DELIVER_KINDS.has(deliverKindRaw as DeliverKind)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "submission.deliverKind 必须是 pr、link 或 other");
  }
  const artifactUrl = readTrimmedString(raw.artifactUrl);
  const summary = readTrimmedString(raw.summary);
  if (!artifactUrl || !summary) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "交付链接（artifactUrl）与结果摘要（summary）不能为空");
  }
  const actualCommit = readTrimmedString(raw.actualCommit) || fallbackCommit;
  const gpuUsed = readTrimmedString(raw.gpuUsed) || "未注明";
  const actualGpuHours = readFiniteNumber(raw.actualGpuHours);
  let metrics: Record<string, string | number> | undefined;
  if (isRecord(raw.metrics)) {
    metrics = {};
    for (const [k, v] of Object.entries(raw.metrics)) {
      if (typeof v === "number" && Number.isFinite(v)) metrics[k] = v;
      else if (typeof v === "string" && v.trim()) metrics[k] = v.trim();
    }
    if (Object.keys(metrics).length === 0) metrics = undefined;
  }
  const acceptanceChecks = Array.isArray(raw.acceptanceChecks)
    ? raw.acceptanceChecks.filter(isRecord).map((c, idx) => ({
        index: readFiniteNumber(c.index) ?? idx,
        text: readTrimmedString(c.text),
        passed: Boolean(c.passed),
        ...(readOptionalTrimmedString(c.evidence) ? { evidence: readOptionalTrimmedString(c.evidence) } : {}),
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

export async function loadVisibleQuestOrThrow(
  env: WorkerEnv,
  id: string,
  auth: AuthContext,
): Promise<Quest> {
  const quest = await getQuestById(env.DB, id);
  if (!quest || !canViewQuest(quest, { userId: auth.user.id, role: auth.user.role })) {
    throw new WorkerHttpError(404, "NOT_FOUND", `未找到委托 ${id}`);
  }
  return quest;
}

export async function queryVisibleQuests(
  env: WorkerEnv,
  auth: AuthContext,
  filters: { state?: string; q?: string; mine?: string; fitGpuId?: string },
): Promise<Quest[]> {
  const viewer = { userId: auth.user.id, role: auth.user.role };
  if (filters.state && !VALID_QUEST_STATES.has(filters.state as QuestState)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", `无效的状态筛选：${filters.state}`);
  }

  let fitGpus: GpuProfile[] | null = null;
  if (filters.fitGpuId) {
    if (filters.fitGpuId === "mine") {
      fitGpus = (await listGpusForViewer(env.DB, auth.user.id)).filter(
        (g) => g.userId === auth.user.id,
      );
    } else {
      const gpu = await getGpuById(env.DB, filters.fitGpuId);
      fitGpus = gpu && (gpu.visible || gpu.userId === auth.user.id) ? [gpu] : [];
    }
  }

  const qLower = filters.q?.trim().toLowerCase();
  const visible: Quest[] = [];
  for (const quest of await listAllQuests(env.DB)) {
    const redacted = redactQuestForViewer(quest, viewer);
    if (!redacted) continue;
    if (filters.state && redacted.state !== filters.state) continue;
    if (filters.mine === "owned" && redacted.ownerId !== auth.user.id) continue;
    if (filters.mine === "assigned" && redacted.assigneeId !== auth.user.id) continue;
    if (
      filters.mine === "involved" &&
      redacted.ownerId !== auth.user.id &&
      redacted.assigneeId !== auth.user.id &&
      !(redacted.spec.mode === "directed" && redacted.spec.targetUserId === auth.user.id)
    ) {
      continue;
    }
    if (qLower) {
      const hay = [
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
      if (!hay.includes(qLower)) continue;
    }
    if (fitGpus !== null && !fitGpus.some((gpu) => matchQuestToGpu(redacted, gpu).hardwareFit)) {
      continue;
    }
    visible.push(redacted);
  }
  return visible;
}

export async function createDraftQuest(
  env: WorkerEnv,
  auth: AuthContext,
  baseUrl: string,
  params: { manifest: RelayManifest; pledges?: PublisherPledges },
): Promise<{ quest: Quest; readiness: ReadinessReport; next: string }> {
  const pledges = params.pledges ?? {
    codeDebuggedAndSmokePassed: false,
    dependenciesAccessible: false,
  };
  const nowIso = new Date().toISOString();
  const questId = await nextQuestId(env.DB);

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
    spec: { ...params.manifest, revision: 1 },
    pledges,
    parentQuestId: params.manifest.parentQuestId ?? null,
    reusesEnvFrom: params.manifest.reusesEnvFrom ?? null,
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
    id: `evt_${randomHex(10)}`,
    questId,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    type: "created",
    summary: `创建了委托草稿「${quest.spec.title}」`,
    payload: { revision: 1 },
    via: auth.via,
    createdAt: nowIso,
  };
  await insertQuestAndEvent(env.DB, quest, evt);

  const saved = (await getQuestById(env.DB, questId))!;
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  const next = readiness.ready
    ? questWebHint(baseUrl, saved.id, "发布委托")
    : `草稿已保存（仍有 ${readiness.blockers.length} 项发布阻塞未满足），请在网页打开 /q/${saved.id}（${questWebUrl(baseUrl, saved.id)}）补全并发布`;
  return { quest: { ...saved, redactedForViewer: false }, readiness, next };
}

export async function updateDraftQuest(
  env: WorkerEnv,
  auth: AuthContext,
  baseUrl: string,
  questId: string,
  params: { manifest?: RelayManifest | null; pledges?: PublisherPledges; expectedVersion?: number },
): Promise<{ quest: Quest; readiness: ReadinessReport; next: string }> {
  const quest = await loadVisibleQuestOrThrow(env, questId, auth);
  if (quest.ownerId !== auth.user.id) {
    throw new WorkerHttpError(403, "FORBIDDEN", "只有委托人可以编辑草稿");
  }
  if (quest.state !== "draft") {
    throw new WorkerHttpError(409, "INVALID_STATE", "只有草稿状态可直接编辑；已发布委托如被退回请通过修复流程提交更新");
  }
  if (params.expectedVersion !== undefined && params.expectedVersion !== quest.version) {
    throw new WorkerHttpError(409, "CONFLICT", `草稿版本冲突（当前 v${quest.version}）`, {
      currentVersion: quest.version,
    });
  }

  const nowIso = new Date().toISOString();
  const nextSpec = params.manifest
    ? { ...params.manifest, revision: quest.spec.revision + 1 }
    : quest.spec;

  const updatedQuest: Quest = {
    ...quest,
    spec: nextSpec,
    pledges: params.pledges ?? quest.pledges,
    parentQuestId: nextSpec.parentQuestId ?? quest.parentQuestId,
    reusesEnvFrom: nextSpec.reusesEnvFrom ?? quest.reusesEnvFrom,
    version: quest.version + 1,
    updatedAt: nowIso,
  };
  const evt: QuestEvent = {
    id: `evt_${randomHex(10)}`,
    questId: quest.id,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    type: "updated",
    summary: `更新了委托草稿（修订 r${updatedQuest.spec.revision}）`,
    payload: { revision: updatedQuest.spec.revision },
    via: auth.via,
    createdAt: nowIso,
  };

  const ok = await updateQuestAndEventWithVersionCheck(env.DB, updatedQuest, quest.version, evt);
  if (!ok) throw new WorkerHttpError(409, "CONFLICT", "草稿已被更新，请刷新后重试");

  const saved = (await getQuestById(env.DB, quest.id))!;
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  return {
    quest: { ...saved, redactedForViewer: false },
    readiness,
    next: readiness.ready
      ? questWebHint(baseUrl, saved.id, "发布委托")
      : `仍有 ${readiness.blockers.length} 项发布阻塞未满足，请在网页打开 /q/${saved.id} 检查`,
  };
}

export async function deriveFollowUpQuest(
  env: WorkerEnv,
  auth: AuthContext,
  baseUrl: string,
  parentId: string,
  opts: {
    title?: string;
    goal?: string;
    context?: string;
    commit?: string;
    deadline?: string;
    reusesEnv?: boolean;
    overrideManifest?: RelayManifest;
  },
): Promise<{ quest: Quest; readiness: ReadinessReport; next: string }> {
  const parent = await loadVisibleQuestOrThrow(env, parentId, auth);
  const viewer = { userId: auth.user.id, role: auth.user.role };
  const source = hasPrivateQuestAccess(parent, viewer)
    ? parent
    : redactQuestForViewer(parent, viewer)!;

  const baseDerived = deriveFollowUpManifest(source, {
    title: opts.title,
    goal: opts.goal,
    context: opts.context,
    commit: opts.commit,
    deadline: opts.deadline,
    reusesEnv: opts.reusesEnv ?? true,
  });
  const manifest: RelayManifest = opts.overrideManifest
    ? {
        ...opts.overrideManifest,
        parentQuestId: parent.id,
        reusesEnvFrom:
          (opts.reusesEnv ?? true)
            ? (opts.overrideManifest.reusesEnvFrom ?? baseDerived.reusesEnvFrom)
            : undefined,
      }
    : baseDerived;

  const nowIso = new Date().toISOString();
  const newId = await nextQuestId(env.DB);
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
    spec: { ...manifest, revision: 1 },
    pledges: { codeDebuggedAndSmokePassed: false, dependenciesAccessible: false },
    parentQuestId: parent.id,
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
    id: `evt_${randomHex(10)}`,
    questId: newId,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    type: "derived",
    summary: `基于 ${parent.id} 派生了追加实验草稿「${draft.spec.title}」`,
    payload: { parentQuestId: parent.id, reusesEnvFrom: draft.reusesEnvFrom },
    via: auth.via,
    createdAt: nowIso,
  };
  await insertQuestAndEvent(env.DB, draft, evt);
  const saved = (await getQuestById(env.DB, newId))!;
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  return {
    quest: { ...saved, redactedForViewer: false },
    readiness,
    next: questWebHint(baseUrl, saved.id, "发布追加委托"),
  };
}

export async function submitQuestPrecheck(
  env: WorkerEnv,
  auth: AuthContext,
  baseUrl: string,
  questId: string,
  body: JsonRecord,
): Promise<{ quest: Quest; precheck: PrecheckReport; next?: string }> {
  const quest = await loadVisibleQuestOrThrow(env, questId, auth);
  if (quest.state !== "open" && quest.state !== "claimed" && quest.state !== "draft") {
    throw new WorkerHttpError(409, "INVALID_STATE", `当前状态为 ${quest.state}，无法提交前置检查`);
  }
  if (typeof body.passed !== "boolean") {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "passed 必须是布尔值");
  }
  if (!Array.isArray(body.items)) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "items 必须是检查项数组");
  }
  const summary = readTrimmedString(body.summary);
  if (!summary) throw new WorkerHttpError(400, "VALIDATION_ERROR", "summary 不能为空");

  const items: PrecheckItem[] = body.items.filter(isRecord).map((item) => {
    const s = readTrimmedString(item.status);
    const status = s === "pass" || s === "warn" || s === "fail" ? s : "warn";
    const cachedLocalPath = readOptionalTrimmedString(item.cachedLocalPath ?? item.cached_local_path);
    return {
      name: readTrimmedString(item.name) || "检查项",
      status,
      detail: readTrimmedString(item.detail),
      ...(cachedLocalPath ? { cachedLocalPath } : {}),
    };
  });

  const gpuProfileId = readOptionalTrimmedString(body.gpuProfileId ?? body.gpu_profile_id);
  const nowIso = new Date().toISOString();
  const report: PrecheckReport = {
    id: `pre_${randomHex(8)}`,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    ...(gpuProfileId ? { gpuProfileId } : {}),
    passed: body.passed,
    items,
    cachedDatasetHits: normalizeDatasetList(body.cachedDatasetHits ?? body.cached_dataset_hits ?? []),
    missingDatasets: normalizeDatasetList(body.missingDatasets ?? body.missing_datasets ?? []),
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
  const evt: QuestEvent = {
    id: `evt_${randomHex(10)}`,
    questId: quest.id,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    type: "precheck",
    summary: `完成了前置检查（${report.passed ? "通过" : "未通过"}）：${report.summary}`,
    payload: { passed: report.passed, cachedDatasetHits: report.cachedDatasetHits },
    via: auth.via,
    createdAt: nowIso,
  };

  const ok = await updateQuestAndEventWithVersionCheck(env.DB, updatedQuest, quest.version, evt);
  if (!ok) throw new WorkerHttpError(409, "CONFLICT", "委托状态已变更，请重试");

  const saved = (await getQuestById(env.DB, quest.id))!;
  const redacted = redactQuestForViewer(saved, { userId: auth.user.id, role: auth.user.role })!;
  return {
    quest: redacted,
    precheck: report,
    ...(saved.state === "open" ? { next: questWebHint(baseUrl, saved.id, "接取委托") } : {}),
  };
}

export async function applyQuestTransition(opts: {
  env: WorkerEnv;
  execCtx: WorkerExecutionContext;
  auth: AuthContext;
  baseUrl: string;
  questId: string;
  action: QuestTransitionAction;
  actionLabel: string;
  humanOnly?: boolean;
  expectedVersion?: number;
  webhookEvent?: "quest_published" | "quest_returned" | "quest_submitted";
  successNext?: (quest: Quest, baseUrl: string) => string | undefined;
}): Promise<{ quest: Quest; event: QuestEvent; readiness: ReadinessReport; next?: string }> {
  const { env, execCtx, auth, baseUrl, questId, action, actionLabel, expectedVersion } = opts;
  const quest = await loadVisibleQuestOrThrow(env, questId, auth);

  if (opts.humanOnly && auth.via !== "human") {
    throw new WorkerHttpError(
      403,
      "HUMAN_APPROVAL_REQUIRED",
      "该操作属于承诺类动作，必须由本人在网页端点击确认，Agent 不能代为提交",
      undefined,
      questWebHint(baseUrl, quest.id, actionLabel),
    );
  }
  if (expectedVersion !== undefined && expectedVersion !== quest.version) {
    throw new WorkerHttpError(409, "CONFLICT", `委托已被更新（当前 v${quest.version}）`, {
      currentVersion: quest.version,
    });
  }

  const nowIso = new Date().toISOString();
  const result = transitionQuest(
    quest,
    action,
    { userId: auth.user.id, role: auth.user.role, via: auth.via },
    nowIso,
  );
  if (!result.ok) {
    throw new WorkerHttpError(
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
    id: `evt_${randomHex(10)}`,
    ...result.event,
    actorName: auth.user.displayName,
  };
  const ok = await updateQuestAndEventWithVersionCheck(env.DB, result.quest, quest.version, event);
  if (!ok) throw new WorkerHttpError(409, "CONFLICT", "委托状态已被他人更新，请刷新后重试");

  const saved = (await getQuestById(env.DB, quest.id)) ?? result.quest;
  if (opts.webhookEvent) {
    scheduleQuestWebhooks(env.DB, env, execCtx, opts.webhookEvent, saved, baseUrl);
  }

  const redacted =
    redactQuestForViewer(saved, { userId: auth.user.id, role: auth.user.role }) ?? saved;
  const readinessRaw = evaluateReadiness(saved.spec, saved.pledges);
  const readiness = redacted.redactedForViewer
    ? { ...readinessRaw, findings: [] }
    : readinessRaw;
  const next = opts.successNext ? opts.successNext(saved, baseUrl) : undefined;
  return { quest: redacted, event, readiness, ...(next ? { next } : {}) };
}

export async function addQuestComment(
  env: WorkerEnv,
  auth: AuthContext,
  questId: string,
  bodyText: string,
): Promise<{ event: QuestEvent }> {
  const quest = await loadVisibleQuestOrThrow(env, questId, auth);
  const text = bodyText.trim();
  if (!text || text.length > 4000) {
    throw new WorkerHttpError(400, "VALIDATION_ERROR", "留言内容不能为空且不超过 4000 字");
  }
  const nowIso = new Date().toISOString();
  const event: QuestEvent = {
    id: `evt_${randomHex(10)}`,
    questId: quest.id,
    actorId: auth.user.id,
    actorName: auth.user.displayName,
    type: "comment",
    summary: text,
    payload: { body: text },
    via: auth.via,
    createdAt: nowIso,
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO quest_events (id, quest_id, actor_id, type, summary, payload_json, via, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      event.id,
      event.questId,
      event.actorId,
      event.type,
      event.summary,
      JSON.stringify(event.payload),
      event.via,
      event.createdAt,
    ),
    env.DB.prepare("UPDATE quests SET updated_at = ? WHERE id = ?").bind(nowIso, quest.id),
  ]);
  return { event };
}

// --- Full REST API Router ---

export async function handleApiRequest(
  req: Request,
  url: URL,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
): Promise<Response> {
  const pathname = url.pathname;
  const method = req.method.toUpperCase();
  const baseUrl = getBaseUrl(req, env);

  try {
    // Serverless SSE endpoint -> explicit 501 so frontend falls back smoothly to 10s polling
    if (pathname === API_PATHS.eventsStream && method === "GET") {
      return jsonResponse(501, {
        error: {
          code: "NOT_SUPPORTED",
          message: "Serverless runtime uses polling sync",
        },
      });
    }

    assertCsrfSafe(req, env);

    // --- Auth & Users ---
    if (pathname === API_PATHS.authMe && method === "GET") {
      const [auth, cnt] = await Promise.all([resolveAuth(req, env.DB), getUserCount(env.DB)]);
      return jsonResponse(200, { user: auth?.user ?? null, needsBootstrap: cnt === 0 });
    }

    if (pathname === API_PATHS.authBootstrap && method === "POST") {
      const body = await readJsonBody(req);
      const { username, displayName, password, title } = validateCredentials(body);
      const userId = `usr_${randomHex(8)}`;
      const nowIso = new Date().toISOString();
      const passwordHash = await hashPassword(password);

      const ins = await env.DB.prepare(
        `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
         SELECT ?, ?, ?, 'admin', ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM users)`,
      )
        .bind(userId, username, displayName, title ?? null, passwordHash, nowIso)
        .run();

      if (Number(ins.meta.changes ?? 0) !== 1) {
        throw new WorkerHttpError(409, "CONFLICT", "系统已完成初始化，请凭邀请码注册或直接登录");
      }

      const session = await createSession(env.DB, userId);
      const user = (await getUserById(env.DB, userId))!;
      return jsonResponse(
        201,
        { user },
        { "Set-Cookie": buildSessionCookie(session.rawToken, isSecureRequest(req, env)) },
      );
    }

    if (pathname === API_PATHS.authRegister && method === "POST") {
      const body = await readJsonBody(req);
      const inviteCode = readTrimmedString(body.inviteCode);
      if (!inviteCode) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "私密模式注册必须提供有效邀请码");
      }
      const { username, displayName, password, title } = validateCredentials(body);
      const nowIso = new Date().toISOString();
      const invite = await env.DB.prepare(
        "SELECT code, role, expires_at, used_by FROM invites WHERE code = ?",
      )
        .bind(inviteCode)
        .first<{ code: string; role: UserRole; expires_at: string; used_by: string | null }>();

      if (!invite) throw new WorkerHttpError(400, "VALIDATION_ERROR", "邀请码不存在或已被撤销");
      if (invite.used_by !== null) throw new WorkerHttpError(400, "VALIDATION_ERROR", "该邀请码已被使用");
      if (invite.expires_at <= nowIso) throw new WorkerHttpError(400, "VALIDATION_ERROR", "该邀请码已过期");

      const userId = `usr_${randomHex(8)}`;
      const passwordHash = await hashPassword(password);
      try {
        const [, consumeRes] = await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).bind(userId, username, displayName, invite.role, title ?? null, passwordHash, nowIso),
          env.DB.prepare(
            "UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL AND expires_at > ?",
          ).bind(userId, nowIso, inviteCode, nowIso),
        ]);
        if (Number(consumeRes.meta.changes ?? 0) !== 1) {
          await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
          throw new WorkerHttpError(409, "CONFLICT", "邀请码状态已变更，请重试");
        }
      } catch (err) {
        if (isUniqueError(err)) throw new WorkerHttpError(409, "CONFLICT", "该用户名已被注册");
        throw err;
      }

      const session = await createSession(env.DB, userId);
      const user = (await getUserById(env.DB, userId))!;
      return jsonResponse(
        201,
        { user },
        { "Set-Cookie": buildSessionCookie(session.rawToken, isSecureRequest(req, env)) },
      );
    }

    if (pathname === API_PATHS.authLogin && method === "POST") {
      const body = await readJsonBody(req);
      const username = readTrimmedString(body.username);
      const password = typeof body.password === "string" ? body.password : "";
      if (!username || !password) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "请输入用户名与密码");
      }
      const row = await getUserRowByUsername(env.DB, username);
      if (!row || !(await verifyPassword(password, row.password_hash))) {
        throw new WorkerHttpError(401, "UNAUTHORIZED", "用户名或密码错误");
      }
      const session = await createSession(env.DB, row.id);
      const user = (await getUserById(env.DB, row.id))!;
      return jsonResponse(
        200,
        { user },
        { "Set-Cookie": buildSessionCookie(session.rawToken, isSecureRequest(req, env)) },
      );
    }

    if (pathname === API_PATHS.authLogout && method === "POST") {
      await deleteSessionByCookie(env.DB, req);
      return jsonResponse(
        200,
        { ok: true },
        { "Set-Cookie": buildClearSessionCookie(isSecureRequest(req, env)) },
      );
    }

    if (pathname === API_PATHS.users && method === "GET") {
      await requireAuth(req, env);
      return jsonResponse(200, { users: await listUsers(env.DB) });
    }

    // --- Invites ---
    if (pathname === API_PATHS.invites && method === "GET") {
      const auth = await requireAuth(req, env);
      requireAdmin(auth);
      return jsonResponse(200, { invites: await listInvites(env.DB) });
    }

    if (pathname === API_PATHS.invites && method === "POST") {
      const auth = await requireAuth(req, env);
      requireAdmin(auth);
      const body = await readJsonBody(req);
      const roleRaw = readTrimmedString(body.role) || "member";
      if (roleRaw !== "admin" && roleRaw !== "member") {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "role 必须是 admin 或 member");
      }
      const note = readOptionalTrimmedString(body.note);
      const expiresInHours = readFiniteNumber(body.expiresInHours) ?? 168;
      if (expiresInHours < 1 || expiresInHours > 24 * 90) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "有效期须在 1 到 2160 小时之间");
      }
      const code = `LR-${randomHex(4).toUpperCase()}`;
      const nowMs = Date.now();
      await env.DB.prepare(
        `INSERT INTO invites (code, created_by, role, note, expires_at, used_by, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
        .bind(
          code,
          auth.user.id,
          roleRaw,
          note ?? null,
          new Date(nowMs + expiresInHours * 3600 * 1000).toISOString(),
          new Date(nowMs).toISOString(),
        )
        .run();
      return jsonResponse(201, { invite: (await getInviteByCode(env.DB, code))! });
    }

    const inviteMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
    if (inviteMatch && method === "DELETE") {
      const auth = await requireAuth(req, env);
      requireAdmin(auth);
      const code = decodeURIComponent(inviteMatch[1]);
      const existing = await getInviteByCode(env.DB, code);
      if (!existing) throw new WorkerHttpError(404, "NOT_FOUND", "邀请码不存在");
      if (existing.usedBy !== null) throw new WorkerHttpError(409, "CONFLICT", "已使用的邀请码无法撤销");
      await env.DB.prepare("DELETE FROM invites WHERE code = ?").bind(code).run();
      return jsonResponse(200, { ok: true });
    }

    // --- Tokens ---
    if (pathname === API_PATHS.tokens && method === "GET") {
      const auth = await requireAuth(req, env);
      return jsonResponse(200, { tokens: await listTokensForUser(env.DB, auth.user.id) });
    }

    if (pathname === API_PATHS.tokens && method === "POST") {
      const auth = await requireAuth(req, env);
      const body = await readJsonBody(req);
      const name = readTrimmedString(body.name);
      if (!name || name.length > 60) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "令牌名称须为 1–60 个字符");
      }
      return jsonResponse(201, await createPersonalToken(env.DB, auth.user.id, name));
    }

    const tokenMatch = pathname.match(/^\/api\/tokens\/([^/]+)$/);
    if (tokenMatch && method === "DELETE") {
      const auth = await requireAuth(req, env);
      const tokenId = decodeURIComponent(tokenMatch[1]);
      const row = await env.DB.prepare("SELECT * FROM tokens WHERE id = ?").bind(tokenId).first();
      if (!row) throw new WorkerHttpError(404, "NOT_FOUND", "未找到指定令牌");
      if (String(row.user_id) !== auth.user.id) {
        throw new WorkerHttpError(403, "FORBIDDEN", "只能吊销自己的个人令牌");
      }
      await env.DB.prepare("UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
        .bind(new Date().toISOString(), tokenId)
        .run();
      const updated = await env.DB.prepare(
        "SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at FROM tokens WHERE id = ?",
      )
        .bind(tokenId)
        .first();
      return jsonResponse(200, { ok: true, token: mapTokenRow(updated!) });
    }

    // --- GPUs ---
    if (pathname === API_PATHS.gpus && method === "GET") {
      const auth = await requireAuth(req, env);
      return jsonResponse(200, { gpus: await listGpusForViewer(env.DB, auth.user.id) });
    }

    if (pathname === API_PATHS.gpus && (method === "POST" || method === "PUT")) {
      const auth = await requireAuth(req, env);
      const body = await readJsonBody(req);
      const result = await upsertGpuProfile({
        env,
        execCtx,
        auth,
        baseUrl,
        body,
        mode: method === "PUT" ? "upsert" : "create",
      });
      return jsonResponse(result.action === "created" ? 201 : 200, { gpu: result.gpu });
    }

    const gpuMatch = pathname.match(/^\/api\/gpus\/([^/]+)$/);
    if (gpuMatch && (method === "PATCH" || method === "PUT")) {
      const auth = await requireAuth(req, env);
      const gpuId = decodeURIComponent(gpuMatch[1]);
      const body = await readJsonBody(req);
      const result = await upsertGpuProfile({
        env,
        execCtx,
        auth,
        baseUrl,
        body,
        mode: method === "PATCH" ? "patch" : "upsert",
        gpuId,
      });
      return jsonResponse(200, { gpu: result.gpu });
    }

    if (gpuMatch && method === "DELETE") {
      const auth = await requireAuth(req, env);
      const gpuId = decodeURIComponent(gpuMatch[1]);
      const existing = await getGpuById(env.DB, gpuId);
      if (!existing) throw new WorkerHttpError(404, "NOT_FOUND", "未找到该算力档案");
      if (existing.userId !== auth.user.id) {
        throw new WorkerHttpError(403, "FORBIDDEN", "只能删除自己的算力档案");
      }
      await env.DB.prepare("DELETE FROM gpus WHERE id = ?").bind(gpuId).run();
      return jsonResponse(200, { ok: true });
    }

    // --- Quests ---
    if (pathname === API_PATHS.quests && method === "GET") {
      const auth = await requireAuth(req, env);
      const quests = await queryVisibleQuests(env, auth, {
        state: url.searchParams.get("state")?.trim() || undefined,
        q: url.searchParams.get("q")?.trim() || undefined,
        mine: url.searchParams.get("mine")?.trim() || undefined,
        fitGpuId: url.searchParams.get("fitGpuId")?.trim() || undefined,
      });
      return jsonResponse(200, { quests });
    }

    if (pathname === API_PATHS.quests && method === "POST") {
      const auth = await requireAuth(req, env);
      const body = await readJsonBody(req);
      const out = await runWithIdempotency({
        env,
        userId: auth.user.id,
        method,
        path: pathname,
        key: readIdempotencyKey(req),
        execute: async () => {
          const manifest = parseManifestFromBody(body);
          if (!manifest) {
            throw new WorkerHttpError(400, "VALIDATION_ERROR", "请提供 manifest 对象或 relay.yaml 内容");
          }
          return {
            status: 201,
            body: await createDraftQuest(env, auth, baseUrl, {
              manifest,
              pledges: parsePledges(body.pledges),
            }),
          };
        },
      });
      return jsonResponse(
        out.status,
        out.body,
        out.replayed ? { "Idempotency-Replayed": "true" } : undefined,
      );
    }

    const questMatch = pathname.match(/^\/api\/quests\/([^/]+)$/);
    if (questMatch && method === "GET") {
      const auth = await requireAuth(req, env);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = await loadVisibleQuestOrThrow(env, questId, auth);
      const redacted = redactQuestForViewer(quest, { userId: auth.user.id, role: auth.user.role })!;
      const events = await listQuestEvents(env.DB, quest.id);
      const readinessRaw = evaluateReadiness(quest.spec, quest.pledges);
      return jsonResponse(200, {
        quest: redacted,
        events,
        readiness: redacted.redactedForViewer ? { ...readinessRaw, findings: [] } : readinessRaw,
      });
    }

    if (questMatch && method === "PATCH") {
      const auth = await requireAuth(req, env);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = await loadVisibleQuestOrThrow(env, questId, auth);
      const body = await readJsonBody(req);
      const manifest = parseManifestFromBody(body);
      if (!manifest && body.pledges === undefined) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "请提供需要更新的 manifest、yaml 或 pledges");
      }
      const res = await updateDraftQuest(env, auth, baseUrl, questId, {
        manifest,
        pledges: body.pledges !== undefined ? parsePledges(body.pledges, quest.pledges) : undefined,
        expectedVersion: readExpectedVersion(body),
      });
      return jsonResponse(200, res);
    }

    if (questMatch && method === "DELETE") {
      const auth = await requireAuth(req, env);
      const questId = decodeURIComponent(questMatch[1]);
      const quest = await loadVisibleQuestOrThrow(env, questId, auth);
      if (quest.ownerId !== auth.user.id) throw new WorkerHttpError(403, "FORBIDDEN", "只有委托人可以删除草稿");
      if (quest.state !== "draft") {
        throw new WorkerHttpError(409, "INVALID_STATE", "只有草稿可以直接删除，已发布的委托请使用撤下（cancel）");
      }
      await env.DB.prepare("DELETE FROM quests WHERE id = ?").bind(quest.id).run();
      return jsonResponse(200, { ok: true });
    }

    const actionMatch = pathname.match(/^\/api\/quests\/([^/]+)\/([a-z-]+)$/);
    if (actionMatch && method === "POST") {
      const auth = await requireAuth(req, env);
      const questId = decodeURIComponent(actionMatch[1]);
      const actionName = actionMatch[2];
      const body = await readJsonBody(req);
      const idemKey = readIdempotencyKey(req);

      const respondWithIdem = async (fn: () => Promise<{ status: number; body: unknown }>) => {
        const out = await runWithIdempotency({
          env,
          userId: auth.user.id,
          method,
          path: pathname,
          key: idemKey,
          execute: fn,
        });
        return jsonResponse(
          out.status,
          out.body,
          out.replayed ? { "Idempotency-Replayed": "true" } : undefined,
        );
      };

      switch (actionName) {
        case "publish": {
          const existing = await loadVisibleQuestOrThrow(env, questId, auth);
          const pledges =
            body.pledges !== undefined ? parsePledges(body.pledges, existing.pledges) : undefined;
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: { type: "publish", pledges },
            actionLabel: "发布委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
            webhookEvent: "quest_published",
          });
          return jsonResponse(200, payload);
        }

        case "derive":
          return respondWithIdem(async () => ({
            status: 201,
            body: await deriveFollowUpQuest(env, auth, baseUrl, questId, {
              title: readOptionalTrimmedString(body.title),
              goal: readOptionalTrimmedString(body.goal),
              context: readOptionalTrimmedString(body.context),
              commit: readOptionalTrimmedString(body.commit),
              deadline: readOptionalTrimmedString(body.deadline),
              reusesEnv: body.reusesEnv !== undefined ? Boolean(body.reusesEnv) : true,
            }),
          }));

        case "precheck":
          return respondWithIdem(async () => ({
            status: 200,
            body: await submitQuestPrecheck(env, auth, baseUrl, questId, body),
          }));

        case "claim": {
          const quest = await loadVisibleQuestOrThrow(env, questId, auth);
          if (auth.via !== "human") {
            throw new WorkerHttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "接取委托属于承诺类动作，必须由本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "接取委托"),
            );
          }
          const plan = readTrimmedString(body.plan) as ClaimPlan;
          if (!VALID_CLAIM_PLANS.has(plan)) {
            throw new WorkerHttpError(400, "VALIDATION_ERROR", "plan 必须是 immediate、queued、tonight 或 weekend");
          }
          const gpuProfileId = readOptionalTrimmedString(body.gpuProfileId);
          if (gpuProfileId) {
            const gpu = await getGpuById(env.DB, gpuProfileId);
            if (!gpu || gpu.userId !== auth.user.id) {
              throw new WorkerHttpError(400, "VALIDATION_ERROR", "指定的 gpuProfileId 不存在或不属于你");
            }
          }
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: { type: "claim", gpuProfileId, plan, note: readOptionalTrimmedString(body.note) },
            actionLabel: "接取委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return jsonResponse(200, payload);
        }

        case "progress":
          return respondWithIdem(async () => {
            const phase = readTrimmedString(body.phase) as QuestPhase;
            if (!VALID_PHASES.has(phase)) {
              throw new WorkerHttpError(400, "VALIDATION_ERROR", "phase 参数无效");
            }
            const { event: _e, ...payload } = await applyQuestTransition({
              env,
              execCtx,
              auth,
              baseUrl,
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
            return { status: 200, body: payload };
          });

        case "return":
          return respondWithIdem(async () => {
            const category = readTrimmedString(body.category) as ReturnCategory;
            if (!VALID_RETURN_CATEGORIES.has(category)) {
              throw new WorkerHttpError(400, "VALIDATION_ERROR", "category 参数无效");
            }
            const phaseRaw = readOptionalTrimmedString(body.phase);
            if (phaseRaw && !VALID_PHASES.has(phaseRaw as QuestPhase)) {
              throw new WorkerHttpError(400, "VALIDATION_ERROR", "phase 参数无效");
            }
            const { event: _e, ...payload } = await applyQuestTransition({
              env,
              execCtx,
              auth,
              baseUrl,
              questId,
              action: {
                type: "return_to_owner",
                category,
                phase: phaseRaw as QuestPhase | undefined,
                reason: readTrimmedString(body.reason),
                logExcerpt: readOptionalTrimmedString(body.logExcerpt),
              },
              actionLabel: "退回委托人",
              expectedVersion: readExpectedVersion(body),
              webhookEvent: "quest_returned",
            });
            return { status: 200, body: payload };
          });

        case "fix": {
          const quest = await loadVisibleQuestOrThrow(env, questId, auth);
          if (auth.via !== "human") {
            throw new WorkerHttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "确认修复属于承诺类动作，必须由委托人本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "确认已修复并通知重跑"),
            );
          }
          let updatedManifest: RelayManifest | undefined;
          if (typeof body.updatedYaml === "string" && body.updatedYaml.trim()) {
            const parsed = parseRelayYaml(body.updatedYaml);
            if (!parsed.ok) {
              throw new WorkerHttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
                errors: parsed.errors,
              });
            }
            updatedManifest = parsed.manifest;
          } else if (body.updatedManifest !== undefined) {
            updatedManifest = normalizeDraftManifest(body.updatedManifest);
          }
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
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
          return jsonResponse(200, payload);
        }

        case "draft-submission":
          return respondWithIdem(async () => {
            const quest = await loadVisibleQuestOrThrow(env, questId, auth);
            const submission = parseSubmissionDraft(
              body.submission,
              quest.spec.commit,
              quest.spec.deliver.kind,
            );
            const { event: _e, ...payload } = await applyQuestTransition({
              env,
              execCtx,
              auth,
              baseUrl,
              questId,
              action: { type: "draft_submission", submission },
              actionLabel: "保存交付草稿",
              expectedVersion: readExpectedVersion(body),
              successNext: (q, base) => questWebHint(base, q.id, "提交结果"),
            });
            return { status: 200, body: payload };
          });

        case "submit": {
          const quest = await loadVisibleQuestOrThrow(env, questId, auth);
          if (auth.via !== "human") {
            throw new WorkerHttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "正式提交实验结果属于承诺类动作，必须由本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "提交结果"),
            );
          }
          const submission =
            body.submission !== undefined
              ? parseSubmissionDraft(body.submission, quest.spec.commit, quest.spec.deliver.kind)
              : undefined;
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: { type: "submit", submission },
            actionLabel: "提交结果",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
            webhookEvent: "quest_submitted",
          });
          return jsonResponse(200, payload);
        }

        case "review": {
          const quest = await loadVisibleQuestOrThrow(env, questId, auth);
          if (auth.via !== "human") {
            throw new WorkerHttpError(
              403,
              "HUMAN_APPROVAL_REQUIRED",
              "验收评审属于承诺类动作，必须由委托人本人在网页端点击确认",
              undefined,
              questWebHint(baseUrl, quest.id, "验收评审"),
            );
          }
          const decision = readTrimmedString(body.decision);
          if (decision !== "accept" && decision !== "request_changes") {
            throw new WorkerHttpError(400, "VALIDATION_ERROR", "decision 必须是 accept 或 request_changes");
          }
          const action: QuestTransitionAction =
            decision === "accept"
              ? { type: "accept", note: readOptionalTrimmedString(body.note) }
              : { type: "request_changes", reason: readTrimmedString(body.reason) || readTrimmedString(body.note) };
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action,
            actionLabel: decision === "accept" ? "确认验收结案" : "要求补充结果",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return jsonResponse(200, payload);
        }

        case "release": {
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: { type: "release", reason: readTrimmedString(body.reason) },
            actionLabel: "释放委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return jsonResponse(200, payload);
        }

        case "cancel": {
          const { event: _e, ...payload } = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: { type: "cancel", reason: readOptionalTrimmedString(body.reason) },
            actionLabel: "撤下委托",
            humanOnly: true,
            expectedVersion: readExpectedVersion(body),
          });
          return jsonResponse(200, payload);
        }

        case "comment":
          return respondWithIdem(async () => ({
            status: 201,
            body: await addQuestComment(env, auth, questId, readTrimmedString(body.body)),
          }));
      }
    }

    // --- Webhooks ---
    if (pathname === API_PATHS.webhooks && method === "GET") {
      const auth = await requireAuth(req, env);
      return jsonResponse(200, { webhooks: await listWebhooksForUser(env.DB, auth.user.id) });
    }

    if (pathname === API_PATHS.webhooks && method === "POST") {
      const auth = await requireAuth(req, env);
      const body = await readJsonBody(req);
      const name = readTrimmedString(body.name);
      if (!name || name.length > 60) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "Webhook 名称须为 1–60 个字符");
      }
      const provider = readTrimmedString(body.provider) as WebhookProvider;
      if (!VALID_WEBHOOK_PROVIDERS.has(provider)) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "provider 必须是 feishu 或 generic");
      }
      const urlCheck = validateWebhookUrl(body.url, env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1");
      if (!urlCheck.ok) throw new WorkerHttpError(400, "VALIDATION_ERROR", urlCheck.message);
      if (!Array.isArray(body.events) || body.events.length === 0) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "请至少订阅 1 个 Webhook 事件");
      }
      const events = [...new Set(body.events)].filter(
        (e): e is WebhookEventType =>
          typeof e === "string" && VALID_WEBHOOK_EVENTS.has(e as WebhookEventType),
      );
      if (events.length !== new Set(body.events).size) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "包含不支持的 Webhook 事件类型");
      }
      const id = `wh_${randomHex(8)}`;
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO webhooks (
          id, user_id, name, provider, url, secret, events_json, enabled,
          last_triggered_at, last_status_code, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
        .bind(
          id,
          auth.user.id,
          name,
          provider,
          urlCheck.url,
          readOptionalTrimmedString(body.secret) ?? null,
          JSON.stringify(events),
          body.enabled !== undefined ? (body.enabled ? 1 : 0) : 1,
          nowIso,
          nowIso,
        )
        .run();
      return jsonResponse(201, { webhook: (await getWebhookRecordById(env.DB, id))!.config });
    }

    const whTestMatch = pathname.match(/^\/api\/webhooks\/([^/]+)\/test$/);
    if (whTestMatch && method === "POST") {
      const auth = await requireAuth(req, env);
      const id = decodeURIComponent(whTestMatch[1]);
      const record = await getWebhookRecordById(env.DB, id);
      if (!record) throw new WorkerHttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      if (record.config.userId !== auth.user.id) {
        throw new WorkerHttpError(403, "FORBIDDEN", "只能测试自己配置的 Webhook");
      }
      return jsonResponse(200, await sendTestWebhook(env.DB, env, record, baseUrl));
    }

    const whMatch = pathname.match(/^\/api\/webhooks\/([^/]+)$/);
    if (whMatch && method === "PATCH") {
      const auth = await requireAuth(req, env);
      const id = decodeURIComponent(whMatch[1]);
      const existing = await getWebhookRecordById(env.DB, id);
      if (!existing) throw new WorkerHttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      if (existing.config.userId !== auth.user.id) {
        throw new WorkerHttpError(403, "FORBIDDEN", "只能修改自己配置的 Webhook");
      }
      const body = await readJsonBody(req);
      const name = body.name !== undefined ? readTrimmedString(body.name) : existing.config.name;
      if (!name || name.length > 60) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "Webhook 名称须为 1–60 个字符");
      }
      const provider =
        body.provider !== undefined
          ? (readTrimmedString(body.provider) as WebhookProvider)
          : existing.config.provider;
      if (!VALID_WEBHOOK_PROVIDERS.has(provider)) {
        throw new WorkerHttpError(400, "VALIDATION_ERROR", "provider 必须是 feishu 或 generic");
      }
      let nextUrl = existing.config.url;
      if (body.url !== undefined) {
        const check = validateWebhookUrl(body.url, env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1");
        if (!check.ok) throw new WorkerHttpError(400, "VALIDATION_ERROR", check.message);
        nextUrl = check.url;
      }
      let events = existing.config.events;
      if (body.events !== undefined) {
        if (!Array.isArray(body.events) || body.events.length === 0) {
          throw new WorkerHttpError(400, "VALIDATION_ERROR", "请至少订阅 1 个 Webhook 事件");
        }
        events = [...new Set(body.events)].filter(
          (e): e is WebhookEventType =>
            typeof e === "string" && VALID_WEBHOOK_EVENTS.has(e as WebhookEventType),
        );
      }
      const secret =
        body.secret === undefined
          ? existing.secret
          : typeof body.secret === "string" && body.secret.trim()
            ? body.secret.trim()
            : null;
      const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.config.enabled;

      await env.DB.prepare(
        "UPDATE webhooks SET name = ?, provider = ?, url = ?, secret = ?, events_json = ?, enabled = ?, updated_at = ? WHERE id = ?",
      )
        .bind(name, provider, nextUrl, secret, JSON.stringify(events), enabled ? 1 : 0, new Date().toISOString(), id)
        .run();
      return jsonResponse(200, { webhook: (await getWebhookRecordById(env.DB, id))!.config });
    }

    if (whMatch && method === "DELETE") {
      const auth = await requireAuth(req, env);
      const id = decodeURIComponent(whMatch[1]);
      const existing = await getWebhookRecordById(env.DB, id);
      if (!existing) throw new WorkerHttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
      if (existing.config.userId !== auth.user.id) {
        throw new WorkerHttpError(403, "FORBIDDEN", "只能删除自己配置的 Webhook");
      }
      await env.DB.prepare("DELETE FROM webhooks WHERE id = ?").bind(id).run();
      return jsonResponse(200, { ok: true });
    }

    return errorResponse(404, "NOT_FOUND", `未知 API 路径：${method} ${pathname}`);
  } catch (err) {
    if (err instanceof WorkerHttpError) {
      return errorResponse(err.status, err.code, err.message, {
        details: err.details,
        next: err.next,
      });
    }
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(500, "INTERNAL_ERROR", `服务端内部错误：${message}`);
  }
}
