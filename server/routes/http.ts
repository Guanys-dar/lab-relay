import type http from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  normalizeDatasetId,
  type ApiErrorCode,
  type ApiErrorResponse,
} from "../../shared";
import { resolveAuth, SESSION_COOKIE_NAME, parseCookies, type AuthContext } from "../auth";
import { getIdempotencyRecord, saveIdempotencyRecord } from "../db";
import type { SseHub } from "../sse";
import type { WebhookDispatchOptions } from "../webhooks";

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type JsonRecord = Record<string, unknown>;

export interface RateLimitConfig {
  windowMs: number;
  maxAttempts: number;
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  readonly windowMs: number;
  readonly maxAttempts: number;

  constructor(config: RateLimitConfig = { windowMs: 15 * 60 * 1000, maxAttempts: 20 }) {
    this.windowMs = Math.max(100, config.windowMs);
    this.maxAttempts = Math.max(1, config.maxAttempts);
  }

  consume(key: string, nowMs: number = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = nowMs - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (list.length >= this.maxAttempts) {
      const oldest = list[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      this.hits.set(key, list);
      return { allowed: false, retryAfterSec };
    }
    list.push(nowMs);
    this.hits.set(key, list);
    if (this.hits.size > 1000) {
      for (const [k, v] of this.hits) {
        if (v.length === 0 || v[v.length - 1] <= cutoff) {
          this.hits.delete(k);
        }
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}

export interface RouteContext {
  db: DatabaseSync;
  sse: SseHub;
  rateLimiter: SlidingWindowRateLimiter;
  publicUrl?: string;
  agentDir: string;
  webhookOptions: WebhookDispatchOptions;
  startedAtMs: number;
  version: string;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
    public readonly next?: string,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sendJson(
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

export function sendError(
  res: http.ServerResponse,
  status: number,
  code: ApiErrorCode,
  message: string,
  opts?: { details?: unknown; next?: string; headers?: Record<string, string> },
): void {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(opts?.details !== undefined ? { details: opts.details } : {}),
      ...(opts?.next ? { next: opts.next } : {}),
    },
  };
  sendJson(res, status, body, opts?.headers);
}

export async function readRawBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, "VALIDATION_ERROR", "请求体过大（上限 2MB）");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readJsonBody(req: http.IncomingMessage): Promise<JsonRecord> {
  const text = (await readRawBody(req)).trim();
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

export function getBaseUrl(req: http.IncomingMessage, ctx: RouteContext): string {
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

export function getClientIp(req: http.IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

export function questWebUrl(baseUrl: string, questId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/q/${encodeURIComponent(questId)}`;
}

export function questWebHint(baseUrl: string, questId: string, actionLabel: string): string {
  return `请本人在网页端打开 /q/${questId}（${questWebUrl(baseUrl, questId)}）点击确认「${actionLabel}」`;
}

export function requireAuth(req: http.IncomingMessage, db: DatabaseSync): AuthContext {
  const auth = resolveAuth(req, db);
  if (!auth) {
    throw new HttpError(401, "UNAUTHORIZED", "请先登录或提供有效的个人 Agent Token");
  }
  return auth;
}

export function requireAdmin(auth: AuthContext): void {
  if (auth.user.role !== "admin") {
    throw new HttpError(403, "FORBIDDEN", "仅管理员可执行此操作");
  }
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

/**
 * Origin / Sec-Fetch-Site CSRF guard for cookie-authenticated mutations.
 * Bearer-authenticated requests are immune to browser CSRF and bypass this check.
 */
export function assertCsrfSafe(req: http.IncomingMessage, ctx: RouteContext): void {
  const method = (req.method ?? "GET").toUpperCase();
  if (!MUTATING_METHODS.has(method)) return;

  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && /^Bearer\s+/i.test(authHeader)) {
    return;
  }

  // Only guard requests carrying a session cookie (or with explicit cross-site headers)
  const cookies = parseCookies(req.headers.cookie);
  const hasSessionCookie = Boolean(cookies[SESSION_COOKIE_NAME]);
  const secFetchSite =
    typeof req.headers["sec-fetch-site"] === "string"
      ? req.headers["sec-fetch-site"].trim().toLowerCase()
      : "";
  const originHeader =
    typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";

  if (!hasSessionCookie && !originHeader && !secFetchSite) {
    return;
  }

  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    throw new HttpError(403, "FORBIDDEN", "跨站写请求已被 CSRF 安全策略拦截（Sec-Fetch-Site）");
  }

  if (!originHeader) return;

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    throw new HttpError(403, "FORBIDDEN", "非法 Origin 请求头，已被 CSRF 安全策略拦截");
  }

  const hostHeader = req.headers["x-forwarded-host"] ?? req.headers.host;
  const expectedHost =
    typeof hostHeader === "string" ? hostHeader.split(",")[0].trim().toLowerCase() : "";
  if (expectedHost && originUrl.host.toLowerCase() === expectedHost) {
    return;
  }

  if (ctx.publicUrl) {
    try {
      if (originUrl.origin === new URL(ctx.publicUrl).origin) return;
    } catch {
      // ignore invalid publicUrl
    }
  }

  const allowedOrigins = (process.env.RELAY_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedOrigins.includes(originUrl.origin)) {
    return;
  }

  // Allow Vite local dev proxy (127.0.0.1:5173 -> 127.0.0.1:8787) only when Sec-Fetch-Site is same-origin
  const expectedHostname = expectedHost.replace(/:\d+$/, "");
  if (
    secFetchSite === "same-origin" &&
    isLoopbackHost(originUrl.hostname) &&
    isLoopbackHost(expectedHostname)
  ) {
    return;
  }

  throw new HttpError(403, "FORBIDDEN", "跨源写请求已被 CSRF 安全策略拦截（Origin 不匹配）");
}

export function enforceAuthRateLimit(
  req: http.IncomingMessage,
  ctx: RouteContext,
  bucket: string,
): void {
  const key = `${bucket}:${getClientIp(req)}`;
  const check = ctx.rateLimiter.consume(key);
  if (!check.allowed) {
    throw new HttpError(
      429,
      "FORBIDDEN",
      `认证尝试过于频繁，请在 ${check.retryAfterSec} 秒后重试`,
      { retryAfterSec: check.retryAfterSec },
      undefined,
      { "Retry-After": String(check.retryAfterSec) },
    );
  }
}

export function readIdempotencyKey(
  req: http.IncomingMessage,
  explicitKey?: unknown,
): string | null {
  const raw =
    typeof explicitKey === "string" && explicitKey.trim()
      ? explicitKey.trim()
      : typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"].trim()
        : "";
  if (!raw) return null;
  if (raw.length > 128) {
    throw new HttpError(400, "VALIDATION_ERROR", "Idempotency-Key 长度不能超过 128 字符");
  }
  return raw;
}

export async function runWithIdempotency<T>(opts: {
  db: DatabaseSync;
  userId: string;
  method: string;
  path: string;
  key: string | null;
  execute: () => Promise<{ status: number; body: T }> | { status: number; body: T };
}): Promise<{ status: number; body: T; replayed: boolean }> {
  if (!opts.key) {
    const out = await opts.execute();
    return { ...out, replayed: false };
  }

  const scopeKey = `${opts.userId}:${opts.method.toUpperCase()}:${opts.path}:${opts.key}`;
  const cached = getIdempotencyRecord(opts.db, scopeKey);
  if (cached) {
    return {
      status: cached.statusCode,
      body: JSON.parse(cached.responseJson) as T,
      replayed: true,
    };
  }

  const out = await opts.execute();
  if (out.status >= 200 && out.status < 300) {
    saveIdempotencyRecord(opts.db, {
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

export function readTrimmedString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

export function readOptionalTrimmedString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const s = val.trim();
  return s.length > 0 ? s : undefined;
}

export function readFiniteNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  return undefined;
}

export function readExpectedVersion(body: JsonRecord): number | undefined {
  const raw = body.expectedVersion ?? body.version;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new HttpError(400, "VALIDATION_ERROR", "version / expectedVersion 必须是正整数");
  }
  return raw;
}

export function normalizeDatasetList(raw: unknown): string[] {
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

export function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed");
}
