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
  parseRelayYaml,
  redactQuestForViewer,
  transitionQuest,
  type ClaimPlan,
  type DeliverKind,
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
} from "../../shared";
import type { AuthContext } from "../auth";
import {
  getGpuById,
  getQuestById,
  insertQuest,
  insertQuestEvent,
  listAllQuests,
  listGpusForViewer,
  listQuestEvents,
  nextQuestId,
  updateQuestWithVersionCheck,
  withTransaction,
} from "../db";
import { dispatchQuestWebhooks } from "../webhooks";
import {
  getBaseUrl,
  HttpError,
  isRecord,
  normalizeDatasetList,
  questWebHint,
  readExpectedVersion,
  readFiniteNumber,
  readIdempotencyKey,
  readJsonBody,
  readOptionalTrimmedString,
  readTrimmedString,
  requireAuth,
  runWithIdempotency,
  sendJson,
  type JsonRecord,
  type RouteContext,
} from "./http";

export const VALID_QUEST_STATES = new Set<QuestState>([
  "draft",
  "open",
  "claimed",
  "reviewing",
  "done",
  "cancelled",
]);
export const VALID_CLAIM_PLANS = new Set<ClaimPlan>([
  "immediate",
  "queued",
  "tonight",
  "weekend",
]);
export const VALID_PHASES = new Set<QuestPhase>([
  "preparing",
  "queued",
  "smoking",
  "running",
  "collecting",
]);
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

function normalizeDraftManifest(raw: unknown): RelayManifest {
  if (!isRecord(raw)) throw new HttpError(400, "VALIDATION_ERROR", "manifest 必须是对象");
  const title = readTrimmedString(raw.title);
  if (!title) throw new HttpError(400, "VALIDATION_ERROR", "委托标题（title）不能为空");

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
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "gpu.vramGb / diskGb / estHours / maxHours 必须为正数",
    );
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
          ...(readOptionalTrimmedString(dep.access)
            ? { access: readOptionalTrimmedString(dep.access) }
            : {}),
          ...(readOptionalTrimmedString(dep.envVar)
            ? { envVar: readOptionalTrimmedString(dep.envVar) }
            : {}),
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

  let metrics: Record<string, [number, number] | string> | undefined;
  if (isRecord(smokeRefRaw.metrics)) {
    metrics = {};
    for (const [k, v] of Object.entries(smokeRefRaw.metrics)) {
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number") {
        metrics[k] = [v[0], v[1]];
      } else if (typeof v === "string" && v.trim()) {
        metrics[k] = v.trim();
      }
    }
    if (Object.keys(metrics).length === 0) metrics = undefined;
  }

  const maxMinutes = readFiniteNumber(smokeRefRaw.maxMinutes);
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
      ...(readOptionalTrimmedString(cmdRaw.prepare)
        ? { prepare: readOptionalTrimmedString(cmdRaw.prepare) }
        : {}),
      smoke: readTrimmedString(cmdRaw.smoke),
      run: readTrimmedString(cmdRaw.run),
      ...(readOptionalTrimmedString(cmdRaw.verify)
        ? { verify: readOptionalTrimmedString(cmdRaw.verify) }
        : {}),
    },
    smokeRef: {
      summary: readTrimmedString(smokeRefRaw.summary),
      ...(maxMinutes !== undefined ? { maxMinutes } : {}),
      ...(metrics ? { metrics } : {}),
    },
    deliver: {
      kind: deliverKindRaw as DeliverKind,
      target: readTrimmedString(deliverRaw.target),
      ...(readOptionalTrimmedString(deliverRaw.branch)
        ? { branch: readOptionalTrimmedString(deliverRaw.branch) }
        : {}),
      ...(readOptionalTrimmedString(deliverRaw.note)
        ? { note: readOptionalTrimmedString(deliverRaw.note) }
        : {}),
    },
    acceptance,
    deadline: readTrimmedString(raw.deadline),
    ...(readOptionalTrimmedString(raw.thanks) ? { thanks: readOptionalTrimmedString(raw.thanks) } : {}),
    mode: modeRaw as "open" | "directed",
    ...(readOptionalTrimmedString(raw.targetUserId)
      ? { targetUserId: readOptionalTrimmedString(raw.targetUserId) }
      : {}),
    ...(readOptionalTrimmedString(raw.parentQuestId)
      ? { parentQuestId: readOptionalTrimmedString(raw.parentQuestId) }
      : {}),
    ...(readOptionalTrimmedString(raw.reusesEnvFrom)
      ? { reusesEnvFrom: readOptionalTrimmedString(raw.reusesEnvFrom) }
      : {}),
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

export function parseSubmissionDraft(
  raw: unknown,
  fallbackCommit: string,
  fallbackDeliverKind?: DeliverKind,
): SubmissionDraftPayload {
  if (!isRecord(raw)) throw new HttpError(400, "VALIDATION_ERROR", "submission 必须是对象");
  const deliverKindRaw = readTrimmedString(raw.deliverKind) || fallbackDeliverKind || "pr";
  if (!VALID_DELIVER_KINDS.has(deliverKindRaw as DeliverKind)) {
    throw new HttpError(400, "VALIDATION_ERROR", "submission.deliverKind 必须是 pr、link 或 other");
  }
  const artifactUrl = readTrimmedString(raw.artifactUrl);
  const summary = readTrimmedString(raw.summary);
  if (!artifactUrl || !summary) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "交付链接（artifactUrl）与结果摘要（summary）不能为空",
    );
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

export function loadVisibleQuestOrThrow(
  db: DatabaseSync,
  id: string,
  auth: AuthContext,
): Quest {
  const quest = getQuestById(db, id);
  if (!quest || !canViewQuest(quest, { userId: auth.user.id, role: auth.user.role })) {
    throw new HttpError(404, "NOT_FOUND", `未找到委托 ${id}`);
  }
  return quest;
}

export function queryVisibleQuests(
  db: DatabaseSync,
  auth: AuthContext,
  filters: { state?: string; q?: string; mine?: string; fitGpuId?: string },
): Quest[] {
  const viewer = { userId: auth.user.id, role: auth.user.role };
  if (filters.state && !VALID_QUEST_STATES.has(filters.state as QuestState)) {
    throw new HttpError(400, "VALIDATION_ERROR", `无效的状态筛选：${filters.state}`);
  }

  let fitGpus: GpuProfile[] | null = null;
  if (filters.fitGpuId) {
    if (filters.fitGpuId === "mine") {
      fitGpus = listGpusForViewer(db, auth.user.id).filter((g) => g.userId === auth.user.id);
    } else {
      const gpu = getGpuById(db, filters.fitGpuId);
      fitGpus = gpu && (gpu.visible || gpu.userId === auth.user.id) ? [gpu] : [];
    }
  }

  const qLower = filters.q?.trim().toLowerCase();
  const visible: Quest[] = [];

  for (const quest of listAllQuests(db)) {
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

export function createDraftQuest(
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  params: { manifest: RelayManifest; pledges?: PublisherPledges },
): { quest: Quest; readiness: ReadinessReport; next: string } {
  const pledges = params.pledges ?? {
    codeDebuggedAndSmokePassed: false,
    dependenciesAccessible: false,
  };
  const nowIso = new Date().toISOString();

  const { saved, event } = withTransaction(ctx.db, () => {
    const questId = nextQuestId(ctx.db);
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
    insertQuest(ctx.db, quest);
    insertQuestEvent(ctx.db, evt);
    return { saved: getQuestById(ctx.db, questId)!, event: evt };
  });

  ctx.sse.broadcastQuestUpdate(saved, event);
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  const next = readiness.ready
    ? questWebHint(baseUrl, saved.id, "发布委托")
    : `草稿已保存（仍有 ${readiness.blockers.length} 项发布阻塞未满足），请在网页打开 /q/${saved.id}（${baseUrl}/#/q/${saved.id}）补全并发布`;

  return { quest: { ...saved, redactedForViewer: false }, readiness, next };
}

export function updateDraftQuest(
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  questId: string,
  params: { manifest?: RelayManifest | null; pledges?: PublisherPledges; expectedVersion?: number },
): { quest: Quest; readiness: ReadinessReport; next: string } {
  const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);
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
  if (params.expectedVersion !== undefined && params.expectedVersion !== quest.version) {
    throw new HttpError(
      409,
      "CONFLICT",
      `草稿版本冲突（当前 v${quest.version}，请求 v${params.expectedVersion}）`,
      { currentVersion: quest.version },
    );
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

  withTransaction(ctx.db, () => {
    if (!updateQuestWithVersionCheck(ctx.db, updatedQuest, quest.version)) {
      throw new HttpError(409, "CONFLICT", "草稿已被更新，请刷新后重试");
    }
    insertQuestEvent(ctx.db, event);
  });

  const saved = getQuestById(ctx.db, quest.id)!;
  ctx.sse.broadcastQuestUpdate(saved, event);
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  const next = readiness.ready
    ? questWebHint(baseUrl, saved.id, "发布委托")
    : `仍有 ${readiness.blockers.length} 项发布阻塞未满足，请在网页打开 /q/${saved.id} 检查`;

  return { quest: { ...saved, redactedForViewer: false }, readiness, next };
}

export function deriveFollowUpQuest(
  ctx: RouteContext,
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
): { quest: Quest; readiness: ReadinessReport; next: string } {
  const parent = loadVisibleQuestOrThrow(ctx.db, parentId, auth);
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
  const { saved, event } = withTransaction(ctx.db, () => {
    const newId = nextQuestId(ctx.db);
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
      id: `evt_${crypto.randomBytes(10).toString("hex")}`,
      questId: newId,
      actorId: auth.user.id,
      actorName: auth.user.displayName,
      type: "derived",
      summary: `基于 ${parent.id} 派生了追加实验草稿「${draft.spec.title}」`,
      payload: { parentQuestId: parent.id, reusesEnvFrom: draft.reusesEnvFrom },
      via: auth.via,
      createdAt: nowIso,
    };
    insertQuest(ctx.db, draft);
    insertQuestEvent(ctx.db, evt);
    return { saved: getQuestById(ctx.db, newId)!, event: evt };
  });

  ctx.sse.broadcastQuestUpdate(saved, event);
  const readiness = evaluateReadiness(saved.spec, saved.pledges);
  return {
    quest: { ...saved, redactedForViewer: false },
    readiness,
    next: questWebHint(baseUrl, saved.id, "发布追加委托"),
  };
}

export function submitQuestPrecheck(
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  questId: string,
  body: JsonRecord,
): { quest: Quest; precheck: PrecheckReport; next?: string } {
  const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);
  if (quest.state !== "open" && quest.state !== "claimed" && quest.state !== "draft") {
    throw new HttpError(409, "INVALID_STATE", `当前状态为 ${quest.state}，无法提交前置检查`);
  }
  if (typeof body.passed !== "boolean") {
    throw new HttpError(400, "VALIDATION_ERROR", "passed 必须是布尔值");
  }
  if (!Array.isArray(body.items)) {
    throw new HttpError(400, "VALIDATION_ERROR", "items 必须是检查项数组");
  }
  const summary = readTrimmedString(body.summary);
  if (!summary) throw new HttpError(400, "VALIDATION_ERROR", "summary 不能为空");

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
    id: `pre_${crypto.randomBytes(8).toString("hex")}`,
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

  withTransaction(ctx.db, () => {
    if (!updateQuestWithVersionCheck(ctx.db, updatedQuest, quest.version)) {
      throw new HttpError(409, "CONFLICT", "委托状态已变更，请重试");
    }
    insertQuestEvent(ctx.db, event);
  });

  const saved = getQuestById(ctx.db, quest.id)!;
  ctx.sse.broadcastQuestUpdate(saved, event);
  const redacted = redactQuestForViewer(saved, {
    userId: auth.user.id,
    role: auth.user.role,
  })!;

  return {
    quest: redacted,
    precheck: report,
    ...(saved.state === "open" ? { next: questWebHint(baseUrl, saved.id, "接取委托") } : {}),
  };
}

export function applyQuestTransition(opts: {
  ctx: RouteContext;
  auth: AuthContext;
  baseUrl: string;
  questId: string;
  action: QuestTransitionAction;
  actionLabel: string;
  humanOnly?: boolean;
  expectedVersion?: number;
  webhookEvent?: "quest_published" | "quest_returned" | "quest_submitted";
  successNext?: (quest: Quest, baseUrl: string) => string | undefined;
}): { quest: Quest; event: QuestEvent; readiness: ReadinessReport; next?: string } {
  const { ctx, auth, baseUrl, questId, action, actionLabel, expectedVersion } = opts;
  const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);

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
    if (!updateQuestWithVersionCheck(ctx.db, result.quest, quest.version)) {
      throw new HttpError(409, "CONFLICT", "委托状态已被他人更新，请刷新后重试");
    }
    insertQuestEvent(ctx.db, event);
  });

  const saved = getQuestById(ctx.db, quest.id) ?? result.quest;
  ctx.sse.broadcastQuestUpdate(saved, event);
  if (opts.webhookEvent) {
    dispatchQuestWebhooks(ctx.db, opts.webhookEvent, saved, baseUrl, ctx.webhookOptions);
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

export function addQuestComment(
  ctx: RouteContext,
  auth: AuthContext,
  questId: string,
  bodyText: string,
): { event: QuestEvent } {
  const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);
  const text = bodyText.trim();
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
  withTransaction(ctx.db, () => {
    insertQuestEvent(ctx.db, event);
    ctx.db.prepare("UPDATE quests SET updated_at = ? WHERE id = ?").run(nowIso, quest.id);
  });
  const refreshed = getQuestById(ctx.db, quest.id) ?? quest;
  ctx.sse.broadcastQuestUpdate(refreshed, event);
  return { event };
}

export async function handleQuestRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  pathname: string,
  method: string,
  ctx: RouteContext,
): Promise<boolean> {
  const { db } = ctx;
  const baseUrl = getBaseUrl(req, ctx);

  if (pathname === API_PATHS.quests && method === "GET") {
    const auth = requireAuth(req, db);
    const quests = queryVisibleQuests(db, auth, {
      state: url.searchParams.get("state")?.trim() || undefined,
      q: url.searchParams.get("q")?.trim() || undefined,
      mine: url.searchParams.get("mine")?.trim() || undefined,
      fitGpuId: url.searchParams.get("fitGpuId")?.trim() || undefined,
    });
    sendJson(res, 200, { quests });
    return true;
  }

  if (pathname === API_PATHS.quests && method === "POST") {
    const auth = requireAuth(req, db);
    const body = await readJsonBody(req);
    const idemKey = readIdempotencyKey(req);

    const out = await runWithIdempotency({
      db,
      userId: auth.user.id,
      method,
      path: pathname,
      key: idemKey,
      execute: () => {
        const manifest = parseManifestFromBody(body);
        if (!manifest) {
          throw new HttpError(400, "VALIDATION_ERROR", "请提供 manifest 对象或 relay.yaml 内容");
        }
        return {
          status: 201,
          body: createDraftQuest(ctx, auth, baseUrl, {
            manifest,
            pledges: parsePledges(body.pledges),
          }),
        };
      },
    });
    sendJson(
      res,
      out.status,
      out.body,
      out.replayed ? { "Idempotency-Replayed": "true" } : undefined,
    );
    return true;
  }

  const questMatch = pathname.match(/^\/api\/quests\/([^/]+)$/);
  if (questMatch && method === "GET") {
    const auth = requireAuth(req, db);
    const questId = decodeURIComponent(questMatch[1]);
    const quest = loadVisibleQuestOrThrow(db, questId, auth);
    const redacted = redactQuestForViewer(quest, { userId: auth.user.id, role: auth.user.role })!;
    const events = listQuestEvents(db, quest.id);
    const readinessRaw = evaluateReadiness(quest.spec, quest.pledges);
    sendJson(res, 200, {
      quest: redacted,
      events,
      readiness: redacted.redactedForViewer ? { ...readinessRaw, findings: [] } : readinessRaw,
    });
    return true;
  }

  if (questMatch && method === "PATCH") {
    const auth = requireAuth(req, db);
    const questId = decodeURIComponent(questMatch[1]);
    const quest = loadVisibleQuestOrThrow(db, questId, auth);
    const body = await readJsonBody(req);
    const manifest = parseManifestFromBody(body);
    if (!manifest && body.pledges === undefined) {
      throw new HttpError(400, "VALIDATION_ERROR", "请提供需要更新的 manifest、yaml 或 pledges");
    }
    const result = updateDraftQuest(ctx, auth, baseUrl, questId, {
      manifest,
      pledges: body.pledges !== undefined ? parsePledges(body.pledges, quest.pledges) : undefined,
      expectedVersion: readExpectedVersion(body),
    });
    sendJson(res, 200, result);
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

  const actionMatch = pathname.match(/^\/api\/quests\/([^/]+)\/([a-z-]+)$/);
  if (actionMatch && method === "POST") {
    const auth = requireAuth(req, db);
    const questId = decodeURIComponent(actionMatch[1]);
    const actionName = actionMatch[2];
    const body = await readJsonBody(req);
    const idemKey = readIdempotencyKey(req);

    const respondWithIdem = async (fn: () => { status: number; body: unknown }) => {
      const out = await runWithIdempotency({
        db,
        userId: auth.user.id,
        method,
        path: pathname,
        key: idemKey,
        execute: fn,
      });
      sendJson(
        res,
        out.status,
        out.body,
        out.replayed ? { "Idempotency-Replayed": "true" } : undefined,
      );
    };

    switch (actionName) {
      case "publish": {
        const existing = loadVisibleQuestOrThrow(db, questId, auth);
        const pledges =
          body.pledges !== undefined ? parsePledges(body.pledges, existing.pledges) : undefined;
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action: { type: "publish", pledges },
          actionLabel: "发布委托",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
          webhookEvent: "quest_published",
        });
        sendJson(res, 200, payload);
        return true;
      }

      case "derive": {
        await respondWithIdem(() => ({
          status: 201,
          body: deriveFollowUpQuest(ctx, auth, baseUrl, questId, {
            title: readOptionalTrimmedString(body.title),
            goal: readOptionalTrimmedString(body.goal),
            context: readOptionalTrimmedString(body.context),
            commit: readOptionalTrimmedString(body.commit),
            deadline: readOptionalTrimmedString(body.deadline),
            reusesEnv: body.reusesEnv !== undefined ? Boolean(body.reusesEnv) : true,
          }),
        }));
        return true;
      }

      case "precheck": {
        await respondWithIdem(() => ({
          status: 200,
          body: submitQuestPrecheck(ctx, auth, baseUrl, questId, body),
        }));
        return true;
      }

      case "claim": {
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
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action: { type: "claim", gpuProfileId, plan, note: readOptionalTrimmedString(body.note) },
          actionLabel: "接取委托",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
        });
        sendJson(res, 200, payload);
        return true;
      }

      case "progress": {
        await respondWithIdem(() => {
          const phase = readTrimmedString(body.phase) as QuestPhase;
          if (!VALID_PHASES.has(phase)) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "phase 必须是 preparing、queued、smoking、running 或 collecting",
            );
          }
          const { event: _e, ...payload } = applyQuestTransition({
            ctx,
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
        return true;
      }

      case "return": {
        await respondWithIdem(() => {
          const category = readTrimmedString(body.category) as ReturnCategory;
          if (!VALID_RETURN_CATEGORIES.has(category)) {
            throw new HttpError(400, "VALIDATION_ERROR", "category 必须是有效的退回问题类型");
          }
          const phaseRaw = readOptionalTrimmedString(body.phase);
          if (phaseRaw && !VALID_PHASES.has(phaseRaw as QuestPhase)) {
            throw new HttpError(400, "VALIDATION_ERROR", "phase 参数无效");
          }
          const { event: _e, ...payload } = applyQuestTransition({
            ctx,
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
            successNext: (q, base) =>
              `已退回给委托人，请委托人在网页打开 /q/${q.id}（${base}/#/q/${q.id}）查看日志并修复`,
          });
          return { status: 200, body: payload };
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

        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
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
        sendJson(res, 200, payload);
        return true;
      }

      case "draft-submission": {
        await respondWithIdem(() => {
          const quest = loadVisibleQuestOrThrow(db, questId, auth);
          const submission = parseSubmissionDraft(
            body.submission,
            quest.spec.commit,
            quest.spec.deliver.kind,
          );
          const { event: _e, ...payload } = applyQuestTransition({
            ctx,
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
            ? parseSubmissionDraft(body.submission, quest.spec.commit, quest.spec.deliver.kind)
            : undefined;
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action: { type: "submit", submission },
          actionLabel: "提交结果",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
          webhookEvent: "quest_submitted",
        });
        sendJson(res, 200, payload);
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
          throw new HttpError(400, "VALIDATION_ERROR", "decision 必须是 accept 或 request_changes");
        }
        const action: QuestTransitionAction =
          decision === "accept"
            ? { type: "accept", note: readOptionalTrimmedString(body.note) }
            : {
                type: "request_changes",
                reason: readTrimmedString(body.reason) || readTrimmedString(body.note),
              };
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action,
          actionLabel: decision === "accept" ? "确认验收结案" : "要求补充结果",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
        });
        sendJson(res, 200, payload);
        return true;
      }

      case "release": {
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action: { type: "release", reason: readTrimmedString(body.reason) },
          actionLabel: "释放委托",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
        });
        sendJson(res, 200, payload);
        return true;
      }

      case "cancel": {
        const { event: _e, ...payload } = applyQuestTransition({
          ctx,
          auth,
          baseUrl,
          questId,
          action: { type: "cancel", reason: readOptionalTrimmedString(body.reason) },
          actionLabel: "撤下委托",
          humanOnly: true,
          expectedVersion: readExpectedVersion(body),
        });
        sendJson(res, 200, payload);
        return true;
      }

      case "comment": {
        await respondWithIdem(() => ({
          status: 201,
          body: addQuestComment(ctx, auth, questId, readTrimmedString(body.body)),
        }));
        return true;
      }

      default:
        break;
    }
  }

  return false;
}
