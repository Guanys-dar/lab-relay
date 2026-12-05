import {
  API_PATHS,
  matchQuestToGpu,
  type ApiErrorCode,
  type ApiErrorResponse,
  type AuthMeResponse,
  type CommentQuestRequest,
  type CommentQuestResponse,
  type CreateQuestRequest,
  type DeriveQuestRequest,
  type DraftSubmissionRequest,
  type GpuMatchResult,
  type GpuProfile,
  type GpuResponse,
  type GpusListResponse,
  type ListQuestsQuery,
  type PatchGpuRequest,
  type PauseQuestRequest,
  type PrecheckQuestRequest,
  type PrecheckQuestResponse,
  type ProgressQuestRequest,
  type Quest,
  type QuestDetailResponse,
  type QuestMutationResponse,
  type QuestsListResponse,
  type ReturnQuestRequest,
  type UpdateQuestRequest,
  type UpsertGpuRequest,
  type User,
  type UsersListResponse,
} from "../shared";
import {
  boardWebUrl,
  normalizeBaseUrl,
  questWebUrl,
  resolveConfig,
  type ResolveConfigOverrides,
} from "./config";

export type RelayClientErrorCode = ApiErrorCode | "NETWORK_ERROR" | "INVALID_RESPONSE" | "CONFIG_ERROR";

export class RelayApiError extends Error {
  readonly status: number;
  readonly code: RelayClientErrorCode;
  readonly details?: unknown;
  readonly next?: string;

  constructor(params: {
    status: number;
    code: RelayClientErrorCode;
    message: string;
    details?: unknown;
    next?: string;
  }) {
    super(params.message);
    this.name = "RelayApiError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
    this.next = params.next;
  }

  toJSON() {
    return {
      status: this.status,
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
      ...(this.next ? { next: this.next } : {}),
    };
  }
}

export interface RelayClientOptions {
  url: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface TodoQuestEntry {
  quest: Quest;
  webUrl: string;
  next: string;
  match?: GpuMatchResult;
}

export interface TodoSummary {
  user: User;
  drafts: TodoQuestEntry[];
  returnedToMe: TodoQuestEntry[];
  reviewingMine: TodoQuestEntry[];
  assignedActive: TodoQuestEntry[];
  assignedWaitingFix: TodoQuestEntry[];
  directedToMe: TodoQuestEntry[];
  matchingOpen: TodoQuestEntry[];
  myGpus: GpuProfile[];
}

function isApiErrorBody(value: unknown): value is ApiErrorResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const err = (value as Record<string, unknown>).error;
  if (typeof err !== "object" || err === null || Array.isArray(err)) return false;
  const rec = err as Record<string, unknown>;
  return typeof rec.code === "string" && typeof rec.message === "string";
}

export class RelayClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: RelayClientOptions) {
    const cleanUrl = normalizeBaseUrl(options.url);
    if (!cleanUrl) {
      throw new RelayApiError({
        status: 0,
        code: "CONFIG_ERROR",
        message: "未配置 Lab Relay 服务地址（RELAY_URL）",
        next: "请先运行 `npm run cli -- login --url <服务地址> --token <个人令牌>`，或设置环境变量 RELAY_URL 与 RELAY_TOKEN。",
      });
    }
    this.baseUrl = cleanUrl;
    this.token = options.token?.trim() ?? "";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  questUrl(questId: string): string {
    return questWebUrl(this.baseUrl, questId);
  }

  boardUrl(route = ""): string {
    return boardWebUrl(this.baseUrl, route);
  }

  private async request<T>(
    method: string,
    apiPath: string,
    body?: unknown,
    query?: Record<string, string | undefined>,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${apiPath}`);
    if (query) {
      for (const [key, val] of Object.entries(query)) {
        if (val !== undefined && val !== "") {
          url.searchParams.set(key, val);
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "lab-relay-agent/2.0.0",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RelayApiError({
        status: 0,
        code: "NETWORK_ERROR",
        message: `无法连接到 Lab Relay 服务端（${this.baseUrl}）：${msg}`,
        next: "请确认 Lab Relay 服务端已启动，且 RELAY_URL 地址正确。",
      });
    }

    const text = await res.text();
    let parsed: unknown = undefined;
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        if (!res.ok) {
          throw new RelayApiError({
            status: res.status,
            code: "INVALID_RESPONSE",
            message: `服务端返回非 JSON 错误（HTTP ${res.status}）：${text.slice(0, 200)}`,
          });
        }
        throw new RelayApiError({
          status: res.status,
          code: "INVALID_RESPONSE",
          message: `服务端返回了无法解析的 JSON（HTTP ${res.status}）`,
        });
      }
    }

    if (!res.ok) {
      if (isApiErrorBody(parsed)) {
        throw new RelayApiError({
          status: res.status,
          code: parsed.error.code,
          message: parsed.error.message,
          details: parsed.error.details,
          next: parsed.error.next,
        });
      }
      throw new RelayApiError({
        status: res.status,
        code: res.status === 401 ? "UNAUTHORIZED" : res.status === 403 ? "FORBIDDEN" : "INTERNAL_ERROR",
        message: `请求 ${method} ${apiPath} 失败（HTTP ${res.status}）`,
        details: parsed,
      });
    }

    return parsed as T;
  }

  // --- Auth & Directory ---

  getMe(): Promise<AuthMeResponse> {
    return this.request<AuthMeResponse>("GET", API_PATHS.authMe);
  }

  listUsers(): Promise<UsersListResponse> {
    return this.request<UsersListResponse>("GET", API_PATHS.users);
  }

  // --- GPUs ---

  listGpus(): Promise<GpusListResponse> {
    return this.request<GpusListResponse>("GET", API_PATHS.gpus);
  }

  createGpu(req: UpsertGpuRequest): Promise<GpuResponse> {
    return this.request<GpuResponse>("POST", API_PATHS.gpus, req);
  }

  updateGpu(id: string, req: PatchGpuRequest): Promise<GpuResponse> {
    return this.request<GpuResponse>("PATCH", API_PATHS.gpu(id), req);
  }

  deleteGpu(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>("DELETE", API_PATHS.gpu(id));
  }

  async syncGpu(
    req: UpsertGpuRequest & { gpuProfileId?: string },
  ): Promise<{ gpu: GpuProfile; action: "created" | "updated" }> {
    const { gpuProfileId, ...payload } = req;

    if (gpuProfileId) {
      const updated = await this.updateGpu(gpuProfileId, payload);
      return { gpu: updated.gpu, action: "updated" };
    }

    const [me, gpusRes] = await Promise.all([this.getMe(), this.listGpus()]);
    const userId = me.user?.id;
    const myGpus = userId ? gpusRes.gpus.filter((g) => g.userId === userId) : [];

    let target: GpuProfile | undefined;
    if (payload.label) {
      target = myGpus.find((g) => g.label === payload.label);
    }
    if (!target && myGpus.length === 1) {
      target = myGpus[0];
    }
    if (!target && myGpus.length > 1) {
      target = myGpus.find(
        (g) => g.gpuModel.toLowerCase() === payload.gpuModel.toLowerCase(),
      );
    }

    if (target) {
      const updated = await this.updateGpu(target.id, payload);
      return { gpu: updated.gpu, action: "updated" };
    }

    const created = await this.createGpu(payload);
    return { gpu: created.gpu, action: "created" };
  }

  // --- Quests ---

  listQuests(query?: ListQuestsQuery): Promise<QuestsListResponse> {
    return this.request<QuestsListResponse>("GET", API_PATHS.quests, undefined, {
      state: query?.state,
      q: query?.q,
      mine: query?.mine,
      fitGpuId: query?.fitGpuId,
    });
  }

  getQuest(id: string): Promise<QuestDetailResponse> {
    return this.request<QuestDetailResponse>("GET", API_PATHS.quest(id));
  }

  createQuest(req: CreateQuestRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("POST", API_PATHS.quests, req);
  }

  updateQuest(id: string, req: UpdateQuestRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("PATCH", API_PATHS.quest(id), req);
  }

  deriveQuest(parentId: string, req: DeriveQuestRequest = {}): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("POST", API_PATHS.questDerive(parentId), req);
  }

  submitPrecheck(id: string, req: PrecheckQuestRequest): Promise<PrecheckQuestResponse> {
    return this.request<PrecheckQuestResponse>("POST", API_PATHS.questPrecheck(id), req);
  }

  updateProgress(id: string, req: ProgressQuestRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("POST", API_PATHS.questProgress(id), req);
  }

  returnQuest(id: string, req: ReturnQuestRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("POST", API_PATHS.questReturn(id), req);
  }

  pauseQuest(id: string, req: PauseQuestRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>("POST", API_PATHS.questPause(id), req);
  }

  draftSubmission(id: string, req: DraftSubmissionRequest): Promise<QuestMutationResponse> {
    return this.request<QuestMutationResponse>(
      "POST",
      API_PATHS.questDraftSubmission(id),
      req,
    );
  }

  commentQuest(id: string, req: CommentQuestRequest): Promise<CommentQuestResponse> {
    return this.request<CommentQuestResponse>("POST", API_PATHS.questComment(id), req);
  }

  // --- Composite Helpers ---

  async getTodoSummary(fallbackGpu?: GpuProfile): Promise<TodoSummary> {
    const me = await this.getMe();
    if (!me.user) {
      throw new RelayApiError({
        status: 401,
        code: "UNAUTHORIZED",
        message: "当前令牌未认证或已失效",
        next: "请在网页端「接入 Agent」重新签发个人访问令牌，并运行 `lab-relay login`。",
      });
    }

    const [questsRes, gpusRes] = await Promise.all([this.listQuests(), this.listGpus()]);
    const user = me.user;
    const myGpus = gpusRes.gpus.filter((g) => g.userId === user.id);
    const matchGpus = myGpus.length > 0 ? myGpus : fallbackGpu ? [fallbackGpu] : [];

    const drafts: TodoQuestEntry[] = [];
    const returnedToMe: TodoQuestEntry[] = [];
    const reviewingMine: TodoQuestEntry[] = [];
    const assignedActive: TodoQuestEntry[] = [];
    const assignedWaitingFix: TodoQuestEntry[] = [];
    const directedToMe: TodoQuestEntry[] = [];
    const matchingOpen: TodoQuestEntry[] = [];

    for (const quest of questsRes.quests) {
      const webUrl = this.questUrl(quest.id);

      if (quest.ownerId === user.id) {
        if (quest.state === "draft") {
          drafts.push({
            quest,
            webUrl,
            next: `草稿待发布：请在网页确认两项承诺并点击「发布委托」→ ${webUrl}`,
          });
        } else if (quest.state === "claimed" && quest.flags.includes("returned")) {
          returnedToMe.push({
            quest,
            webUrl,
            next: `实验被退回（${quest.returnInfo?.category ?? "error"}）：请根据日志修复并推送新 commit，再到网页点击「已修复，通知重跑」→ ${webUrl}`,
          });
        } else if (quest.state === "reviewing") {
          reviewingMine.push({
            quest,
            webUrl,
            next: `冒险者已提交结果，请在网页逐项核验并点击「确认验收」或「要求补充」→ ${webUrl}`,
          });
        }
        continue;
      }

      if (quest.assigneeId === user.id && quest.state === "claimed") {
        if (quest.flags.includes("returned")) {
          assignedWaitingFix.push({
            quest,
            webUrl,
            next: `已退回给委托人修复，等待对方推送新提交并点击「已修复」→ ${webUrl}`,
          });
        } else if (quest.submission?.status === "draft") {
          assignedActive.push({
            quest,
            webUrl,
            next: `交付草稿已就绪，请在网页复核验收项并点击「提交结果」→ ${webUrl}`,
          });
        } else {
          assignedActive.push({
            quest,
            webUrl,
            next: `可执行 \`lab-relay run ${quest.id}\` 按先冒烟后运行的顺序推进，并在网页跟进 → ${webUrl}`,
          });
        }
        continue;
      }

      if (quest.state === "open") {
        const bestMatch = pickBestGpuMatch(quest, matchGpus);
        if (quest.spec.mode === "directed" && quest.spec.targetUserId === user.id) {
          directedToMe.push({
            quest,
            webUrl,
            ...(bestMatch ? { match: bestMatch } : {}),
            next: `指名委托待响应：可先运行 \`lab-relay check ${quest.id}\`，再到网页决定接取或婉拒 → ${webUrl}`,
          });
        } else if (bestMatch && bestMatch.compatible) {
          matchingOpen.push({
            quest,
            webUrl,
            match: bestMatch,
            next: `${bestMatch.summary}；可先执行 \`lab-relay check ${quest.id}\`，再到网页点击「接取委托」→ ${webUrl}`,
          });
        }
      }
    }

    matchingOpen.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));

    return {
      user,
      drafts,
      returnedToMe,
      reviewingMine,
      assignedActive,
      assignedWaitingFix,
      directedToMe,
      matchingOpen,
      myGpus,
    };
  }
}

export function pickBestGpuMatch(
  quest: Quest,
  gpus: GpuProfile[],
): GpuMatchResult | undefined {
  let best: GpuMatchResult | undefined;
  for (const gpu of gpus) {
    const res = matchQuestToGpu(quest, gpu);
    if (!best || res.score > best.score) {
      best = res;
    }
  }
  return best;
}

export function createClientFromConfig(
  overrides: ResolveConfigOverrides = {},
  extra?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): RelayClient {
  const cfg = resolveConfig(overrides);
  if (!cfg.url) {
    throw new RelayApiError({
      status: 0,
      code: "CONFIG_ERROR",
      message: "未配置 Lab Relay 服务地址（RELAY_URL）",
      next: "请运行 `npm run cli -- login --url http://127.0.0.1:8787 --token <个人令牌>`，或设置环境变量 RELAY_URL 与 RELAY_TOKEN。",
    });
  }
  if (!cfg.token) {
    throw new RelayApiError({
      status: 0,
      code: "CONFIG_ERROR",
      message: "未配置 Lab Relay 个人访问令牌（RELAY_TOKEN）",
      next: `请在网页端 ${boardWebUrl(cfg.url, "agent")} 生成个人令牌后运行 \`npm run cli -- login --url ${cfg.url} --token <令牌>\`，或设置环境变量 RELAY_TOKEN。`,
    });
  }
  return new RelayClient({
    url: cfg.url,
    token: cfg.token,
    fetchImpl: extra?.fetchImpl,
    timeoutMs: extra?.timeoutMs,
  });
}
