/** Standalone identity primitives. Only random credentials identify a visitor;
 * nicknames and platform-provided headers are never authentication factors. */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_COOKIE = "__Host-lr_session";
export const LOCAL_SESSION_COOKIE = "lr_session";

export class IdentityError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.name = "IdentityError"; this.status = status; }
}

export function validateDisplayName(value: unknown): string {
  if (typeof value !== "string") throw new IdentityError("请填写昵称。");
  const name = value.trim();
  if (!name || Array.from(name).length > 40 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(name)) {
    throw new IdentityError("昵称需为 1–40 个字符，且不能包含控制字符。");
  }
  return name;
}

export function validateRecoveryCode(value: unknown): string {
  if (typeof value !== "string" || value.length > 128 || !/^lr_[a-f0-9]{64}$/.test(value.trim())) throw new IdentityError("恢复码格式不正确。", 400);
  return value.trim();
}

export function randomSecret(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashCredential(value: string, purpose: "session" | "recovery" | "rate"): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`lab-relay:${purpose}:${value}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cookieName(request: Request): string {
  return new URL(request.url).protocol === "https:" ? SESSION_COOKIE : LOCAL_SESSION_COOKIE;
}

export function readSessionToken(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header || header.length > 8192) return null;
  const name = cookieName(request);
  const matches = header.split(";").map((entry) => entry.trim()).filter((entry) => entry.startsWith(`${name}=`));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

export function sessionCookie(request: Request, token: string, clear = false): string {
  const secure = new URL(request.url).protocol === "https:";
  return `${cookieName(request)}=${clear ? "" : token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : SESSION_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

export function sessionExpiry(now = Date.now()): number { return now + SESSION_MAX_AGE_SECONDS * 1000; }
export function sessionIsValid(expiresAt: number, now = Date.now()): boolean { return Number.isFinite(expiresAt) && expiresAt > now; }

export type StoredSessionIdentity = { userId: string; displayName: string; expiresAt: number };
export function userFromSession(session: StoredSessionIdentity | null, now = Date.now()): { userId: string; displayName: string } | null {
  return session && sessionIsValid(session.expiresAt, now) ? { userId: session.userId, displayName: session.displayName } : null;
}

// Parameterized SQL shared by the runtime and SQLite regression tests.
export const SESSION_LOOKUP_SQL = `SELECT i.id AS userId, i.display_name AS displayName, s.expires_at AS expiresAt FROM identity_sessions s INNER JOIN identities i ON i.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1`;
export const RATE_LIMIT_SQL = `INSERT INTO identity_rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END, reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END RETURNING count, reset_at AS resetAt`;
