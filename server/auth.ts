import crypto from "node:crypto";
import type http from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { ActorVia, PersonalToken, User } from "../shared";
import { mapTokenRow, mapUserRow } from "./db";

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

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function bytesToHex(bytes: Uint8Array): string {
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

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(new ArrayBuffer(16));
  globalThis.crypto.getRandomValues(salt);
  const derived = await pbkdf2Derive(password, salt, PBKDF2_ITERATIONS, PBKDF2_HASH_BYTES);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");

  // Portable Web Crypto PBKDF2-SHA256 format (Node 24+ & Cloudflare Workers)
  if (parts.length === 4 && parts[0] === "pbkdf2") {
    const iterations = Number(parts[1]);
    const salt = hexToBytes(parts[2]);
    const expected = hexToBytes(parts[3]);
    if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000 || !salt || !expected) {
      return false;
    }
    const derived = await pbkdf2Derive(password, salt, iterations, expected.length);
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  // Legacy Node scrypt format (backward compatibility with existing local SQLite DBs)
  if (parts.length === 3 && parts[0] === "scrypt") {
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return false;
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const derivedBuf = await scryptAsync(password, salt, expectedBuf.length);
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  }

  return false;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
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

export function buildSessionCookie(rawToken: string, secure: boolean = false): string {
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

export function buildClearSessionCookie(secure: boolean = false): string {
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

export function isSecureRequest(req: http.IncomingMessage): boolean {
  if (process.env.RELAY_SECURE_COOKIE === "1") return true;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (typeof forwardedProto === "string" && forwardedProto.split(",")[0].trim() === "https") {
    return true;
  }
  return false;
}

export function createSession(
  db: DatabaseSync,
  userId: string,
  nowMs: number = Date.now(),
): { sessionId: string; rawToken: string; expiresAt: string } {
  const sessionId = `ses_${crypto.randomBytes(12).toString("hex")}`;
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();

  db.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sessionId, tokenHash, userId, expiresAt, createdAt);

  return { sessionId, rawToken, expiresAt };
}

export function deleteSessionByCookie(db: DatabaseSync, req: http.IncomingMessage): void {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return;
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256Hex(raw));
}

export function createPersonalToken(
  db: DatabaseSync,
  userId: string,
  name: string,
  nowIso: string = new Date().toISOString(),
): { token: PersonalToken; rawToken: string } {
  const id = `tok_${crypto.randomBytes(10).toString("hex")}`;
  const rawToken = `lr_${crypto.randomBytes(24).toString("base64url")}`;
  const prefix = rawToken.slice(0, 10);
  const tokenHash = sha256Hex(rawToken);

  db.prepare(
    `INSERT INTO tokens (id, user_id, name, prefix, token_hash, last_used_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(id, userId, name.trim(), prefix, tokenHash, nowIso);

  const row = db
    .prepare(
      `SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at
       FROM tokens WHERE id = ?`,
    )
    .get(id) as Record<string, unknown>;

  return { token: mapTokenRow(row), rawToken };
}

export function resolveBearerToken(
  authHeader: string | undefined,
  db: DatabaseSync,
): AuthContext | null {
  if (typeof authHeader !== "string" || !/^Bearer\s+/i.test(authHeader)) {
    return null;
  }
  const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!rawToken) return null;

  const tokenHash = sha256Hex(rawToken);
  const row = db
    .prepare(
      `SELECT t.id AS token_id, u.id, u.username, u.display_name, u.role, u.title, u.created_at
       FROM tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
    )
    .get(tokenHash) as Record<string, unknown> | undefined;
  if (!row) return null;

  const tokenId = String(row.token_id);
  db.prepare("UPDATE tokens SET last_used_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    tokenId,
  );

  return {
    user: mapUserRow(row),
    via: "agent",
    tokenId,
  };
}

export function resolveAuth(req: http.IncomingMessage, db: DatabaseSync): AuthContext | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && /^Bearer\s+/i.test(authHeader)) {
    return resolveBearerToken(authHeader, db);
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (!sessionToken) return null;

  const sessionHash = sha256Hex(sessionToken);
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at,
              u.id, u.username, u.display_name, u.role, u.title, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(sessionHash) as Record<string, unknown> | undefined;

  if (!row) return null;

  const sessionId = String(row.session_id);
  const expiresAt = String(row.expires_at);
  const nowIso = new Date().toISOString();
  if (expiresAt <= nowIso) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return null;
  }

  return {
    user: mapUserRow(row),
    via: "human",
    sessionId,
  };
}
