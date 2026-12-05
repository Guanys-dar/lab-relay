import {
  getQuestGpuHours,
  matchQuestToGpu,
  normalizeDatasetId,
  type ClaimPlan,
  type DeliverKind,
  type GpuAvailabilityStatus,
  type GpuMatchResult,
  type GpuProfile,
  type Quest,
  type QuestEventType,
  type QuestPhase,
  type QuestState,
  type ReturnCategory,
  type WebhookEventType,
} from "../../shared";

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 45) return "刚刚";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.round(diffHour / 24);
  if (diffDay < 14) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}月${dd}日 ${hh}:${mi}`;
}

export function formatDeadline(deadline: string): { label: string; urgent: boolean } {
  const trimmed = deadline.trim();
  if (!trimmed) return { label: "未设定", urgent: false };
  const ts = Date.parse(trimmed.length === 10 ? `${trimmed}T23:59:59` : trimmed);
  if (Number.isNaN(ts)) return { label: trimmed, urgent: false };
  const d = new Date(ts);
  const label = `${d.getMonth() + 1}月${d.getDate()}日`;
  const daysLeft = (ts - Date.now()) / (1000 * 60 * 60 * 24);
  return { label, urgent: daysLeft <= 3 && daysLeft >= -30 };
}

export function formatDiskGb(gb: number): string {
  if (!Number.isFinite(gb)) return "—";
  if (gb >= 1000) {
    const tb = Math.round((gb / 1000) * 10) / 10;
    return `${tb} TB`;
  }
  return `${Math.round(gb)} GB`;
}

export function formatVersionTag(version: string): string {
  const trimmed = version.trim();
  if (!trimmed) return "";
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

export function formatGpuHours(quest: Quest): string {
  const hrs = getQuestGpuHours(quest.spec.gpu);
  return `${hrs} 卡时`;
}

export function formatDatasetLedgerSummary(quest: Quest): {
  primary: string;
  sizeText: string;
  hasPublic: boolean;
} {
  const inputs = quest.spec.inputs;
  if (!inputs || inputs.length === 0) {
    return { primary: "仅代码仓库", sizeText: "", hasPublic: false };
  }
  const pub = inputs.filter((d) => d.kind === "public_dataset");
  const priv = inputs.filter((d) => d.kind === "private_data");
  const totalGb = inputs.reduce(
    (sum, d) => sum + (typeof d.sizeGb === "number" && Number.isFinite(d.sizeGb) ? d.sizeGb : 0),
    0,
  );
  const sizeText =
    totalGb > 0
      ? formatDiskGb(totalGb)
      : inputs.length === 1
        ? inputs[0].sizeLabel
        : `${inputs.length} 项依赖`;

  if (pub.length === 1 && priv.length === 0) {
    return { primary: pub[0].name || pub[0].id, sizeText, hasPublic: true };
  }
  if (pub.length >= 1) {
    const suffix = inputs.length > 1 ? ` 等 ${inputs.length} 项` : "";
    return {
      primary: `${pub[0].name || pub[0].id}${suffix}`,
      sizeText,
      hasPublic: true,
    };
  }
  return {
    primary: priv.length === 1 ? `私有数据` : `私有数据 ${priv.length} 项`,
    sizeText,
    hasPublic: false,
  };
}

export const GPU_STATUS_META: Record<
  GpuAvailabilityStatus,
  { label: string; short: string; icon: string; tone: "pine" | "slate" | "ochre" | "muted" }
> = {
  idle_now: { label: "此刻空闲", short: "此刻空闲", icon: "●", tone: "pine" },
  idle_nights: { label: "夜间常空", short: "夜间常空", icon: "☽", tone: "slate" },
  queued: { label: "需排队", short: "需排队", icon: "⏳", tone: "ochre" },
  busy: { label: "暂忙", short: "暂忙", icon: "○", tone: "muted" },
};

export const PHASE_LABELS: Record<QuestPhase, string> = {
  preparing: "准备环境",
  queued: "排入队列",
  smoking: "冒烟验证",
  running: "正式运行",
  collecting: "整理交付",
};

export const PHASE_SEAL_LABELS: Record<QuestPhase, string> = {
  preparing: "准备",
  queued: "已排",
  smoking: "冒烟",
  running: "运行",
  collecting: "整理",
};

export const STATE_LABELS: Record<QuestState, string> = {
  draft: "草稿",
  open: "待接取",
  claimed: "进行中",
  reviewing: "待验收",
  done: "已结案",
  cancelled: "已撤下",
};

export const CLAIM_PLAN_LABELS: Record<ClaimPlan, { label: string; sub: string }> = {
  immediate: { label: "立刻开跑", sub: "显卡此刻空着，马上拉环境" },
  queued: { label: "排入队列", sub: "已交集群排队，轮到自动跑" },
  tonight: { label: "预计今晚", sub: "今晚下班或夜间集群空闲时启动" },
  weekend: { label: "周末空闲", sub: "周末集中空闲卡时跑完" },
};

export const RETURN_CATEGORY_LABELS: Record<ReturnCategory, string> = {
  code_error: "代码报错",
  env_error: "环境依赖问题",
  smoke_mismatch: "冒烟偏离参考区间",
  oom: "显存 OOM / 资源超估",
  data_access: "数据获取 / 权限未开",
  estimate_exceeded: "耗时远超预估",
  other: "其他异常",
};

export const DELIVER_KIND_LABELS: Record<DeliverKind, string> = {
  pr: "GitHub PR",
  link: "结果链接",
  other: "约定方式",
};

export const EVENT_TYPE_LABELS: Record<QuestEventType, string> = {
  created: "起草委托",
  updated: "更新规格",
  derived: "派生追加",
  published: "正式发布",
  precheck: "只读自查",
  claimed: "接取委托",
  progress: "进度汇报",
  returned: "报错退回",
  fixed: "修复通知",
  paused: "暂停执行",
  resumed: "恢复运行",
  submission_drafted: "交付草稿",
  submitted: "提交结果",
  changes_requested: "要求补充",
  accepted: "验收结案",
  released: "释放回板",
  cancelled: "撤下委托",
  comment: "同门留言",
};

export const WEBHOOK_EVENT_META: Record<
  WebhookEventType,
  { label: string; desc: string }
> = {
  quest_published: {
    label: "新委托发布",
    desc: "有新实验挂上委托板或指名给你时通知",
  },
  quest_returned: {
    label: "委托报错被退回",
    desc: "冒险者或 Agent 遇错附日志退回时立即提醒",
  },
  quest_submitted: {
    label: "结果已提交待验收",
    desc: "冒险者提交交付物等待验收时通知",
  },
  gpu_idle: {
    label: "有同门显卡切换为空闲",
    desc: "可见算力卡切换为「此刻空闲」时提醒",
  },
};

export interface TurnInfo {
  isTurn: boolean;
  reason: string;
  priority: number;
}

export function getTurnInfo(quest: Quest, userId: string | null | undefined): TurnInfo {
  if (!userId) return { isTurn: false, reason: "", priority: 99 };
  const isOwner = quest.ownerId === userId;
  const isAssignee = quest.assigneeId === userId;

  if (quest.state === "claimed" && quest.flags.includes("returned") && isOwner) {
    return { isTurn: true, reason: "运行报错已退回，请查看日志并修复", priority: 1 };
  }
  if (quest.state === "claimed" && quest.flags.includes("paused") && isOwner) {
    return { isTurn: true, reason: "委托已暂停，待你决定继续或撤下", priority: 2 };
  }
  if (quest.state === "reviewing" && isOwner) {
    return { isTurn: true, reason: "结果已提交，请对照验收清单结案", priority: 2 };
  }
  if (
    quest.state === "open" &&
    quest.spec.mode === "directed" &&
    quest.spec.targetUserId === userId
  ) {
    return { isTurn: true, reason: "指名给你的委托，待确认接取", priority: 3 };
  }
  if (
    quest.state === "claimed" &&
    isAssignee &&
    !quest.flags.includes("returned") &&
    quest.submission?.status === "draft"
  ) {
    return { isTurn: true, reason: "交付草稿已就绪，核对后可正式提交", priority: 3 };
  }
  if (quest.state === "draft" && isOwner) {
    return { isTurn: true, reason: "草稿待核对就绪清单并发布", priority: 4 };
  }
  return { isTurn: false, reason: "", priority: 99 };
}

export interface ViewerQuestMatch {
  bestGpu: GpuProfile | null;
  bestMatch: GpuMatchResult | null;
  peerCachedOwners: string[];
  matchedPeerCount: number;
}

export function evaluateViewerQuestMatch(
  quest: Quest,
  myGpus: GpuProfile[],
  allGpus: GpuProfile[],
): ViewerQuestMatch {
  let bestGpu: GpuProfile | null = null;
  let bestMatch: GpuMatchResult | null = null;

  for (const gpu of myGpus) {
    const m = matchQuestToGpu(quest, gpu);
    if (!bestMatch || m.score > bestMatch.score) {
      bestGpu = gpu;
      bestMatch = m;
    }
  }

  const publicDeps = quest.spec.inputs.filter((d) => d.kind === "public_dataset");
  const publicIds = new Set(publicDeps.map((d) => normalizeDatasetId(d.id)));
  const peerCachedOwners: string[] = [];
  let matchedPeerCount = 0;

  for (const gpu of allGpus) {
    if (!gpu.visible) continue;
    const m = matchQuestToGpu(quest, gpu);
    if (m.hardwareFit && gpu.userId !== quest.ownerId) {
      matchedPeerCount += 1;
    }
    if (publicIds.size > 0) {
      const hasHit = gpu.cachedDatasets.some((c) => publicIds.has(normalizeDatasetId(c)));
      if (hasHit && gpu.ownerName && !peerCachedOwners.includes(gpu.ownerName)) {
        peerCachedOwners.push(gpu.ownerName);
      }
    }
  }

  return { bestGpu, bestMatch, peerCachedOwners, matchedPeerCount };
}

const AVATAR_PALETTE = [
  { bg: "#24664B", text: "#F5FBF8" }, // Pine
  { bg: "#2E5673", text: "#F3F8FB" }, // Slate
  { bg: "#8A6228", text: "#FDF9F0" }, // Brass-brown
  { bg: "#8E2E28", text: "#FDF4F2" }, // Crimson
];

export function getAvatarColor(seed: string): { bg: string; text: string } {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function getInitialChar(displayName: string): string {
  const clean = displayName.trim();
  if (!clean) return "员";
  return clean.slice(0, 1).toUpperCase();
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/yaml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
