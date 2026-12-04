import { getDb } from "@/db";
import {
  IdentityError, randomSecret, hashCredential, readSessionToken, sessionExpiry, userFromSession,
  SESSION_LOOKUP_SQL, RATE_LIMIT_SQL, type StoredSessionIdentity,
} from "./identity";
import type { UserIdentity } from "./task-domain";

export async function optionalIdentity(request: Request): Promise<UserIdentity | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  const now = Date.now();
  const row = await getDb().$client.prepare(SESSION_LOOKUP_SQL).bind(await hashCredential(token, "session"), now).first<StoredSessionIdentity>();
  return userFromSession(row, now);
}

async function cleanExpired(now: number) {
  const db = getDb().$client;
  await db.batch([
    db.prepare("DELETE FROM identity_sessions WHERE token_hash IN (SELECT token_hash FROM identity_sessions WHERE expires_at <= ? LIMIT 100)").bind(now),
    db.prepare("DELETE FROM identity_rate_limits WHERE key IN (SELECT key FROM identity_rate_limits WHERE reset_at <= ? LIMIT 100)").bind(now - 86_400_000),
  ]);
}

export async function createIdentity(displayName: string): Promise<{ user: UserIdentity; recoveryCode: string; sessionToken: string }> {
  const now = Date.now();
  const user: UserIdentity = { userId: `lr_${crypto.randomUUID()}`, displayName };
  const recoveryCode = `lr_${randomSecret()}`;
  const sessionToken = randomSecret();
  const [recoveryHash, sessionHash] = await Promise.all([hashCredential(recoveryCode, "recovery"), hashCredential(sessionToken, "session")]);
  const db = getDb().$client;
  await cleanExpired(now);
  await db.batch([
    db.prepare("INSERT INTO identities (id, display_name, recovery_hash, created_at) VALUES (?, ?, ?, ?)").bind(user.userId, displayName, recoveryHash, now),
    db.prepare("INSERT INTO identity_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(sessionHash, user.userId, now, sessionExpiry(now)),
  ]);
  return { user, recoveryCode, sessionToken };
}

export async function restoreIdentity(recoveryCode: string): Promise<{ user: UserIdentity; sessionToken: string }> {
  const now = Date.now();
  const db = getDb().$client;
  const user = await db.prepare("SELECT id AS userId, display_name AS displayName FROM identities WHERE recovery_hash = ? LIMIT 1")
    .bind(await hashCredential(recoveryCode, "recovery")).first<UserIdentity>();
  if (!user) throw new IdentityError("恢复码无效，请检查后重试。", 401);
  const sessionToken = randomSecret();
  const sessionHash = await hashCredential(sessionToken, "session");
  await cleanExpired(now);
  await db.prepare("INSERT INTO identity_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(sessionHash, user.userId, now, sessionExpiry(now)).run();
  return { user, sessionToken };
}

export async function revokeIdentitySession(request: Request): Promise<void> {
  const token = readSessionToken(request);
  if (!token) return;
  await getDb().$client.prepare("DELETE FROM identity_sessions WHERE token_hash = ?").bind(await hashCredential(token, "session")).run();
}

async function enforceLimit(key: string, limit: number, windowMs: number): Promise<void> {
  const now = Date.now();
  const result = await getDb().$client.prepare(RATE_LIMIT_SQL).bind(key, now + windowMs, now, now).first<{ count: number; resetAt: number }>();
  if (!result || result.count > limit) throw new IdentityError("操作过于频繁，请稍后再试。", 429);
}

export async function limitIdentityAttempt(request: Request, action: "create" | "restore") {
  // Cloudflare supplies CF-Connecting-IP at the trusted edge. Never use an
  // arbitrary X-Forwarded-For value. Missing edge metadata gets a shared bucket.
  const address = request.headers.get("cf-connecting-ip");
  const edgeAddress = address && /^[a-fA-F0-9:.]{3,64}$/.test(address) ? address : null;
  const key = edgeAddress ? await hashCredential(edgeAddress, "rate") : "shared";
  const limit = action === "create" ? (edgeAddress ? 10 : 100) : (edgeAddress ? 30 : 300);
  await enforceLimit(`identity:${action}:${key}`, limit, action === "create" ? 3_600_000 : 900_000);
}

export async function limitTaskMutation(user: UserIdentity, action: "create" | "action") {
  await enforceLimit(`task:${action}:${user.userId}`, action === "create" ? 10 : 60, action === "create" ? 3_600_000 : 60_000);
}
