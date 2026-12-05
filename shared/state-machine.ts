import { evaluateReadiness } from "./relay-yaml";
import {
  normalizeDatasetId,
  type ActorVia,
  type ClaimPlan,
  type GpuProfile,
  type PublisherPledges,
  type Quest,
  type QuestEvent,
  type QuestFlag,
  type QuestPhase,
  type RelayManifest,
  type ReturnCategory,
  type Submission,
  type UserRole,
} from "./types";

export interface ViewerContext {
  userId: string;
  role: UserRole;
}

export interface TransitionActor {
  userId: string;
  role: UserRole;
  via: ActorVia;
}

export type TransitionErrorCode =
  | "FORBIDDEN"
  | "HUMAN_APPROVAL_REQUIRED"
  | "INVALID_STATE"
  | "READINESS_FAILED"
  | "VALIDATION_ERROR";

export type QuestTransitionAction =
  | { type: "publish"; pledges?: PublisherPledges }
  | { type: "claim"; gpuProfileId?: string; plan: ClaimPlan; note?: string }
  | {
      type: "update_progress";
      phase: QuestPhase;
      percent?: number;
      step?: string;
      checkpoint?: string;
      note?: string;
    }
  | {
      type: "return_to_owner";
      category: ReturnCategory;
      phase?: QuestPhase;
      reason: string;
      logExcerpt?: string;
    }
  | {
      type: "mark_fixed";
      fixedCommit?: string;
      fixNote: string;
      updatedManifest?: RelayManifest;
    }
  | { type: "pause"; reason: string }
  | { type: "resume"; note?: string }
  | {
      type: "draft_submission";
      submission: Omit<
        Submission,
        "status" | "draftedBy" | "draftedAt" | "draftedVia" | "submittedBy" | "submittedAt"
      >;
    }
  | {
      type: "submit";
      submission?: Omit<
        Submission,
        "status" | "draftedBy" | "draftedAt" | "draftedVia" | "submittedBy" | "submittedAt"
      >;
    }
  | { type: "accept"; note?: string }
  | { type: "request_changes"; reason: string }
  | { type: "release"; reason: string }
  | { type: "cancel"; reason?: string };

export type TransitionResult =
  | {
      ok: true;
      quest: Quest;
      event: Omit<QuestEvent, "id">;
    }
  | {
      ok: false;
      code: TransitionErrorCode;
      message: string;
      details?: unknown;
    };

export interface DatasetCacheMatch {
  publicTotal: number;
  privateTotal: number;
  cachedHits: string[];
  missingPublic: string[];
  allPublicCached: boolean;
  savedDownloadGb: number;
}

export interface GpuMatchResult {
  compatible: boolean;
  hardwareFit: boolean;
  availableNow: boolean;
  gpuCountOk: boolean;
  vramOk: boolean;
  diskOk: boolean;
  reasons: string[];
  datasetCache: DatasetCacheMatch;
  score: number;
  summary: string;
}

const REDACTED_COMMAND_PLACEHOLDER = "[接取后可见]";
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const CLAIM_PLAN_LABELS: Record<ClaimPlan, string> = {
  immediate: "立刻开跑",
  queued: "排入队列",
  tonight: "预计今晚",
  weekend: "周末空闲",
};

function cloneQuest(quest: Quest): Quest {
  return structuredClone(quest);
}

export function canViewQuest(quest: Quest, viewer: ViewerContext | null): boolean {
  if (!viewer) return false;
  if (quest.state === "draft") {
    return quest.ownerId === viewer.userId;
  }
  if (quest.spec.mode === "directed") {
    return (
      viewer.userId === quest.ownerId ||
      viewer.userId === quest.spec.targetUserId ||
      viewer.userId === quest.assigneeId
    );
  }
  return true;
}

export function hasPrivateQuestAccess(
  quest: Quest,
  viewer: ViewerContext | null,
): boolean {
  if (!viewer) return false;
  if (viewer.userId === quest.ownerId) return true;
  if (quest.assigneeId !== null && viewer.userId === quest.assigneeId) return true;
  return false;
}

export function redactQuestForViewer(
  quest: Quest,
  viewer: ViewerContext | null,
): Quest | null {
  if (!canViewQuest(quest, viewer)) {
    return null;
  }

  const copy = cloneQuest(quest);
  const fullAccess = hasPrivateQuestAccess(quest, viewer);

  if (fullAccess) {
    copy.redactedForViewer = false;
    return copy;
  }

  copy.redactedForViewer = true;
  copy.spec.inputs = copy.spec.inputs.map((dep) => {
    if (dep.kind === "private_data") {
      return {
        ...dep,
        uri: undefined,
        access: undefined,
        redacted: true,
      };
    }
    return dep;
  });

  copy.spec.commands = {
    ...(copy.spec.commands.prepare ? { prepare: REDACTED_COMMAND_PLACEHOLDER } : {}),
    smoke: REDACTED_COMMAND_PLACEHOLDER,
    run: REDACTED_COMMAND_PLACEHOLDER,
    ...(copy.spec.commands.verify ? { verify: REDACTED_COMMAND_PLACEHOLDER } : {}),
  };
  copy.spec.commandsRedacted = true;

  if (copy.returnInfo?.logExcerpt) {
    copy.returnInfo = {
      ...copy.returnInfo,
      logExcerpt: undefined,
    };
  }

  return copy;
}

function addFlag(flags: QuestFlag[], flag: QuestFlag): QuestFlag[] {
  return flags.includes(flag) ? [...flags] : [...flags, flag];
}

function removeFlag(flags: QuestFlag[], flag: QuestFlag): QuestFlag[] {
  return flags.filter((f) => f !== flag);
}

const HUMAN_ONLY_ACTIONS = new Set<QuestTransitionAction["type"]>([
  "publish",
  "claim",
  "mark_fixed",
  "resume",
  "submit",
  "accept",
  "request_changes",
  "release",
  "cancel",
]);

export function transitionQuest(
  quest: Quest,
  action: QuestTransitionAction,
  actor: TransitionActor,
  nowIso: string = new Date().toISOString(),
): TransitionResult {
  if (HUMAN_ONLY_ACTIONS.has(action.type) && actor.via !== "human") {
    return {
      ok: false,
      code: "HUMAN_APPROVAL_REQUIRED",
      message: "该操作属于承诺类动作，必须由本人在网页端点击确认，Agent 不能代为提交",
    };
  }

  const isOwner = actor.userId === quest.ownerId;
  const isAssignee = quest.assigneeId !== null && actor.userId === quest.assigneeId;

  const fail = (
    code: TransitionErrorCode,
    message: string,
    details?: unknown,
  ): TransitionResult => ({
    ok: false,
    code,
    message,
    ...(details !== undefined ? { details } : {}),
  });

  switch (action.type) {
    case "publish": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以发布草稿");
      if (quest.state !== "draft") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有草稿可以发布`);
      }
      const pledges: PublisherPledges = action.pledges ?? quest.pledges;
      const readiness = evaluateReadiness(quest.spec, pledges);
      if (!readiness.ready) {
        return fail(
          "READINESS_FAILED",
          `发布检查未通过（还有 ${readiness.blockers.length} 项阻塞条件未满足）`,
          readiness,
        );
      }
      const next = cloneQuest(quest);
      next.state = "open";
      next.pledges = { ...pledges };
      next.publishedAt = nowIso;
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "published",
          summary: `发布了委托「${next.spec.title}」`,
          payload: { mode: next.spec.mode, revision: next.spec.revision },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "claim": {
      if (isOwner) return fail("FORBIDDEN", "委托人不能接取自己发布的委托");
      if (quest.state !== "open") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有待接取委托可以接取`);
      }
      if (
        quest.spec.mode === "directed" &&
        quest.spec.targetUserId &&
        quest.spec.targetUserId !== actor.userId
      ) {
        return fail("FORBIDDEN", "该指名委托仅允许指定冒险者接取");
      }
      const next = cloneQuest(quest);
      next.state = "claimed";
      next.assigneeId = actor.userId;
      next.assigneeGpuId = action.gpuProfileId ?? null;
      next.claimPlan = action.plan;
      next.claimNote = action.note?.trim() || null;
      next.phase = "preparing";
      next.flags = [];
      next.returnInfo = null;
      next.claimedAt = nowIso;
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "claimed",
          summary: `接取了委托（计划：${CLAIM_PLAN_LABELS[action.plan] ?? action.plan}）`,
          payload: {
            plan: action.plan,
            gpuProfileId: action.gpuProfileId ?? null,
            note: next.claimNote,
          },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "update_progress": {
      if (!isAssignee) return fail("FORBIDDEN", "只有当前接取该委托的冒险者可以更新进度");
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有执行中的委托可以汇报进度`);
      }
      if (quest.flags.includes("returned")) {
        return fail("INVALID_STATE", "委托已退回等待委托人修复，修复前不能继续汇报进度");
      }
      if (
        action.percent !== undefined &&
        (action.percent < 0 || action.percent > 100 || !Number.isFinite(action.percent))
      ) {
        return fail("VALIDATION_ERROR", "进度百分比必须在 0 到 100 之间");
      }
      const next = cloneQuest(quest);
      next.phase = action.phase;
      next.progress = {
        phase: action.phase,
        ...(action.percent !== undefined ? { percent: Math.round(action.percent) } : {}),
        ...(action.step?.trim() ? { step: action.step.trim() } : {}),
        ...(action.checkpoint?.trim() ? { checkpoint: action.checkpoint.trim() } : {}),
        ...(action.note?.trim() ? { note: action.note.trim() } : {}),
        updatedAt: nowIso,
        updatedVia: actor.via,
      };
      next.updatedAt = nowIso;
      next.version += 1;
      const pctText =
        next.progress.percent !== undefined ? `（${next.progress.percent}%）` : "";
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "progress",
          summary: `更新阶段为 ${action.phase}${pctText}${next.progress.step ? ` · ${next.progress.step}` : ""}`,
          payload: { ...next.progress },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "return_to_owner": {
      if (!isAssignee) return fail("FORBIDDEN", "只有当前接取者可以将委托退回给委托人");
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有进行中的委托可以退回`);
      }
      if (quest.flags.includes("returned")) {
        return fail("INVALID_STATE", "委托已处于退回状态，正在等待委托人修复");
      }
      if (!action.reason.trim()) {
        return fail("VALIDATION_ERROR", "退回原因不能为空");
      }
      const next = cloneQuest(quest);
      const returnPhase: QuestPhase = action.phase ?? quest.phase ?? "smoking";
      next.phase = returnPhase;
      next.flags = addFlag(next.flags, "returned");
      next.returnInfo = {
        category: action.category,
        phase: returnPhase,
        reason: action.reason.trim(),
        ...(action.logExcerpt?.trim() ? { logExcerpt: action.logExcerpt.trim() } : {}),
        returnedBy: actor.userId,
        returnedAt: nowIso,
        via: actor.via,
        resolvedAt: null,
        fixedCommit: null,
        fixNote: null,
      };
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "returned",
          summary: `退回给委托人（${action.category}）：${action.reason.trim()}`,
          payload: {
            category: action.category,
            phase: returnPhase,
            reason: action.reason.trim(),
          },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "mark_fixed": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以标记问题已修复");
      if (quest.state !== "claimed" || !quest.flags.includes("returned")) {
        return fail("INVALID_STATE", "只有已退回状态的委托可以标记修复");
      }
      if (!action.fixNote.trim()) {
        return fail("VALIDATION_ERROR", "请填写修复说明（fixNote）");
      }
      if (action.fixedCommit && !COMMIT_SHA_RE.test(action.fixedCommit.trim())) {
        return fail("VALIDATION_ERROR", "fixedCommit 必须是 7–40 位十六进制 Git Commit SHA");
      }
      const next = cloneQuest(quest);
      if (action.updatedManifest) {
        const readiness = evaluateReadiness(action.updatedManifest, next.pledges);
        if (!readiness.ready) {
          return fail(
            "READINESS_FAILED",
            "更新后的委托规格未通过发布检查（可能存在缺失字段或敏感信息）",
            readiness,
          );
        }
        next.spec = {
          ...structuredClone(action.updatedManifest),
          revision: quest.spec.revision + 1,
        };
      } else if (action.fixedCommit?.trim()) {
        next.spec = {
          ...next.spec,
          commit: action.fixedCommit.trim(),
          revision: quest.spec.revision + 1,
        };
      }
      next.flags = removeFlag(next.flags, "returned");
      next.phase = "smoking";
      if (next.returnInfo) {
        next.returnInfo = {
          ...next.returnInfo,
          resolvedAt: nowIso,
          fixedCommit: action.fixedCommit?.trim() ?? next.spec.commit,
          fixNote: action.fixNote.trim(),
        };
      }
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "fixed",
          summary: `委托人已修复：${action.fixNote.trim()}`,
          payload: {
            fixedCommit: next.spec.commit,
            revision: next.spec.revision,
            fixNote: action.fixNote.trim(),
          },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "pause": {
      if (!isOwner && !isAssignee) {
        return fail("FORBIDDEN", "只有委托人或接取者可以暂停委托");
      }
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有进行中的委托可以暂停`);
      }
      if (!action.reason.trim()) {
        return fail("VALIDATION_ERROR", "暂停原因不能为空");
      }
      const next = cloneQuest(quest);
      next.flags = addFlag(next.flags, "paused");
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "paused",
          summary: `已暂停：${action.reason.trim()}`,
          payload: { reason: action.reason.trim() },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "resume": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以决定恢复暂停中的委托");
      if (quest.state !== "claimed" || !quest.flags.includes("paused")) {
        return fail("INVALID_STATE", "当前委托并未处于暂停状态");
      }
      const next = cloneQuest(quest);
      next.flags = removeFlag(next.flags, "paused");
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "resumed",
          summary: action.note?.trim() ? `继续执行：${action.note.trim()}` : "委托人确认继续执行",
          payload: action.note?.trim() ? { note: action.note.trim() } : undefined,
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "draft_submission": {
      if (!isAssignee) return fail("FORBIDDEN", "只有当前接取者可以生成提交草稿");
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有执行中的委托可以起草提交`);
      }
      if (quest.flags.includes("returned")) {
        return fail("INVALID_STATE", "委托处于退回修复中，不能起草交付");
      }
      if (!action.submission.artifactUrl.trim() || !action.submission.summary.trim()) {
        return fail("VALIDATION_ERROR", "交付链接（artifactUrl）与结果摘要（summary）不能为空");
      }
      const next = cloneQuest(quest);
      next.phase = "collecting";
      next.submission = {
        ...structuredClone(action.submission),
        artifactUrl: action.submission.artifactUrl.trim(),
        summary: action.submission.summary.trim(),
        actualCommit: action.submission.actualCommit.trim(),
        gpuUsed: action.submission.gpuUsed.trim(),
        status: "draft",
        draftedBy: actor.userId,
        draftedAt: nowIso,
        draftedVia: actor.via,
        submittedBy: null,
        submittedAt: null,
      };
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "submission_drafted",
          summary: `准备了交付草稿（${next.submission.deliverKind}）：${next.submission.artifactUrl}`,
          payload: {
            deliverKind: next.submission.deliverKind,
            artifactUrl: next.submission.artifactUrl,
          },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "submit": {
      if (!isAssignee) return fail("FORBIDDEN", "只有当前接取者可以提交结果");
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有执行中的委托可以提交结果`);
      }
      if (quest.flags.includes("returned")) {
        return fail("INVALID_STATE", "委托处于退回修复中，不能提交结果");
      }
      const base = action.submission
        ? {
            ...structuredClone(action.submission),
            artifactUrl: action.submission.artifactUrl.trim(),
            summary: action.submission.summary.trim(),
            actualCommit: action.submission.actualCommit.trim(),
            gpuUsed: action.submission.gpuUsed.trim(),
            draftedBy: quest.submission?.draftedBy ?? actor.userId,
            draftedAt: quest.submission?.draftedAt ?? nowIso,
            draftedVia: quest.submission?.draftedVia ?? actor.via,
          }
        : quest.submission
          ? structuredClone(quest.submission)
          : null;

      if (!base || !base.artifactUrl.trim() || !base.summary.trim()) {
        return fail("VALIDATION_ERROR", "提交前必须填写交付链接与结果摘要");
      }
      const next = cloneQuest(quest);
      next.state = "reviewing";
      next.phase = "collecting";
      next.flags = removeFlag(next.flags, "paused");
      next.submission = {
        ...base,
        status: "submitted",
        submittedBy: actor.userId,
        submittedAt: nowIso,
      };
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "submitted",
          summary: `提交了实验结果：${next.submission.artifactUrl}`,
          payload: {
            deliverKind: next.submission.deliverKind,
            artifactUrl: next.submission.artifactUrl,
            actualGpuHours: next.submission.actualGpuHours,
          },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "accept": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以确认验收结案");
      if (quest.state !== "reviewing") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有待验收委托可以结案`);
      }
      const next = cloneQuest(quest);
      next.state = "done";
      next.flags = [];
      next.completedAt = nowIso;
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "accepted",
          summary: action.note?.trim()
            ? `验收通过并结案：${action.note.trim()}`
            : "验收通过并结案",
          payload: action.note?.trim() ? { note: action.note.trim() } : undefined,
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "request_changes": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以要求补充结果");
      if (quest.state !== "reviewing") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有待验收委托可以要求补充`);
      }
      if (!action.reason.trim()) {
        return fail("VALIDATION_ERROR", "要求补充时必须写明具体原因或缺失项");
      }
      const next = cloneQuest(quest);
      next.state = "claimed";
      next.phase = "collecting";
      if (next.submission) {
        next.submission = {
          ...next.submission,
          status: "draft",
          submittedBy: null,
          submittedAt: null,
        };
      }
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "changes_requested",
          summary: `要求补充：${action.reason.trim()}`,
          payload: { reason: action.reason.trim() },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "release": {
      if (!isAssignee) return fail("FORBIDDEN", "只有当前接取者可以释放委托");
      if (quest.state !== "claimed") {
        return fail("INVALID_STATE", `当前状态为 ${quest.state}，只有已接取执行中的委托可以释放`);
      }
      if (!action.reason.trim()) {
        return fail("VALIDATION_ERROR", "释放委托时请写一句简短说明");
      }
      const next = cloneQuest(quest);
      next.state = "open";
      next.assigneeId = null;
      next.assigneeName = null;
      next.assigneeGpuId = null;
      next.phase = null;
      next.flags = [];
      next.claimPlan = null;
      next.claimNote = null;
      next.progress = null;
      next.returnInfo = null;
      next.submission = null;
      next.claimedAt = null;
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "released",
          summary: `释放了委托：${action.reason.trim()}`,
          payload: { reason: action.reason.trim() },
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }

    case "cancel": {
      if (!isOwner) return fail("FORBIDDEN", "只有委托人可以撤下委托");
      if (quest.state === "done" || quest.state === "cancelled") {
        return fail("INVALID_STATE", `委托已处于终态（${quest.state}），无法撤下`);
      }
      const next = cloneQuest(quest);
      next.state = "cancelled";
      next.flags = [];
      next.updatedAt = nowIso;
      next.version += 1;
      return {
        ok: true,
        quest: next,
        event: {
          questId: next.id,
          actorId: actor.userId,
          type: "cancelled",
          summary: action.reason?.trim()
            ? `撤下了委托：${action.reason.trim()}`
            : "撤下了委托",
          payload: action.reason?.trim() ? { reason: action.reason.trim() } : undefined,
          via: actor.via,
          createdAt: nowIso,
        },
      };
    }
  }
}

export function matchQuestToGpu(
  questOrManifest: Quest | RelayManifest,
  gpu: GpuProfile,
): GpuMatchResult {
  const spec: RelayManifest =
    "spec" in questOrManifest ? questOrManifest.spec : questOrManifest;
  const req = spec.gpu;

  const gpuCountOk = gpu.gpuCount >= req.count;
  const vramOk = gpu.vramGb >= req.vramGb;
  const diskOk = gpu.freeDiskGb >= req.diskGb;
  const hardwareFit = gpuCountOk && vramOk && diskOk;
  const availableNow = gpu.status !== "busy";

  const reasons: string[] = [];
  if (!gpuCountOk) {
    reasons.push(`卡数不足：需 ${req.count} 卡，当前 ${gpu.gpuCount} 卡`);
  }
  if (!vramOk) {
    reasons.push(`单卡显存不足：需 ${req.vramGb} GB，当前 ${gpu.vramGb} GB`);
  }
  if (!diskOk) {
    reasons.push(`可用磁盘不足：需 ${req.diskGb} GB，当前 ${gpu.freeDiskGb} GB`);
  }
  if (!availableNow) {
    reasons.push("当前机器标记为暂忙");
  }

  const cachedSet = new Set(gpu.cachedDatasets.map((id) => normalizeDatasetId(id)));
  const publicDeps = spec.inputs.filter((d) => d.kind === "public_dataset");
  const privateDeps = spec.inputs.filter((d) => d.kind === "private_data");

  const cachedHits: string[] = [];
  const missingPublic: string[] = [];
  let savedDownloadGb = 0;

  for (const dep of publicDeps) {
    if (cachedSet.has(normalizeDatasetId(dep.id))) {
      cachedHits.push(dep.id);
      if (typeof dep.sizeGb === "number" && Number.isFinite(dep.sizeGb)) {
        savedDownloadGb += dep.sizeGb;
      }
    } else {
      missingPublic.push(dep.id);
    }
  }

  const allPublicCached = publicDeps.length > 0 && missingPublic.length === 0;
  const datasetCache: DatasetCacheMatch = {
    publicTotal: publicDeps.length,
    privateTotal: privateDeps.length,
    cachedHits,
    missingPublic,
    allPublicCached,
    savedDownloadGb: Math.round(savedDownloadGb * 10) / 10,
  };

  let score = 0;
  if (hardwareFit) score += 100;
  if (gpu.status === "idle_now") score += 30;
  else if (gpu.status === "idle_nights") score += 20;
  else if (gpu.status === "queued") score += 10;
  if (allPublicCached) score += 25;
  else score += Math.min(20, cachedHits.length * 10);

  let summary: string;
  if (!hardwareFit) {
    summary = reasons.filter((r) => !r.includes("暂忙")).join("；");
  } else if (allPublicCached) {
    const saved =
      datasetCache.savedDownloadGb > 0
        ? `（免下载约 ${datasetCache.savedDownloadGb} GB）`
        : "";
    summary = `硬件匹配 · 本地已有全部 ${publicDeps.length} 个公共数据集${saved}`;
  } else if (cachedHits.length > 0) {
    summary = `硬件匹配 · 本地已缓存 ${cachedHits.length}/${publicDeps.length} 个公共数据集（${cachedHits.join(", ")}）`;
  } else if (!availableNow) {
    summary = "硬件匹配 · 当前暂忙，空闲时可接";
  } else {
    summary = "硬件匹配，可安排运行";
  }

  return {
    compatible: hardwareFit,
    hardwareFit,
    availableNow,
    gpuCountOk,
    vramOk,
    diskOk,
    reasons,
    datasetCache,
    score,
    summary,
  };
}

export interface DeriveFollowUpOptions {
  title?: string;
  goal?: string;
  context?: string;
  commit?: string;
  deadline?: string;
  reusesEnv?: boolean;
}

export function deriveFollowUpManifest(
  parent: Quest,
  options: DeriveFollowUpOptions = {},
): RelayManifest {
  const base = structuredClone(parent.spec);
  const { revision: _rev, commandsRedacted: _redacted, ...manifest } = base;
  const reusesEnv = options.reusesEnv ?? true;

  return {
    ...manifest,
    title: options.title?.trim() || `${manifest.title}（追加实验）`,
    goal: options.goal?.trim() || manifest.goal,
    context: options.context?.trim() || `基于已完成委托 ${parent.id} 的后续对照/追加实验。`,
    commit: options.commit?.trim() || manifest.commit,
    deadline: options.deadline?.trim() || manifest.deadline,
    parentQuestId: parent.id,
    ...(reusesEnv ? { reusesEnvFrom: parent.reusesEnvFrom ?? parent.id } : { reusesEnvFrom: undefined }),
  };
}
