export type UserRole = "admin" | "member";

export type ActorVia = "human" | "agent";

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  title?: string;
  createdAt: string;
}

export interface Invite {
  code: string;
  createdBy: string;
  createdByName?: string;
  role: UserRole;
  note?: string;
  expiresAt: string;
  usedBy: string | null;
  usedByName?: string | null;
  usedAt: string | null;
  createdAt: string;
}

export interface PersonalToken {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type GpuAvailabilityStatus = "idle_now" | "idle_nights" | "queued" | "busy";

export interface GpuProfile {
  id: string;
  userId: string;
  ownerName?: string;
  label?: string;
  gpuModel: string;
  gpuCount: number;
  vramGb: number;
  freeDiskGb: number;
  status: GpuAvailabilityStatus;
  note?: string;
  cachedDatasets: string[];
  visible: boolean;
  updatedAt: string;
  updatedVia: ActorVia;
}

export type DependencyKind = "public_dataset" | "private_data";

export interface Dependency {
  kind: DependencyKind;
  id: string;
  name?: string;
  version: string;
  sizeGb?: number;
  sizeLabel: string;
  uri?: string;
  access?: string;
  envVar?: string;
  redacted?: boolean;
}

export type QuestMode = "open" | "directed";

export type DeliverKind = "pr" | "link" | "other";

export interface GpuRequirement {
  type: string;
  count: number;
  vramGb: number;
  diskGb: number;
  estHours: number;
  maxHours: number;
  resumable: boolean;
  basis: string;
  humanEffort: string;
}

export interface QuestCommands {
  prepare?: string;
  smoke: string;
  run: string;
  verify?: string;
}

export interface SmokeReference {
  summary: string;
  maxMinutes?: number;
  metrics?: Record<string, [number, number] | string>;
}

export interface DeliveryTarget {
  kind: DeliverKind;
  target: string;
  branch?: string;
  note?: string;
}

export interface AcceptanceItem {
  text: string;
  check?: string;
}

export interface RelayManifest {
  schemaVersion?: number;
  title: string;
  goal: string;
  context: string;
  commit: string;
  repoUrl: string;
  env: string;
  gpu: GpuRequirement;
  inputs: Dependency[];
  commands: QuestCommands;
  smokeRef: SmokeReference;
  deliver: DeliveryTarget;
  acceptance: AcceptanceItem[];
  deadline: string;
  thanks?: string;
  mode: QuestMode;
  targetUserId?: string;
  parentQuestId?: string;
  reusesEnvFrom?: string;
  adjustable?: string[];
  fixed?: string[];
}

export interface QuestSpec extends RelayManifest {
  revision: number;
  commandsRedacted?: boolean;
}

export interface PublisherPledges {
  codeDebuggedAndSmokePassed: boolean;
  dependenciesAccessible: boolean;
}

export type QuestState =
  | "draft"
  | "open"
  | "claimed"
  | "reviewing"
  | "done"
  | "cancelled";

export type QuestPhase =
  | "preparing"
  | "queued"
  | "smoking"
  | "running"
  | "collecting";

export type QuestFlag = "returned" | "paused";

export type ClaimPlan = "immediate" | "queued" | "tonight" | "weekend";

export type PrecheckStatus = "pass" | "warn" | "fail";

export interface PrecheckItem {
  name: string;
  status: PrecheckStatus;
  detail: string;
  cachedLocalPath?: string;
}

export interface PrecheckReport {
  id: string;
  actorId: string;
  actorName?: string;
  gpuProfileId?: string;
  passed: boolean;
  items: PrecheckItem[];
  cachedDatasetHits: string[];
  missingDatasets: string[];
  summary: string;
  createdAt: string;
  via: ActorVia;
}

export type ReturnCategory =
  | "code_error"
  | "env_error"
  | "smoke_mismatch"
  | "oom"
  | "data_access"
  | "estimate_exceeded"
  | "other";

export interface ReturnInfo {
  category: ReturnCategory;
  phase: QuestPhase;
  reason: string;
  logExcerpt?: string;
  returnedBy: string;
  returnedAt: string;
  via: ActorVia;
  resolvedAt?: string | null;
  fixedCommit?: string | null;
  fixNote?: string | null;
}

export interface AcceptanceCheckResult {
  index: number;
  text: string;
  passed: boolean;
  evidence?: string;
}

export interface Submission {
  status: "draft" | "submitted";
  deliverKind: DeliverKind;
  artifactUrl: string;
  summary: string;
  actualCommit: string;
  gpuUsed: string;
  actualGpuHours?: number;
  metrics?: Record<string, string | number>;
  acceptanceChecks: AcceptanceCheckResult[];
  adjustments?: string[];
  draftedBy?: string;
  draftedAt?: string;
  draftedVia?: ActorVia;
  submittedBy?: string | null;
  submittedAt?: string | null;
}

export interface QuestProgress {
  phase: QuestPhase;
  percent?: number;
  step?: string;
  checkpoint?: string;
  note?: string;
  updatedAt: string;
  updatedVia: ActorVia;
}

export type QuestEventType =
  | "created"
  | "updated"
  | "derived"
  | "published"
  | "precheck"
  | "claimed"
  | "progress"
  | "returned"
  | "fixed"
  | "paused"
  | "resumed"
  | "submission_drafted"
  | "submitted"
  | "changes_requested"
  | "accepted"
  | "released"
  | "cancelled"
  | "comment";

export interface QuestEvent {
  id: string;
  questId: string;
  actorId: string;
  actorName?: string;
  type: QuestEventType;
  summary: string;
  payload?: Record<string, unknown>;
  via: ActorVia;
  createdAt: string;
}

export type WebhookProvider = "feishu" | "generic";

export type WebhookEventType =
  | "quest_published"
  | "quest_returned"
  | "quest_submitted"
  | "gpu_idle";

export interface WebhookConfig {
  id: string;
  userId: string;
  name: string;
  provider: WebhookProvider;
  url: string;
  hasSecret: boolean;
  events: WebhookEventType[];
  enabled: boolean;
  lastTriggeredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Quest {
  id: string;
  ownerId: string;
  ownerName?: string;
  assigneeId: string | null;
  assigneeName?: string | null;
  assigneeGpuId?: string | null;
  state: QuestState;
  phase: QuestPhase | null;
  flags: QuestFlag[];
  claimPlan: ClaimPlan | null;
  claimNote?: string | null;
  version: number;
  spec: QuestSpec;
  pledges: PublisherPledges;
  parentQuestId: string | null;
  reusesEnvFrom: string | null;
  latestPrecheck: PrecheckReport | null;
  returnInfo: ReturnInfo | null;
  progress: QuestProgress | null;
  submission: Submission | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  redactedForViewer?: boolean;
}

export function normalizeDatasetId(id: string): string {
  return id.trim().toLowerCase();
}

export function getQuestGpuHours(gpu: Pick<GpuRequirement, "count" | "estHours">): number {
  return Math.round(gpu.count * gpu.estHours * 10) / 10;
}
