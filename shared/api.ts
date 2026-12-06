import type { ReadinessReport } from "./relay-yaml";
import type {
  ClaimPlan,
  GpuAvailabilityStatus,
  GpuProfile,
  Invite,
  PersonalToken,
  PrecheckItem,
  PrecheckReport,
  PublisherPledges,
  Quest,
  QuestEvent,
  QuestEventType,
  QuestPhase,
  QuestState,
  RelayManifest,
  ReturnCategory,
  Submission,
  User,
  UserRole,
  WebhookConfig,
  WebhookEventType,
  WebhookProvider,
} from "./types";

export const API_PATHS = {
  // System, Remote MCP & Drop-in Skill
  health: "/api/health",
  mcp: "/mcp",
  skill: "/SKILL.md",
  datasetsExample: "/install/datasets.example.yaml",

  // Auth & Guild Directory
  authMe: "/api/auth/me",
  authBootstrap: "/api/auth/bootstrap",
  authRegister: "/api/auth/register",
  authLogin: "/api/auth/login",
  authLogout: "/api/auth/logout",
  users: "/api/users",

  // Invites
  invites: "/api/invites",
  invite: (code: string) => `/api/invites/${encodeURIComponent(code)}`,

  // Personal Agent Tokens
  tokens: "/api/tokens",
  token: (id: string) => `/api/tokens/${encodeURIComponent(id)}`,

  // Idle GPU Status Board
  gpus: "/api/gpus",
  gpu: (id: string) => `/api/gpus/${encodeURIComponent(id)}`,

  // Quests
  quests: "/api/quests",
  quest: (id: string) => `/api/quests/${encodeURIComponent(id)}`,
  questPublish: (id: string) => `/api/quests/${encodeURIComponent(id)}/publish`,
  questDerive: (id: string) => `/api/quests/${encodeURIComponent(id)}/derive`,
  questPrecheck: (id: string) => `/api/quests/${encodeURIComponent(id)}/precheck`,
  questClaim: (id: string) => `/api/quests/${encodeURIComponent(id)}/claim`,
  questProgress: (id: string) => `/api/quests/${encodeURIComponent(id)}/progress`,
  questReturn: (id: string) => `/api/quests/${encodeURIComponent(id)}/return`,
  questFix: (id: string) => `/api/quests/${encodeURIComponent(id)}/fix`,
  questDraftSubmission: (id: string) =>
    `/api/quests/${encodeURIComponent(id)}/draft-submission`,
  questSubmit: (id: string) => `/api/quests/${encodeURIComponent(id)}/submit`,
  questReview: (id: string) => `/api/quests/${encodeURIComponent(id)}/review`,
  questRelease: (id: string) => `/api/quests/${encodeURIComponent(id)}/release`,
  questCancel: (id: string) => `/api/quests/${encodeURIComponent(id)}/cancel`,
  questComment: (id: string) => `/api/quests/${encodeURIComponent(id)}/comment`,

  // Webhooks
  webhooks: "/api/webhooks",
  webhook: (id: string) => `/api/webhooks/${encodeURIComponent(id)}`,
  webhookTest: (id: string) => `/api/webhooks/${encodeURIComponent(id)}/test`,

  // Real-time SSE
  eventsStream: "/api/events/stream",
} as const;

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "HUMAN_APPROVAL_REQUIRED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_STATE"
  | "READINESS_FAILED"
  | "VALIDATION_ERROR"
  | "INTERNAL_ERROR";

export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
    next?: string;
  };
}

export interface HealthResponse {
  ok: true;
  service: "lab-relay";
  version: string;
  uptimeSec: number;
  db: "ok";
  time: string;
}

export type McpToolName =
  | "relay_status"
  | "relay_gpu"
  | "relay_draft"
  | "relay_report"
  | "relay_comment";

export type McpReportKind = "precheck" | "progress" | "return" | "submit";

export interface McpNextAction {
  actor: "human" | "agent";
  action: string;
  url?: string;
  hint: string;
}

// --- Auth DTOs ---

export interface AuthMeResponse {
  user: User | null;
  needsBootstrap: boolean;
}

export interface BootstrapRequest {
  username: string;
  displayName: string;
  password: string;
  title?: string;
}

export interface RegisterRequest {
  inviteCode: string;
  username: string;
  displayName: string;
  password: string;
  title?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface AuthUserResponse {
  user: User;
}

export interface UsersListResponse {
  users: User[];
}

// --- Invites DTOs ---

export interface InvitesListResponse {
  invites: Invite[];
}

export interface CreateInviteRequest {
  role?: UserRole;
  note?: string;
  expiresInHours?: number;
}

export interface CreateInviteResponse {
  invite: Invite;
}

// --- Personal Tokens DTOs ---

export interface TokensListResponse {
  tokens: PersonalToken[];
}

export interface CreateTokenRequest {
  name: string;
}

export interface CreateTokenResponse {
  token: PersonalToken;
  rawToken: string;
}

// --- GPUs DTOs ---

export interface GpusListResponse {
  gpus: GpuProfile[];
}

export interface UpsertGpuRequest {
  label?: string;
  gpuModel: string;
  gpuCount: number;
  vramGb: number;
  freeDiskGb: number;
  status: GpuAvailabilityStatus;
  note?: string;
  cachedDatasets: string[];
  visible?: boolean;
}

export type PatchGpuRequest = Partial<UpsertGpuRequest>;

export interface GpuResponse {
  gpu: GpuProfile;
}

// --- Quests DTOs ---

export interface ListQuestsQuery {
  state?: QuestState;
  q?: string;
  mine?: "owned" | "assigned" | "involved";
  fitGpuId?: string;
}

export interface QuestsListResponse {
  quests: Quest[];
}

export interface CreateQuestRequest {
  manifest?: RelayManifest;
  yaml?: string;
  pledges?: Partial<PublisherPledges>;
}

export interface UpdateQuestRequest {
  manifest?: RelayManifest;
  yaml?: string;
  pledges?: Partial<PublisherPledges>;
  version: number;
}

export interface QuestMutationResponse {
  quest: Quest;
  readiness?: ReadinessReport;
  next?: string;
}

export interface QuestDetailResponse {
  quest: Quest;
  events: QuestEvent[];
  readiness: ReadinessReport;
}

export interface PublishQuestRequest {
  pledges?: PublisherPledges;
  version: number;
}

export interface DeriveQuestRequest {
  title?: string;
  goal?: string;
  context?: string;
  commit?: string;
  deadline?: string;
  reusesEnv?: boolean;
}

export interface PrecheckQuestRequest {
  gpuProfileId?: string;
  passed: boolean;
  items: PrecheckItem[];
  cachedDatasetHits?: string[];
  missingDatasets?: string[];
  summary: string;
}

export interface PrecheckQuestResponse {
  quest: Quest;
  precheck: PrecheckReport;
  next?: string;
}

export interface ClaimQuestRequest {
  gpuProfileId?: string;
  plan: ClaimPlan;
  note?: string;
  version: number;
}

export interface ProgressQuestRequest {
  phase: QuestPhase;
  percent?: number;
  step?: string;
  checkpoint?: string;
  note?: string;
  version?: number;
}

export interface ReturnQuestRequest {
  category: ReturnCategory;
  phase?: QuestPhase;
  reason: string;
  logExcerpt?: string;
  version?: number;
}

export interface FixQuestRequest {
  fixedCommit?: string;
  fixNote: string;
  updatedManifest?: RelayManifest;
  updatedYaml?: string;
  version: number;
}

export type SubmissionDraftPayload = Omit<
  Submission,
  "status" | "draftedBy" | "draftedAt" | "draftedVia" | "submittedBy" | "submittedAt"
>;

export interface DraftSubmissionRequest {
  submission: SubmissionDraftPayload;
  version?: number;
}

export interface SubmitQuestRequest {
  submission?: SubmissionDraftPayload;
  version: number;
}

export interface ReviewQuestRequest {
  decision: "accept" | "request_changes";
  note?: string;
  reason?: string;
  version: number;
}

export interface ReleaseQuestRequest {
  reason: string;
  version: number;
}

export interface CancelQuestRequest {
  reason?: string;
  version: number;
}

export interface CommentQuestRequest {
  body: string;
}

export interface CommentQuestResponse {
  event: QuestEvent;
}

// --- Webhooks DTOs ---

export interface WebhooksListResponse {
  webhooks: WebhookConfig[];
}

export interface CreateWebhookRequest {
  name: string;
  provider: WebhookProvider;
  url: string;
  secret?: string;
  events: WebhookEventType[];
  enabled?: boolean;
}

export interface UpdateWebhookRequest {
  name?: string;
  provider?: WebhookProvider;
  url?: string;
  secret?: string;
  events?: WebhookEventType[];
  enabled?: boolean;
}

export interface WebhookResponse {
  webhook: WebhookConfig;
}

export interface TestWebhookResponse {
  ok: boolean;
  statusCode: number | null;
  error?: string;
}

// --- SSE Real-time Event Stream ---

export type SseEvent =
  | {
      type: "connected";
      userId: string;
      serverTime: string;
    }
  | {
      type: "ping";
      serverTime: string;
    }
  | {
      type: "quest.updated";
      questId: string;
      state: QuestState;
      version: number;
      eventType: QuestEventType;
      actorId: string;
      summary: string;
      ts: string;
    }
  | {
      type: "gpu.updated";
      gpuId: string;
      userId: string;
      status: GpuAvailabilityStatus;
      ts: string;
    };
