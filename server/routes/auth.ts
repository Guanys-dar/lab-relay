import crypto from "node:crypto";
import type http from "node:http";
import { API_PATHS, type UserRole } from "../../shared";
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
} from "../auth";
import {
  getInviteByCode,
  getUserById,
  getUserCount,
  getUserRowByUsername,
  listInvites,
  listTokensForUser,
  listUsers,
  mapTokenRow,
  withTransaction,
} from "../db";
import {
  enforceAuthRateLimit,
  HttpError,
  isUniqueConstraintError,
  readFiniteNumber,
  readJsonBody,
  readOptionalTrimmedString,
  readTrimmedString,
  requireAdmin,
  requireAuth,
  sendJson,
  type RouteContext,
} from "./http";

const USERNAME_RE = /^[a-zA-Z0-9._-]{2,32}$/;

function validateCredentials(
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
    throw new HttpError(400, "VALIDATION_ERROR", "用户名须为 2–32 位字母、数字或 . _ - 字符");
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

export async function handleAuthRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  ctx: RouteContext,
): Promise<boolean> {
  const { db } = ctx;

  if (pathname === API_PATHS.authMe && method === "GET") {
    const auth = resolveAuth(req, db);
    sendJson(res, 200, {
      user: auth?.user ?? null,
      needsBootstrap: getUserCount(db) === 0,
    });
    return true;
  }

  if (pathname === API_PATHS.authBootstrap && method === "POST") {
    enforceAuthRateLimit(req, ctx, "bootstrap");
    const body = await readJsonBody(req);
    const { username, displayName, password, title } = validateCredentials(
      body.username,
      body.displayName,
      body.password,
      body.title,
    );

    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const nowIso = new Date().toISOString();
    const passwordHash = await hashPassword(password);

    const { user, rawToken } = withTransaction(db, () => {
      if (getUserCount(db) > 0) {
        throw new HttpError(409, "CONFLICT", "系统已完成初始化，请凭邀请码注册或直接登录");
      }
      db.prepare(
        `INSERT INTO users (id, username, display_name, role, title, password_hash, created_at)
         VALUES (?, ?, ?, 'admin', ?, ?, ?)`,
      ).run(userId, username, displayName, title ?? null, passwordHash, nowIso);

      const session = createSession(db, userId);
      return { user: getUserById(db, userId)!, rawToken: session.rawToken };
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
    enforceAuthRateLimit(req, ctx, "register");
    const body = await readJsonBody(req);
    const inviteCode = readTrimmedString(body.inviteCode);
    if (!inviteCode) {
      throw new HttpError(400, "VALIDATION_ERROR", "私密模式注册必须提供有效邀请码");
    }
    const { username, displayName, password, title } = validateCredentials(
      body.username,
      body.displayName,
      body.password,
      body.title,
    );

    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const nowIso = new Date().toISOString();
    const passwordHash = await hashPassword(password);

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
    enforceAuthRateLimit(req, ctx, "login");
    const body = await readJsonBody(req);
    const username = readTrimmedString(body.username);
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || !password) {
      throw new HttpError(400, "VALIDATION_ERROR", "请输入用户名与密码");
    }

    const row = getUserRowByUsername(db, username);
    if (!row || !(await verifyPassword(password, row.password_hash))) {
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

  // --- Invites (Admin Only) ---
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

    sendJson(res, 201, { invite: getInviteByCode(db, code)! });
    return true;
  }

  const inviteMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
  if (inviteMatch && method === "DELETE") {
    const auth = requireAuth(req, db);
    requireAdmin(auth);
    const code = decodeURIComponent(inviteMatch[1]);
    const existing = getInviteByCode(db, code);
    if (!existing) throw new HttpError(404, "NOT_FOUND", "邀请码不存在");
    if (existing.usedBy !== null) {
      throw new HttpError(409, "CONFLICT", "已使用的邀请码无法撤销");
    }
    db.prepare("DELETE FROM invites WHERE code = ?").run(code);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- Personal Agent Tokens ---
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
    sendJson(res, 201, createPersonalToken(db, auth.user.id, name));
    return true;
  }

  const tokenMatch = pathname.match(/^\/api\/tokens\/([^/]+)$/);
  if (tokenMatch && method === "DELETE") {
    const auth = requireAuth(req, db);
    const tokenId = decodeURIComponent(tokenMatch[1]);
    const row = db.prepare("SELECT * FROM tokens WHERE id = ?").get(tokenId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new HttpError(404, "NOT_FOUND", "未找到指定令牌");
    if (String(row.user_id) !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能吊销自己的个人令牌");
    }
    db.prepare("UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(
      new Date().toISOString(),
      tokenId,
    );
    const updated = db
      .prepare(
        "SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at FROM tokens WHERE id = ?",
      )
      .get(tokenId) as Record<string, unknown>;
    sendJson(res, 200, { ok: true, token: mapTokenRow(updated) });
    return true;
  }

  return false;
}
