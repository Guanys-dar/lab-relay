import type { ActorVia, PersonalToken, User } from "../shared";
import { mapTokenRow, mapUserRow } from "./db";
import type { D1Database, WorkerEnv } from "./env";

export const SESSION_COOKIE_NAME = "lr_session";
const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_HASH_BYTES = 32;

export interface AuthContext {
  user: User;
  via: ActorVia;
  sessionId?: string;
  tokenId?: string;
}

export function randomHex(byteLen: number): string {
  const bytes = new Uint8Array(new ArrayBuffer(byteLen));
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function randomBase64Url(byteLen: number): string {
  const bytes = new Uint8Array(new ArrayBuffer(byteLen));
  globalThis.crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return bytesToHex(new Uint8Array(digest));
}

async function pbkdf2Derive(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  byteLen: number,
): Promise<Uint8Array> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    byteLen * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(new ArrayBuffer(16));
  globalThis.crypto.getRandomValues(salt);
  const derived = await pbkdf2Derive(password, salt, PBKDF2_ITERATIONS, PBKDF2_HASH_BYTES);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (
    !Number.isInteger(iterations) ||
    iterations < 10_000 ||
    iterations > 100_000 ||
    !salt ||
    !expected
  ) {
    return false;
  }
  const derived = await pbkdf2Derive(password, salt, iterations, expected.length);
  return timingSafeEqualBytes(derived, expected);
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isSecureRequest(req: Request, env: WorkerEnv): boolean {
  if (env.RELAY_SECURE_COOKIE === "1") return true;
  if (req.url.startsWith("https://")) return true;
  const fwd = req.headers.get("x-forwarded-proto");
  return Boolean(fwd && fwd.split(",")[0].trim() === "https");
}

export function buildSessionCookie(rawToken: string, secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildClearSessionCookie(secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export async function createSession(
  db: D1Database,
  userId: string,
): Promise<{ sessionId: string; rawToken: string; expiresAt: string }> {
  const sessionId = `ses_${randomHex(12)}`;
  const rawToken = randomBase64Url(32);
  const tokenHash = await sha256Hex(rawToken);
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare(
      "INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(sessionId, tokenHash, userId, expiresAt, createdAt)
    .run();

  return { sessionId, rawToken, expiresAt };
}

export async function deleteSessionByCookie(db: D1Database, req: Request): Promise<void> {
  const cookies = parseCookies(req.headers.get("cookie"));
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return;
  await db
    .prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(await sha256Hex(raw))
    .run();
}

export async function createPersonalToken(
  db: D1Database,
  userId: string,
  name: string,
): Promise<{ token: PersonalToken; rawToken: string }> {
  const id = `tok_${randomHex(10)}`;
  const rawToken = `lr_${randomBase64Url(24)}`;
  const prefix = rawToken.slice(0, 10);
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO tokens (id, user_id, name, prefix, token_hash, last_used_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
    )
    .bind(id, userId, name.trim(), prefix, tokenHash, nowIso)
    .run();

  const row = await db
    .prepare(
      "SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at FROM tokens WHERE id = ?",
    )
    .bind(id)
    .first();

  return { token: mapTokenRow(row!), rawToken };
}

export async function resolveBearerToken(
  authHeader: string | null,
  db: D1Database,
): Promise<AuthContext | null> {
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) return null;
  const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!rawToken) return null;

  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT t.id AS token_id, u.id, u.username, u.display_name, u.role, u.title, u.created_at
       FROM tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
    )
    .bind(tokenHash)
    .first();

  if (!row) return null;

  const tokenId = String(row.token_id);
  await db
    .prepare("UPDATE tokens SET last_used_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), tokenId)
    .run();

  return { user: mapUserRow(row), via: "agent", tokenId };
}

export async function resolveAuth(req: Request, db: D1Database): Promise<AuthContext | null> {
  const authHeader = req.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return resolveBearerToken(authHeader, db);
  }

  const cookies = parseCookies(req.headers.get("cookie"));
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (!sessionToken) return null;

  const sessionHash = await sha256Hex(sessionToken);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at,
              u.id, u.username, u.display_name, u.role, u.title, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .bind(sessionHash)
    .first();

  if (!row) return null;

  const sessionId = String(row.session_id);
  const expiresAt = String(row.expires_at);
  if (expiresAt <= new Date().toISOString()) {
    await db.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
    return null;
  }

  return { user: mapUserRow(row), via: "human", sessionId };
}
