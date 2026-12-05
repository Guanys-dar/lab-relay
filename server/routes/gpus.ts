import crypto from "node:crypto";
import type http from "node:http";
import {
  API_PATHS,
  type GpuAvailabilityStatus,
  type GpuProfile,
} from "../../shared";
import type { AuthContext } from "../auth";
import { findUserPrimaryGpu, getGpuById, listGpusForViewer } from "../db";
import { dispatchGpuIdleWebhooks } from "../webhooks";
import {
  getBaseUrl,
  HttpError,
  normalizeDatasetList,
  readFiniteNumber,
  readJsonBody,
  readTrimmedString,
  requireAuth,
  sendJson,
  type JsonRecord,
  type RouteContext,
} from "./http";

const VALID_GPU_STATUSES = new Set<GpuAvailabilityStatus>([
  "idle_now",
  "idle_nights",
  "queued",
  "busy",
]);

export interface ValidatedGpuFields {
  label?: string;
  gpuModel?: string;
  gpuCount?: number;
  vramGb?: number;
  freeDiskGb?: number;
  status?: GpuAvailabilityStatus;
  note?: string;
  cachedDatasets?: string[];
  visible?: boolean;
}

export function validateGpuPayload(body: JsonRecord, partial: boolean): ValidatedGpuFields {
  const out: ValidatedGpuFields = {};

  if (body.label !== undefined) out.label = readTrimmedString(body.label);
  if (!partial || body.gpuModel !== undefined) {
    const model = readTrimmedString(body.gpuModel);
    if (!model) throw new HttpError(400, "VALIDATION_ERROR", "gpuModel（显卡型号）不能为空");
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
  if (body.note !== undefined) out.note = readTrimmedString(body.note);
  if (!partial || body.cachedDatasets !== undefined) {
    if (body.cachedDatasets !== undefined && !Array.isArray(body.cachedDatasets)) {
      throw new HttpError(400, "VALIDATION_ERROR", "cachedDatasets 必须是字符串数组");
    }
    out.cachedDatasets = normalizeDatasetList(body.cachedDatasets ?? []);
  }
  if (body.visible !== undefined) out.visible = Boolean(body.visible);
  return out;
}

export function upsertGpuProfile(opts: {
  ctx: RouteContext;
  auth: AuthContext;
  baseUrl: string;
  body: JsonRecord;
  mode: "create" | "upsert" | "patch";
  gpuId?: string;
}): { action: "created" | "updated"; gpu: GpuProfile } {
  const { ctx, auth, baseUrl, body, mode } = opts;
  const { db, sse } = ctx;
  const nowIso = new Date().toISOString();

  let target: GpuProfile | null = null;
  if (opts.gpuId) {
    target = getGpuById(db, opts.gpuId);
    if (!target) throw new HttpError(404, "NOT_FOUND", "未找到该算力档案");
    if (target.userId !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能更新自己的算力状态");
    }
  } else if (mode === "upsert") {
    target = findUserPrimaryGpu(
      db,
      auth.user.id,
      typeof body.label === "string" ? body.label : undefined,
      typeof body.gpuModel === "string" ? body.gpuModel : undefined,
    );
  }

  if (target) {
    const fields = validateGpuPayload(body, mode !== "create");
    const nextVisible = fields.visible ?? target.visible;
    db.prepare(
      `UPDATE gpus SET
        label = ?, gpu_model = ?, gpu_count = ?, vram_gb = ?,
        free_disk_gb = ?, status = ?, note = ?, cached_datasets_json = ?,
        visible = ?, updated_at = ?, updated_via = ?
       WHERE id = ?`,
    ).run(
      fields.label !== undefined ? (fields.label || null) : (target.label ?? null),
      fields.gpuModel ?? target.gpuModel,
      fields.gpuCount ?? target.gpuCount,
      fields.vramGb ?? target.vramGb,
      fields.freeDiskGb ?? target.freeDiskGb,
      fields.status ?? target.status,
      fields.note !== undefined ? (fields.note || null) : (target.note ?? null),
      JSON.stringify(fields.cachedDatasets ?? target.cachedDatasets),
      nextVisible ? 1 : 0,
      nowIso,
      auth.via,
      target.id,
    );

    const updated = getGpuById(db, target.id)!;
    sse.broadcastGpuUpdate(updated);
    const wasIdleVisible = target.status === "idle_now" && target.visible;
    const nowIdleVisible = updated.status === "idle_now" && updated.visible;
    if (!wasIdleVisible && nowIdleVisible) {
      dispatchGpuIdleWebhooks(db, updated, baseUrl, ctx.webhookOptions);
    }
    return { action: "updated", gpu: updated };
  }

  const fields = validateGpuPayload(body, false);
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
    dispatchGpuIdleWebhooks(db, created, baseUrl, ctx.webhookOptions);
  }
  return { action: "created", gpu: created };
}

export async function handleGpuRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  ctx: RouteContext,
): Promise<boolean> {
  const { db, sse } = ctx;
  const baseUrl = getBaseUrl(req, ctx);

  if (pathname === API_PATHS.gpus && method === "GET") {
    const auth = requireAuth(req, db);
    sendJson(res, 200, { gpus: listGpusForViewer(db, auth.user.id) });
    return true;
  }

  if (pathname === API_PATHS.gpus && (method === "POST" || method === "PUT")) {
    const auth = requireAuth(req, db);
    const body = await readJsonBody(req);
    const result = upsertGpuProfile({
      ctx,
      auth,
      baseUrl,
      body,
      mode: method === "PUT" ? "upsert" : "create",
    });
    sendJson(res, result.action === "created" ? 201 : 200, { gpu: result.gpu });
    return true;
  }

  const gpuMatch = pathname.match(/^\/api\/gpus\/([^/]+)$/);
  if (gpuMatch && (method === "PATCH" || method === "PUT")) {
    const auth = requireAuth(req, db);
    const gpuId = decodeURIComponent(gpuMatch[1]);
    const body = await readJsonBody(req);
    const result = upsertGpuProfile({
      ctx,
      auth,
      baseUrl,
      body,
      mode: method === "PATCH" ? "patch" : "upsert",
      gpuId,
    });
    sendJson(res, 200, { gpu: result.gpu });
    return true;
  }

  if (gpuMatch && method === "DELETE") {
    const auth = requireAuth(req, db);
    const gpuId = decodeURIComponent(gpuMatch[1]);
    const existing = getGpuById(db, gpuId);
    if (!existing) throw new HttpError(404, "NOT_FOUND", "未找到该算力档案");
    if (existing.userId !== auth.user.id) {
      throw new HttpError(403, "FORBIDDEN", "只能删除自己的算力档案");
    }
    db.prepare("DELETE FROM gpus WHERE id = ?").run(gpuId);
    sse.broadcastGpuUpdate({
      ...existing,
      status: "busy",
      updatedAt: new Date().toISOString(),
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
