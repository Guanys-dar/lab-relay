import crypto from "node:crypto";
import type http from "node:http";
import {
  API_PATHS,
  type WebhookEventType,
  type WebhookProvider,
} from "../../shared";
import { getWebhookRecordById, listWebhooksForUser } from "../db";
import { sendTestWebhook, validateWebhookUrl } from "../webhooks";
import {
  getBaseUrl,
  HttpError,
  readJsonBody,
  readOptionalTrimmedString,
  readTrimmedString,
  requireAuth,
  sendJson,
  type RouteContext,
} from "./http";

const VALID_WEBHOOK_PROVIDERS = new Set<WebhookProvider>(["feishu", "generic"]);
const VALID_WEBHOOK_EVENTS = new Set<WebhookEventType>([
  "quest_published",
  "quest_returned",
  "quest_submitted",
  "gpu_idle",
]);

function validateEvents(raw: unknown): WebhookEventType[] {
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

function assertWebhookUrl(raw: unknown, ctx: RouteContext): string {
  const allowPrivate =
    ctx.webhookOptions.allowPrivate ?? process.env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1";
  const check = validateWebhookUrl(raw, allowPrivate);
  if (!check.ok) {
    throw new HttpError(400, "VALIDATION_ERROR", check.message);
  }
  return check.url;
}

export async function handleWebhookRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  ctx: RouteContext,
): Promise<boolean> {
  const { db } = ctx;
  const baseUrl = getBaseUrl(req, ctx);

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
    const webhookUrl = assertWebhookUrl(body.url, ctx);
    const events = validateEvents(body.events);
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

    sendJson(res, 201, { webhook: getWebhookRecordById(db, id)!.config });
    return true;
  }

  const testMatch = pathname.match(/^\/api\/webhooks\/([^/]+)\/test$/);
  if (testMatch && method === "POST") {
    const auth = requireAuth(req, db);
    const id = decodeURIComponent(testMatch[1]);
    const record = getWebhookRecordById(db, id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
    if (record.config.userId !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能测试自己配置的 Webhook");
    }
    const result = await sendTestWebhook(db, record, baseUrl, ctx.webhookOptions);
    sendJson(res, 200, result);
    return true;
  }

  const webhookMatch = pathname.match(/^\/api\/webhooks\/([^/]+)$/);
  if (webhookMatch && method === "PATCH") {
    const auth = requireAuth(req, db);
    const id = decodeURIComponent(webhookMatch[1]);
    const existing = getWebhookRecordById(db, id);
    if (!existing) throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
    if (existing.config.userId !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能修改自己配置的 Webhook");
    }

    const body = await readJsonBody(req);
    const name = body.name !== undefined ? readTrimmedString(body.name) : existing.config.name;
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
      body.url !== undefined ? assertWebhookUrl(body.url, ctx) : existing.config.url;
    const events =
      body.events !== undefined ? validateEvents(body.events) : existing.config.events;
    const secret =
      body.secret === undefined
        ? existing.secret
        : typeof body.secret === "string" && body.secret.trim()
          ? body.secret.trim()
          : null;
    const enabled =
      body.enabled !== undefined ? Boolean(body.enabled) : existing.config.enabled;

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
      new Date().toISOString(),
      id,
    );

    sendJson(res, 200, { webhook: getWebhookRecordById(db, id)!.config });
    return true;
  }

  if (webhookMatch && method === "DELETE") {
    const auth = requireAuth(req, db);
    const id = decodeURIComponent(webhookMatch[1]);
    const existing = getWebhookRecordById(db, id);
    if (!existing) throw new HttpError(404, "NOT_FOUND", "未找到该 Webhook 配置");
    if (existing.config.userId !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能删除自己配置的 Webhook");
    }
    db.prepare("DELETE FROM webhooks WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
