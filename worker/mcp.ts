import {
  evaluateReadiness,
  matchQuestToGpu,
  parseRelayYaml,
  redactQuestForViewer,
  scanForSecretsAndPaths,
  type DeliverKind,
  type GpuMatchResult,
  type GpuProfile,
  type McpNextAction,
  type McpReportKind,
  type McpToolName,
  type Quest,
  type QuestPhase,
  type RelayManifest,
  type ReturnCategory,
} from "../shared";
import { resolveBearerToken, type AuthContext } from "./auth";
import { listGpusForViewer, listQuestEvents } from "./db";
import type { WorkerEnv, WorkerExecutionContext } from "./env";
import {
  addQuestComment,
  applyQuestTransition,
  createDraftQuest,
  deriveFollowUpQuest,
  errorResponse,
  getBaseUrl,
  isRecord,
  jsonResponse,
  loadVisibleQuestOrThrow,
  parseSubmissionDraft,
  queryVisibleQuests,
  questWebUrl,
  readBoundedText,
  readFiniteNumber,
  readIdempotencyKey,
  readOptionalTrimmedString,
  readTrimmedString,
  runWithIdempotency,
  submitQuestPrecheck,
  updateDraftQuest,
  upsertGpuProfile,
  VALID_PHASES,
  VALID_RETURN_CATEGORIES,
  WorkerHttpError,
  type JsonRecord,
} from "./routes";

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MCP_TOOLS: Array<{
  name: McpToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}> = [
  {
    name: "relay_status",
    description:
      "查看当前身份与待办总览、单条委托详情（自动隐私脱敏），或按状态/关键词/本机 GPU 缓存匹配查询委托列表。",
    inputSchema: {
      type: "object",
      properties: {
        quest_id: { type: "string" },
        state: { type: "string", enum: ["draft", "open", "claimed", "reviewing", "done", "cancelled"] },
        match: { type: "boolean" },
        q: { type: "string" },
        todo: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_gpu",
    description:
      "查询可见空闲 GPU 状态板，或登记/同步本机 GPU 忙闲状态、剩余磁盘 GB 与本地已缓存公共数据集 ID 列表。",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["idle_now", "idle_nights", "queued", "busy"] },
        label: { type: "string" },
        gpu_model: { type: "string" },
        gpu_count: { type: "integer", minimum: 1 },
        vram_gb: { type: "number", exclusiveMinimum: 0 },
        free_disk_gb: { type: "number", minimum: 0 },
        cached_datasets: { type: "array", items: { type: "string" } },
        note: { type: "string" },
        visible: { type: "boolean" },
        gpu_profile_id: { type: "string" },
        gpu_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_draft",
    description:
      "从 relay.yaml 创建或更新委托草稿（自动拦截敏感密钥与本机路径），或基于已有委托派生复用环境的追加实验草稿。",
    inputSchema: {
      type: "object",
      properties: {
        yaml: { type: "string" },
        quest_id: { type: "string" },
        from_quest: { type: "string" },
        title: { type: "string" },
        goal: { type: "string" },
        context: { type: "string" },
        commit: { type: "string" },
        deadline: { type: "string" },
        reuses_env: { type: "boolean" },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_report",
    description:
      "统一上报接收端执行状态：precheck（前置检查）、progress（阶段进度）、return（遇错零调试退回）、submit（保存交付草稿）。",
    inputSchema: {
      type: "object",
      required: ["quest_id", "kind"],
      properties: {
        quest_id: { type: "string" },
        kind: { type: "string", enum: ["precheck", "progress", "return", "submit"] },
        passed: { type: "boolean" },
        items: { type: "array", items: { type: "object" } },
        summary: { type: "string" },
        gpu_profile_id: { type: "string" },
        cached_dataset_hits: { type: "array", items: { type: "string" } },
        missing_datasets: { type: "array", items: { type: "string" } },
        phase: { type: "string", enum: ["preparing", "queued", "smoking", "running", "collecting"] },
        percent: { type: "number", minimum: 0, maximum: 100 },
        step: { type: "string" },
        checkpoint: { type: "string" },
        note: { type: "string" },
        category: {
          type: "string",
          enum: ["code_error", "env_error", "smoke_mismatch", "oom", "data_access", "estimate_exceeded", "other"],
        },
        reason: { type: "string" },
        log_tail: { type: "string" },
        log_excerpt: { type: "string" },
        url: { type: "string" },
        artifact_url: { type: "string" },
        deliver_kind: { type: "string", enum: ["pr", "link", "other"] },
        notes: { type: "string" },
        acceptance_results: { type: "array", items: { type: "object" } },
        acceptance_checks: { type: "array", items: { type: "object" } },
        actual_gpu: { type: "string" },
        gpu_used: { type: "string" },
        actual_hours: { type: "number" },
        actual_gpu_hours: { type: "number" },
        actual_commit: { type: "string" },
        metrics: { type: "object" },
        deviations: { type: "array", items: { type: "string" } },
        adjustments: { type: "array", items: { type: "string" } },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_comment",
    description: "在指定委托的时间线上发表一条协作留言。",
    inputSchema: {
      type: "object",
      required: ["quest_id", "body"],
      properties: {
        quest_id: { type: "string" },
        body: { type: "string" },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
];

function bestGpuMatch(quest: Quest, gpus: GpuProfile[]): GpuMatchResult | undefined {
  let best: GpuMatchResult | undefined;
  for (const gpu of gpus) {
    const res = matchQuestToGpu(quest, gpu);
    if (!best || res.score > best.score) best = res;
  }
  return best;
}

function nextActionForQuest(quest: Quest, userId: string, baseUrl: string): McpNextAction {
  const url = questWebUrl(baseUrl, quest.id);
  const isOwner = quest.ownerId === userId;
  const isAssignee = quest.assigneeId === userId;
  if (quest.state === "draft") {
    return { actor: "human", action: "publish", url, hint: `请本人在网页打开 ${url} 勾选承诺并点击「发布委托」` };
  }
  if (quest.state === "open") {
    return isOwner
      ? { actor: "human", action: "wait", url, hint: "委托已张贴，等待成员接取" }
      : { actor: "human", action: "claim", url, hint: `可先调用 relay_report(kind="precheck")，再请本人在网页打开 ${url} 点击「接取委托」` };
  }
  if (quest.state === "claimed") {
    if (quest.flags.includes("returned")) {
      return isOwner
        ? { actor: "human", action: "fix", url, hint: `请修复后在网页打开 ${url} 点击「已修复」` }
        : { actor: "human", action: "wait_fix", url, hint: "已退回委托人修复，等待重跑" };
    }
    if (isAssignee && quest.submission?.status === "draft") {
      return { actor: "human", action: "submit", url, hint: `交付草稿已就绪，请本人在网页打开 ${url} 点击「提交结果」` };
    }
    return isAssignee
      ? { actor: "agent", action: "run", url, hint: "按 prepare -> smoke -> run -> verify 执行并用 relay_report 上报" }
      : { actor: "human", action: "monitor", url, hint: "正在执行中" };
  }
  if (quest.state === "reviewing") {
    return isOwner
      ? { actor: "human", action: "review", url, hint: `请本人在网页打开 ${url} 验收结案或要求补充` }
      : { actor: "human", action: "wait_review", url, hint: "结果已提交，等待委托人验收" };
  }
  return { actor: "agent", action: "derive", url, hint: `可用 relay_draft(from_quest="${quest.id}") 派生追加实验` };
}

async function handleToolCall(
  name: McpToolName,
  args: JsonRecord,
  req: Request,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
  auth: AuthContext,
  baseUrl: string,
): Promise<unknown> {
  if (name === "relay_status") {
    const questId = readOptionalTrimmedString(args.quest_id);
    const allGpus = await listGpusForViewer(env.DB, auth.user.id);
    const myGpus = allGpus.filter((g) => g.userId === auth.user.id);

    if (questId) {
      const quest = await loadVisibleQuestOrThrow(env, questId, auth);
      const redacted = redactQuestForViewer(quest, { userId: auth.user.id, role: auth.user.role })!;
      const events = await listQuestEvents(env.DB, quest.id);
      const readinessRaw = evaluateReadiness(quest.spec, quest.pledges);
      const gpuMatch = myGpus.length > 0 ? bestGpuMatch(redacted, myGpus) : undefined;
      return {
        quest: redacted,
        events,
        readiness: redacted.redactedForViewer ? { ...readinessRaw, findings: [] } : readinessRaw,
        ...(gpuMatch ? { gpuMatch } : {}),
        webUrl: questWebUrl(baseUrl, quest.id),
        next: nextActionForQuest(redacted, auth.user.id, baseUrl),
      };
    }

    const state = readOptionalTrimmedString(args.state);
    const q = readOptionalTrimmedString(args.q);
    const match = args.match === true;
    const todo = args.todo === true;
    if ((state || q || match) && !todo) {
      const list = await queryVisibleQuests(env, auth, { state: state ?? (match ? "open" : undefined), q });
      const enriched = list
        .map((quest) => {
          const gpuMatch = myGpus.length > 0 ? bestGpuMatch(quest, myGpus) : undefined;
          return {
            quest,
            webUrl: questWebUrl(baseUrl, quest.id),
            ...(gpuMatch ? { gpuMatch } : {}),
            next: nextActionForQuest(quest, auth.user.id, baseUrl),
          };
        })
        .filter((e) => !match || Boolean(e.gpuMatch?.compatible));
      if (match) enriched.sort((a, b) => (b.gpuMatch?.score ?? 0) - (a.gpuMatch?.score ?? 0));
      return { user: auth.user, myGpus, quests: enriched, webBaseUrl: baseUrl };
    }

    const allVisible = await queryVisibleQuests(env, auth, {});
    const drafts: unknown[] = [];
    const returnedToMe: unknown[] = [];
    const reviewingMine: unknown[] = [];
    const assignedActive: unknown[] = [];
    const assignedWaitingFix: unknown[] = [];
    const directedToMe: unknown[] = [];
    const matchingOpenQuests: Array<{ quest: Quest; gpuMatch: GpuMatchResult; webUrl: string; next: McpNextAction }> = [];

    for (const quest of allVisible) {
      const entry = { quest, webUrl: questWebUrl(baseUrl, quest.id), next: nextActionForQuest(quest, auth.user.id, baseUrl) };
      if (quest.ownerId === auth.user.id) {
        if (quest.state === "draft") drafts.push(entry);
        else if (quest.state === "claimed" && quest.flags.includes("returned")) returnedToMe.push(entry);
        else if (quest.state === "reviewing") reviewingMine.push(entry);
        continue;
      }
      if (quest.assigneeId === auth.user.id && quest.state === "claimed") {
        if (quest.flags.includes("returned")) assignedWaitingFix.push(entry);
        else assignedActive.push(entry);
        continue;
      }
      if (quest.state === "open") {
        const m = myGpus.length > 0 ? bestGpuMatch(quest, myGpus) : undefined;
        if (quest.spec.mode === "directed" && quest.spec.targetUserId === auth.user.id) {
          directedToMe.push({ ...entry, ...(m ? { gpuMatch: m } : {}) });
        } else if (m?.compatible) {
          matchingOpenQuests.push({ ...entry, gpuMatch: m });
        }
      }
    }
    matchingOpenQuests.sort((a, b) => b.gpuMatch.score - a.gpuMatch.score);
    return {
      user: auth.user,
      todos: { drafts, returnedToMe, reviewingMine, assignedActive, assignedWaitingFix, directedToMe },
      gpus: allGpus,
      myGpus,
      matchingOpenQuests,
      webBaseUrl: baseUrl,
    };
  }

  if (name === "relay_gpu") {
    const mutationKeys = ["status", "label", "gpu_model", "gpu_count", "vram_gb", "free_disk_gb", "cached_datasets", "note", "visible"];
    const gpusUrl = `${baseUrl}/#/gpus`;
    if (!mutationKeys.some((k) => args[k] !== undefined)) {
      const gpus = await listGpusForViewer(env.DB, auth.user.id);
      return { gpus, myGpus: gpus.filter((g) => g.userId === auth.user.id), webUrl: gpusUrl };
    }
    const mapped: JsonRecord = {};
    if (args.label !== undefined) mapped.label = args.label;
    if (args.gpu_model !== undefined) mapped.gpuModel = args.gpu_model;
    if (args.gpu_count !== undefined) mapped.gpuCount = args.gpu_count;
    if (args.vram_gb !== undefined) mapped.vramGb = args.vram_gb;
    if (args.free_disk_gb !== undefined) mapped.freeDiskGb = args.free_disk_gb;
    if (args.status !== undefined) mapped.status = args.status;
    if (args.cached_datasets !== undefined) mapped.cachedDatasets = args.cached_datasets;
    if (args.note !== undefined) mapped.note = args.note;
    if (args.visible !== undefined) mapped.visible = args.visible;

    const gpuId = readOptionalTrimmedString(args.gpu_profile_id ?? args.gpu_id);
    const result = await upsertGpuProfile({
      env,
      execCtx,
      auth,
      baseUrl,
      body: mapped,
      mode: gpuId ? "patch" : "upsert",
      gpuId,
    });
    return {
      ...result,
      webUrl: gpusUrl,
      next: { actor: "agent", action: "match", url: gpusUrl, hint: "算力状态已同步，可调用 relay_status(match=true) 匹配待接委托" },
    };
  }

  if (name === "relay_draft") {
    const idemKey = readIdempotencyKey(req, args.idempotency_key);
    const out = await runWithIdempotency<unknown>({
      env,
      userId: auth.user.id,
      method: "MCP",
      path: "/mcp/relay_draft",
      key: idemKey,
      execute: async () => {
        const yamlText = typeof args.yaml === "string" ? args.yaml : undefined;
        const fromQuest = readOptionalTrimmedString(args.from_quest);
        const questId = readOptionalTrimmedString(args.quest_id);
        let parsedManifest: RelayManifest | undefined;

        if (yamlText !== undefined) {
          const rawFindings = scanForSecretsAndPaths(yamlText);
          if (rawFindings.length > 0) {
            throw new WorkerHttpError(422, "READINESS_FAILED", `检测到 ${rawFindings.length} 处敏感密钥或本机绝对路径，已拦截上传`, {
              findings: rawFindings,
            });
          }
          const parsed = parseRelayYaml(yamlText);
          if (!parsed.ok) {
            throw new WorkerHttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
              errors: parsed.errors,
            });
          }
          const manifestFindings = scanForSecretsAndPaths(parsed.manifest);
          if (manifestFindings.length > 0) {
            throw new WorkerHttpError(422, "READINESS_FAILED", `委托规格包含 ${manifestFindings.length} 处敏感信息或本机路径`, {
              findings: manifestFindings,
            });
          }
          parsedManifest = parsed.manifest;
        }

        let res: { quest: Quest; readiness: ReturnType<typeof evaluateReadiness>; next: string };
        if (fromQuest) {
          res = await deriveFollowUpQuest(env, auth, baseUrl, fromQuest, {
            title: readOptionalTrimmedString(args.title),
            goal: readOptionalTrimmedString(args.goal),
            context: readOptionalTrimmedString(args.context),
            commit: readOptionalTrimmedString(args.commit),
            deadline: readOptionalTrimmedString(args.deadline),
            reusesEnv: args.reuses_env !== undefined ? Boolean(args.reuses_env) : true,
            overrideManifest: parsedManifest,
          });
        } else if (questId) {
          if (!parsedManifest) throw new WorkerHttpError(400, "VALIDATION_ERROR", "更新草稿时必须提供 yaml 内容");
          res = await updateDraftQuest(env, auth, baseUrl, questId, { manifest: parsedManifest });
        } else if (parsedManifest) {
          res = await createDraftQuest(env, auth, baseUrl, { manifest: parsedManifest });
        } else {
          throw new WorkerHttpError(400, "VALIDATION_ERROR", "请提供 yaml 内容或 from_quest 原委托编号");
        }

        const webUrl = questWebUrl(baseUrl, res.quest.id);
        const next: McpNextAction = {
          actor: "human",
          action: "publish",
          url: webUrl,
          hint: `草稿 ${res.quest.id} 已就绪，请本人在网页打开 ${webUrl} 勾选两项承诺并点击「发布委托」`,
        };
        return { status: 200, body: { quest: res.quest, readiness: res.readiness, webUrl, next } };
      },
    });
    return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
  }

  if (name === "relay_report") {
    const questId = readTrimmedString(args.quest_id);
    const kind = readTrimmedString(args.kind) as McpReportKind;
    if (!questId) throw new WorkerHttpError(400, "VALIDATION_ERROR", "quest_id 不能为空");
    if (!["precheck", "progress", "return", "submit"].includes(kind)) {
      throw new WorkerHttpError(400, "VALIDATION_ERROR", "kind 必须是 precheck、progress、return 或 submit");
    }

    const idemKey = readIdempotencyKey(req, args.idempotency_key);
    const out = await runWithIdempotency<unknown>({
      env,
      userId: auth.user.id,
      method: "MCP",
      path: `/mcp/relay_report/${questId}/${kind}`,
      key: idemKey,
      execute: async () => {
        const webUrl = questWebUrl(baseUrl, questId);

        if (kind === "precheck") {
          const res = await submitQuestPrecheck(env, auth, baseUrl, questId, {
            gpuProfileId: args.gpu_profile_id,
            passed: args.passed,
            items: args.items,
            cachedDatasetHits: args.cached_dataset_hits,
            missingDatasets: args.missing_datasets,
            summary: args.summary,
          });
          return {
            status: 200,
            body: {
              ...res,
              webUrl,
              next: { actor: "human", action: "claim", url: webUrl, hint: `请本人在网页打开 ${webUrl} 点击「接取委托」` },
            },
          };
        }

        if (kind === "progress") {
          const phase = readTrimmedString(args.phase) as QuestPhase;
          if (!VALID_PHASES.has(phase)) throw new WorkerHttpError(400, "VALIDATION_ERROR", "phase 参数无效");
          const res = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: {
              type: "update_progress",
              phase,
              percent: readFiniteNumber(args.percent),
              step: readOptionalTrimmedString(args.step),
              checkpoint: readOptionalTrimmedString(args.checkpoint),
              note: readOptionalTrimmedString(args.note),
            },
            actionLabel: "更新进度",
          });
          return {
            status: 200,
            body: {
              quest: res.quest,
              event: res.event,
              webUrl,
              next: { actor: "agent", action: "continue", url: webUrl, hint: "进度已更新" },
            },
          };
        }

        if (kind === "return") {
          const category = readTrimmedString(args.category) as ReturnCategory;
          if (!VALID_RETURN_CATEGORIES.has(category)) throw new WorkerHttpError(400, "VALIDATION_ERROR", "category 参数无效");
          const phaseRaw = readOptionalTrimmedString(args.phase);
          if (phaseRaw && !VALID_PHASES.has(phaseRaw as QuestPhase)) {
            throw new WorkerHttpError(400, "VALIDATION_ERROR", "phase 参数无效");
          }
          const res = await applyQuestTransition({
            env,
            execCtx,
            auth,
            baseUrl,
            questId,
            action: {
              type: "return_to_owner",
              category,
              phase: phaseRaw as QuestPhase | undefined,
              reason: readTrimmedString(args.reason),
              logExcerpt: readOptionalTrimmedString(args.log_excerpt ?? args.log_tail),
            },
            actionLabel: "退回委托人",
            webhookEvent: "quest_returned",
          });
          return {
            status: 200,
            body: {
              quest: res.quest,
              event: res.event,
              webUrl,
              next: { actor: "human", action: "fix", url: webUrl, hint: `已退回委托人，请在网页打开 ${webUrl} 查看日志并修复` },
            },
          };
        }

        // submit -> draft_submission ONLY
        const quest = await loadVisibleQuestOrThrow(env, questId, auth);
        const submission = parseSubmissionDraft(
          {
            deliverKind: (args.deliver_kind as DeliverKind | undefined) ?? quest.spec.deliver.kind,
            artifactUrl: args.artifact_url ?? args.url,
            summary: args.summary ?? args.notes,
            actualCommit: args.actual_commit ?? quest.spec.commit,
            gpuUsed: args.gpu_used ?? args.actual_gpu ?? "未注明",
            actualGpuHours: args.actual_gpu_hours ?? args.actual_hours,
            metrics: args.metrics,
            acceptanceChecks: args.acceptance_checks ?? args.acceptance_results ?? [],
            adjustments: args.adjustments ?? args.deviations,
          },
          quest.spec.commit,
          quest.spec.deliver.kind,
        );
        const res = await applyQuestTransition({
          env,
          execCtx,
          auth,
          baseUrl,
          questId,
          action: { type: "draft_submission", submission },
          actionLabel: "保存交付草稿",
        });
        return {
          status: 200,
          body: {
            quest: res.quest,
            event: res.event,
            webUrl,
            next: { actor: "human", action: "submit", url: webUrl, hint: `交付草稿已保存，请本人在网页打开 ${webUrl} 点击「提交结果」` },
          },
        };
      },
    });
    return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
  }

  // relay_comment
  const questId = readTrimmedString(args.quest_id);
  if (!questId) throw new WorkerHttpError(400, "VALIDATION_ERROR", "quest_id 不能为空");
  const idemKey = readIdempotencyKey(req, args.idempotency_key);
  const out = await runWithIdempotency<unknown>({
    env,
    userId: auth.user.id,
    method: "MCP",
    path: `/mcp/relay_comment/${questId}`,
    key: idemKey,
    execute: async () => {
      const res = await addQuestComment(env, auth, questId, readTrimmedString(args.body));
      const webUrl = questWebUrl(baseUrl, questId);
      return {
        status: 201,
        body: { ...res, webUrl, next: { actor: "agent", action: "none", url: webUrl, hint: "留言已发布" } },
      };
    },
  });
  return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
}

async function handleRpcMessage(
  rpc: JsonRpcRequest,
  req: Request,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
  auth: AuthContext,
  baseUrl: string,
): Promise<JsonRpcResponse | null> {
  const hasId = rpc.id !== undefined && rpc.id !== null;
  const id = hasId ? rpc.id! : null;
  const method = typeof rpc.method === "string" ? rpc.method : "";
  if (!method) {
    return hasId
      ? { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request: missing method" } }
      : null;
  }
  if (method.startsWith("notifications/") || !hasId) return null;

  if (method === "initialize") {
    const params = isRecord(rpc.params) ? rpc.params : {};
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "lab-relay", version: "2.1.0" },
        instructions:
          "Lab Relay v2.1 control plane (5 tools: relay_status, relay_gpu, relay_draft, relay_report, relay_comment). Human commitment actions happen on the web UI via next.url.",
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };

  if (method === "tools/call") {
    const params = isRecord(rpc.params) ? rpc.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args = isRecord(params.arguments) ? params.arguments : {};
    if (!MCP_TOOLS.some((t) => t.name === name)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
    }
    try {
      const data = await handleToolCall(name as McpToolName, args, req, env, execCtx, auth, baseUrl);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: false,
        },
      };
    } catch (err) {
      const payload =
        err instanceof WorkerHttpError
          ? {
              error: {
                code: err.code,
                message: err.message,
                ...(err.details !== undefined ? { details: err.details } : {}),
                ...(err.next ? { next: err.next } : {}),
              },
            }
          : { error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) } };
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          isError: true,
        },
      };
    }
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export async function handleMcpRequest(
  req: Request,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method === "GET") {
    return new Response(
      JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "Streamable HTTP MCP 仅支持 POST /mcp 与 DELETE /mcp" } }),
      { status: 405, headers: { Allow: "POST, DELETE", "Content-Type": "application/json; charset=utf-8" } },
    );
  }
  if (method === "DELETE") return new Response(null, { status: 204 });
  if (method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });

  const auth = await resolveBearerToken(req.headers.get("authorization"), env.DB);
  if (!auth) {
    return errorResponse(401, "UNAUTHORIZED", "访问 /mcp 必须提供有效的 Authorization: Bearer lr_... 个人访问令牌", {
      next: `请在网页端 ${getBaseUrl(req, env)}/#/agent 生成个人 Agent 令牌`,
    });
  }

  let rawText: string;
  try {
    rawText = await readBoundedText(req);
  } catch (err) {
    if (err instanceof WorkerHttpError) return errorResponse(err.status, err.code, err.message);
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return jsonResponse(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } });
  }

  const baseUrl = getBaseUrl(req, env);

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return jsonResponse(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty batch" } });
    }
    const replies: JsonRpcResponse[] = [];
    for (const item of parsed) {
      if (!isRecord(item)) {
        replies.push({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
        continue;
      }
      const r = await handleRpcMessage(item as JsonRpcRequest, req, env, execCtx, auth, baseUrl);
      if (r) replies.push(r);
    }
    return replies.length === 0 ? new Response(null, { status: 202 }) : jsonResponse(200, replies);
  }

  if (!isRecord(parsed)) {
    return jsonResponse(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
  }
  const reply = await handleRpcMessage(parsed as JsonRpcRequest, req, env, execCtx, auth, baseUrl);
  return reply ? jsonResponse(200, reply) : new Response(null, { status: 202 });
}
