import {
  API_PATHS,
  type ApiErrorCode,
  type ApiErrorResponse,
  type AuthMeResponse,
  type AuthUserResponse,
  type BootstrapRequest,
  type CancelQuestRequest,
  type ClaimQuestRequest,
  type CommentQuestRequest,
  type CommentQuestResponse,
  type CreateInviteRequest,
  type CreateInviteResponse,
  type CreateQuestRequest,
  type CreateTokenRequest,
  type CreateTokenResponse,
  type CreateWebhookRequest,
  type DeriveQuestRequest,
  type DraftSubmissionRequest,
  type FixQuestRequest,
  type GpuResponse,
  type GpusListResponse,
  type HealthResponse,
  type InvitesListResponse,
  type ListQuestsQuery,
  type LoginRequest,
  type PatchGpuRequest,
  type PrecheckQuestRequest,
  type PrecheckQuestResponse,
  type ProgressQuestRequest,
  type PublishQuestRequest,
  type QuestDetailResponse,
  type QuestMutationResponse,
  type QuestsListResponse,
  type RegisterRequest,
  type ReleaseQuestRequest,
  type ReturnQuestRequest,
  type ReviewQuestRequest,
  type SseEvent,
  type SubmitQuestRequest,
  type TestWebhookResponse,
  type TokensListResponse,
  type UpdateQuestRequest,
  type UpdateWebhookRequest,
  type UpsertGpuRequest,
  type UsersListResponse,
  type WebhookResponse,
  type WebhooksListResponse,
} from "../shared";

export class ApiError extends Error {
  status: number;
  code: ApiErrorCode | "NETWORK_ERROR";
  details?: unknown;
  next?: string;

  constructor(
    status: number,
    code: ApiErrorCode | "NETWORK_ERROR",
    message: string,
    details?: unknown,
    next?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.next = next;
  }
}

export function formatApiError(err: unknown): { message: string; next?: string } {
  if (err instanceof ApiError) {
    return { message: err.message, next: err.next };
  }
  if (err instanceof Error) {
    return { message: err.message || "请求失败，请稍后重试" };
  }
  return { message: "请求失败，请稍后重试" };
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    query?: Record<string, string | undefined>;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  let url = path;
  if (options.query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== "") {
        params.set(k, v);
      }
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "无法连接到协调整流服务器，请确认后端服务已启动。",
      undefined,
      "检查服务状态后重试（默认地址 http://127.0.0.1:8787）。",
    );
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!res.ok) {
    const errPayload = parsed as Partial<ApiErrorResponse> | undefined;
    if (errPayload?.error && typeof errPayload.error.message === "string") {
      throw new ApiError(
        res.status,
        errPayload.error.code ?? "INTERNAL_ERROR",
        errPayload.error.message,
        errPayload.error.details,
        errPayload.error.next,
      );
    }
    const fallbackMsg =
      res.status === 401
        ? "当前尚未登录或会话已失效，请重新入厅。"
        : res.status === 403
          ? "你没有执行此操作的权限。"
          : res.status === 404
            ? "未找到对应记录或你无权查看。"
            : res.status === 409
              ? "状态已被他人更新，请刷新后重试。"
              : `请求失败（HTTP ${res.status}）`;
    throw new ApiError(res.status, "INTERNAL_ERROR", fallbackMsg);
  }

  return parsed as T;
}

export const api = {
  // --- System ---
  getHealth: () => request<HealthResponse>(API_PATHS.health),

  // --- Auth & Directory ---
  getMe: () => request<AuthMeResponse>(API_PATHS.authMe),
  bootstrap: (body: BootstrapRequest) =>
    request<AuthUserResponse>(API_PATHS.authBootstrap, { method: "POST", body }),
  register: (body: RegisterRequest) =>
    request<AuthUserResponse>(API_PATHS.authRegister, { method: "POST", body }),
  login: (body: LoginRequest) =>
    request<AuthUserResponse>(API_PATHS.authLogin, { method: "POST", body }),
  logout: () => request<void>(API_PATHS.authLogout, { method: "POST" }),
  listUsers: () => request<UsersListResponse>(API_PATHS.users),

  // --- Invites (Admin) ---
  listInvites: () => request<InvitesListResponse>(API_PATHS.invites),
  createInvite: (body: CreateInviteRequest) =>
    request<CreateInviteResponse>(API_PATHS.invites, { method: "POST", body }),
  revokeInvite: (code: string) =>
    request<void>(API_PATHS.invite(code), { method: "DELETE" }),

  // --- Personal Tokens ---
  listTokens: () => request<TokensListResponse>(API_PATHS.tokens),
  createToken: (body: CreateTokenRequest) =>
    request<CreateTokenResponse>(API_PATHS.tokens, { method: "POST", body }),
  revokeToken: (id: string) =>
    request<void>(API_PATHS.token(id), { method: "DELETE" }),

  // --- GPUs ---
  listGpus: () => request<GpusListResponse>(API_PATHS.gpus),
  createGpu: (body: UpsertGpuRequest) =>
    request<GpuResponse>(API_PATHS.gpus, { method: "POST", body }),
  patchGpu: (id: string, body: PatchGpuRequest) =>
    request<GpuResponse>(API_PATHS.gpu(id), { method: "PATCH", body }),
  deleteGpu: (id: string) =>
    request<void>(API_PATHS.gpu(id), { method: "DELETE" }),

  // --- Quests ---
  listQuests: (query?: ListQuestsQuery) =>
    request<QuestsListResponse>(API_PATHS.quests, {
      query: query
        ? {
            state: query.state,
            q: query.q,
            mine: query.mine,
            fitGpuId: query.fitGpuId,
          }
        : undefined,
    }),
  getQuest: (id: string) => request<QuestDetailResponse>(API_PATHS.quest(id)),
  createQuest: (body: CreateQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.quests, { method: "POST", body }),
  updateQuest: (id: string, body: UpdateQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.quest(id), { method: "PATCH", body }),
  deleteDraftQuest: (id: string) =>
    request<void>(API_PATHS.quest(id), { method: "DELETE" }),
  publishQuest: (id: string, body: PublishQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questPublish(id), { method: "POST", body }),
  deriveQuest: (id: string, body: DeriveQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questDerive(id), { method: "POST", body }),
  precheckQuest: (id: string, body: PrecheckQuestRequest) =>
    request<PrecheckQuestResponse>(API_PATHS.questPrecheck(id), { method: "POST", body }),
  claimQuest: (id: string, body: ClaimQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questClaim(id), { method: "POST", body }),
  updateProgress: (id: string, body: ProgressQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questProgress(id), { method: "POST", body }),
  returnQuest: (id: string, body: ReturnQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questReturn(id), { method: "POST", body }),
  fixQuest: (id: string, body: FixQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questFix(id), { method: "POST", body }),
  draftSubmission: (id: string, body: DraftSubmissionRequest) =>
    request<QuestMutationResponse>(API_PATHS.questDraftSubmission(id), {
      method: "POST",
      body,
    }),
  submitQuest: (id: string, body: SubmitQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questSubmit(id), { method: "POST", body }),
  reviewQuest: (id: string, body: ReviewQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questReview(id), { method: "POST", body }),
  releaseQuest: (id: string, body: ReleaseQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questRelease(id), { method: "POST", body }),
  cancelQuest: (id: string, body: CancelQuestRequest) =>
    request<QuestMutationResponse>(API_PATHS.questCancel(id), { method: "POST", body }),
  commentQuest: (id: string, body: CommentQuestRequest) =>
    request<CommentQuestResponse>(API_PATHS.questComment(id), { method: "POST", body }),

  // --- Webhooks ---
  listWebhooks: () => request<WebhooksListResponse>(API_PATHS.webhooks),
  createWebhook: (body: CreateWebhookRequest) =>
    request<WebhookResponse>(API_PATHS.webhooks, { method: "POST", body }),
  updateWebhook: (id: string, body: UpdateWebhookRequest) =>
    request<WebhookResponse>(API_PATHS.webhook(id), { method: "PATCH", body }),
  deleteWebhook: (id: string) =>
    request<void>(API_PATHS.webhook(id), { method: "DELETE" }),
  testWebhook: (id: string) =>
    request<TestWebhookResponse>(API_PATHS.webhookTest(id), { method: "POST" }),
};

export type SseConnectionState = "idle" | "connecting" | "live" | "polling" | "reconnecting";

const POLL_INTERVAL_MS = 10_000;

export function subscribeEvents(handlers: {
  onEvent: (event: SseEvent) => void;
  onStatusChange: (status: SseConnectionState) => void;
  onPoll?: () => void;
}): () => void {
  handlers.onStatusChange("connecting");
  let closed = false;
  let source: EventSource | null = null;
  let pollTimer: number | null = null;
  let pollingActive = false;

  const stopPolling = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (pollingActive) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      pollingActive = false;
    }
  };

  const runPoll = () => {
    if (closed || document.visibilityState !== "visible") return;
    handlers.onPoll?.();
  };

  const onVisibilityChange = () => {
    if (!closed && document.visibilityState === "visible") {
      handlers.onPoll?.();
    }
  };

  const startPolling = () => {
    if (closed || pollingActive) return;
    if (source) {
      source.close();
      source = null;
    }
    pollingActive = true;
    handlers.onStatusChange("polling");
    pollTimer = window.setInterval(runPoll, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
  };

  const closeNow = () => {
    if (closed) return;
    closed = true;
    stopPolling();
    if (source) {
      source.close();
      source = null;
    }
  };

  const handlePayload = (raw: string, fallbackType?: SseEvent["type"]) => {
    if (closed) return;
    try {
      const data = JSON.parse(raw) as Partial<SseEvent>;
      const type = (data.type ?? fallbackType) as SseEvent["type"] | undefined;
      if (!type) return;
      if (type === "connected") {
        handlers.onStatusChange("live");
      }
      handlers.onEvent({ ...data, type } as SseEvent);
    } catch {
      // Ignore malformed keepalive frames
    }
  };

  const openSse = () => {
    if (closed) return;
    if (typeof EventSource === "undefined") {
      startPolling();
      return;
    }
    let openedOnce = false;
    const es = new EventSource(API_PATHS.eventsStream, { withCredentials: true });
    source = es;

    es.onopen = () => {
      if (closed) return;
      openedOnce = true;
      handlers.onStatusChange("live");
    };

    es.onerror = () => {
      if (closed) return;
      // Non-200 / HTTP 501 / non-SSE MIME immediately transitions to CLOSED or fails before opening:
      // fall back cleanly to 10s visibility-aware polling without reconnect spam.
      if (!openedOnce || es.readyState === EventSource.CLOSED) {
        startPolling();
      } else {
        handlers.onStatusChange("reconnecting");
      }
    };

    es.onmessage = (ev) => {
      handlePayload(ev.data);
    };

    const namedEvents: SseEvent["type"][] = [
      "connected",
      "ping",
      "quest.updated",
      "gpu.updated",
    ];
    for (const eventName of namedEvents) {
      es.addEventListener(eventName, (ev) => {
        handlePayload((ev as MessageEvent<string>).data, eventName);
      });
    }
  };

  // Probe lightweight /api/health first: if serverless runtime (e.g. Cloudflare Workers) is reported,
  // switch straight to 10s polling without triggering a browser 501 EventSource console error.
  void fetch(API_PATHS.health, { credentials: "include", headers: { Accept: "application/json" } })
    .then((res) => (res.ok ? (res.json() as Promise<Record<string, unknown>>) : null))
    .then((health) => {
      if (closed) return;
      if (health && health.runtime === "cloudflare-workers") {
        startPolling();
      } else {
        openSse();
      }
    })
    .catch(() => {
      if (!closed) openSse();
    });

  // Release HTTP/1.1 connection immediately on reload or full-page navigation to prevent 6-socket exhaustion
  window.addEventListener("pagehide", closeNow);
  window.addEventListener("beforeunload", closeNow);

  return () => {
    window.removeEventListener("pagehide", closeNow);
    window.removeEventListener("beforeunload", closeNow);
    closeNow();
  };
}
