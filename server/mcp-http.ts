import type http from "node:http";
import {
  evaluateReadiness,
  matchQuestToGpu,
  parseRelayYaml,
  redactQuestForViewer,
  scanForSecretsAndPaths,
  type ClaimPlan,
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
import { upsertGpuProfile } from "./routes/gpus";
import {
  getBaseUrl,
  HttpError,
  isRecord,
  questWebUrl,
  readFiniteNumber,
  readIdempotencyKey,
  readOptionalTrimmedString,
  readRawBody,
  readTrimmedString,
  runWithIdempotency,
  sendError,
  sendJson,
  type JsonRecord,
  type RouteContext,
} from "./routes/http";
import {
  addQuestComment,
  applyQuestTransition,
  createDraftQuest,
  deriveFollowUpQuest,
  loadVisibleQuestOrThrow,
  parseSubmissionDraft,
  queryVisibleQuests,
  submitQuestPrecheck,
  updateDraftQuest,
  VALID_PHASES,
  VALID_RETURN_CATEGORIES,
} from "./routes/quests";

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

interface McpToolDefinition {
  name: McpToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "relay_status",
    description:
      "查看当前身份与待办总览、单条委托详情（自动执行隐私脱敏），或按状态/关键词/本机 GPU 缓存匹配查询委托列表。",
    inputSchema: {
      type: "object",
      properties: {
        quest_id: { type: "string", description: "指定委托编号（如 LR-0002），返回完整卷轴、事件流与下一步指引" },
        state: {
          type: "string",
          enum: ["draft", "open", "claimed", "reviewing", "done", "cancelled"],
          description: "按委托状态筛选",
        },
        match: {
          type: "boolean",
          description: "为 true 时结合本人登记的 GPU 与本地缓存数据集匹配可接取委托",
        },
        q: { type: "string", description: "按标题、目标、GPU 或数据集关键词检索" },
        todo: { type: "boolean", description: "为 true（或无参数调用）时返回个人待办总览与算力状态" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_gpu",
    description:
      "查询可见空闲 GPU 状态板，或登记/同步本机 GPU 忙闲状态、剩余磁盘 GB 与本地已缓存公共数据集 ID 列表（绝不含主机名/IP）。",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["idle_now", "idle_nights", "queued", "busy"],
          description: "算力忙闲状态",
        },
        label: { type: "string", description: "机器简称（如 A100 训练节点）" },
        gpu_model: { type: "string", description: "显卡型号（如 NVIDIA A100 80GB）" },
        gpu_count: { type: "integer", minimum: 1, description: "可用卡数" },
        vram_gb: { type: "number", exclusiveMinimum: 0, description: "单卡显存（GB）" },
        free_disk_gb: { type: "number", minimum: 0, description: "可用磁盘空间（GB）" },
        cached_datasets: {
          type: "array",
          items: { type: "string" },
          description: "本地已缓存的公共数据集 ID（如 imagenet-1k、meta-llama/Llama-3-8B）",
        },
        note: { type: "string", description: "排队或可用时段说明" },
        visible: { type: "boolean", description: "是否对课题组成员可见（默认 true）" },
        gpu_profile_id: { type: "string", description: "要更新的算力档案 ID（可选）" },
        gpu_id: { type: "string", description: "gpu_profile_id 别名" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_draft",
    description:
      "从 relay.yaml 创建或更新委托草稿（自动拦截敏感密钥与本机绝对路径并返回就绪检查），或基于已有委托派生复用环境的追加实验草稿；发布由本人在网页点击完成。",
    inputSchema: {
      type: "object",
      properties: {
        yaml: { type: "string", description: "完整的 relay.yaml 文本内容" },
        quest_id: { type: "string", description: "更新已有草稿的编号（可选）" },
        from_quest: { type: "string", description: "基于已有/已结案委托派生追加实验的原编号（如 LR-0001）" },
        title: { type: "string", description: "派生时覆盖标题（可选）" },
        goal: { type: "string", description: "派生时覆盖目标（可选）" },
        context: { type: "string", description: "派生时覆盖背景说明（可选）" },
        commit: { type: "string", description: "派生时覆盖固定 Git Commit SHA（可选）" },
        deadline: { type: "string", description: "派生时覆盖截止日期 YYYY-MM-DD（可选）" },
        reuses_env: { type: "boolean", description: "是否标记复用原委托环境与数据（默认 true）" },
        idempotency_key: { type: "string", description: "幂等去重键（可选）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_report",
    description:
      "统一上报冒险者侧执行状态：precheck（只读前置自查）、progress（阶段进度）、return（遇错零调试立即退回）、submit（上传交付草稿，由本人在网页点击最终提交）。",
    inputSchema: {
      type: "object",
      required: ["quest_id", "kind"],
      properties: {
        quest_id: { type: "string", description: "委托编号（如 LR-0002）" },
        kind: {
          type: "string",
          enum: ["precheck", "progress", "return", "submit"],
          description: "上报类型",
        },
        // precheck
        passed: { type: "boolean", description: "[precheck] 前置检查是否通过" },
        items: { type: "array", items: { type: "object" }, description: "[precheck] 检查项列表" },
        summary: { type: "string", description: "[precheck / submit] 检查摘要或交付结果摘要" },
        gpu_profile_id: { type: "string", description: "[precheck] 参与匹配的算力档案 ID" },
        cached_dataset_hits: { type: "array", items: { type: "string" }, description: "[precheck] 命中的本地公共数据集" },
        missing_datasets: { type: "array", items: { type: "string" }, description: "[precheck] 缺失的公共数据集" },
        // progress
        phase: {
          type: "string",
          enum: ["preparing", "queued", "smoking", "running", "collecting"],
          description: "[progress / return] 当前阶段",
        },
        percent: { type: "number", minimum: 0, maximum: 100, description: "[progress] 完成百分比" },
        step: { type: "string", description: "[progress] 当前步数或指标摘要" },
        checkpoint: { type: "string", description: "[progress] 最新断点文件名" },
        note: { type: "string", description: "[progress] 补充说明" },
        // return
        category: {
          type: "string",
          enum: ["code_error", "env_error", "smoke_mismatch", "oom", "data_access", "estimate_exceeded", "other"],
          description: "[return] 报错分类",
        },
        reason: { type: "string", description: "[return] 退回原因说明" },
        log_tail: { type: "string", description: "[return] 脱敏尾段日志" },
        log_excerpt: { type: "string", description: "[return] log_tail 别名" },
        // submit (draftSubmission)
        url: { type: "string", description: "[submit] 交付 PR / 链接地址" },
        artifact_url: { type: "string", description: "[submit] url 别名" },
        deliver_kind: { type: "string", enum: ["pr", "link", "other"], description: "[submit] 交付类型" },
        notes: { type: "string", description: "[submit] 结果摘要（summary 别名）" },
        acceptance_results: { type: "array", items: { type: "object" }, description: "[submit] 验收点自检结果" },
        acceptance_checks: { type: "array", items: { type: "object" }, description: "[submit] acceptance_results 别名" },
        actual_gpu: { type: "string", description: "[submit] 实际使用显卡规格" },
        gpu_used: { type: "string", description: "[submit] actual_gpu 别名" },
        actual_hours: { type: "number", description: "[submit] 实际消耗卡时" },
        actual_gpu_hours: { type: "number", description: "[submit] actual_hours 别名" },
        actual_commit: { type: "string", description: "[submit] 实际运行的 commit SHA" },
        metrics: { type: "object", description: "[submit] 关键实验指标键值" },
        deviations: { type: "array", items: { type: "string" }, description: "[submit] 合理微调项说明" },
        adjustments: { type: "array", items: { type: "string" }, description: "[submit] deviations 别名" },
        idempotency_key: { type: "string", description: "幂等去重键（可选）" },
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
        quest_id: { type: "string", description: "委托编号（如 LR-0002）" },
        body: { type: "string", description: "留言正文（<= 4000 字）" },
        idempotency_key: { type: "string", description: "幂等去重键（可选）" },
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
    return {
      actor: "human",
      action: "publish",
      url,
      hint: `请委托人本人在网页打开 ${url} 勾选两项承诺并点击「发布委托」`,
    };
  }
  if (quest.state === "open") {
    if (isOwner) {
      return { actor: "human", action: "wait", url, hint: "委托已张贴，等待课题组冒险者接取" };
    }
    return {
      actor: "human",
      action: "claim",
      url,
      hint: `可先调用 relay_report(kind="precheck")，再请本人在网页打开 ${url} 点击「接取委托」`,
    };
  }
  if (quest.state === "claimed") {
    if (quest.flags.includes("returned")) {
      return isOwner
        ? { actor: "human", action: "fix", url, hint: `请修复问题推送新 commit 后，在网页打开 ${url} 点击「已修复」` }
        : { actor: "human", action: "wait_fix", url, hint: "已退回委托人修复，请等待对方确认修复后再重跑" };
    }
    if (isAssignee && quest.submission?.status === "draft") {
      return {
        actor: "human",
        action: "submit",
        url,
        hint: `交付草稿已就绪，请本人在网页打开 ${url} 复核并点击「提交结果」`,
      };
    }
    return isAssignee
      ? { actor: "agent", action: "run", url, hint: "请按 prepare -> smoke -> run -> verify 顺序执行并用 relay_report 上报进度" }
      : { actor: "human", action: "monitor", url, hint: "冒险者正在执行中" };
  }
  if (quest.state === "reviewing") {
    return isOwner
      ? { actor: "human", action: "review", url, hint: `请本人在网页打开 ${url} 核对交付结果并点击「确认验收」或「要求补充」` }
      : { actor: "human", action: "wait_review", url, hint: "结果已提交，等待委托人验收" };
  }
  return {
    actor: "agent",
    action: "derive",
    url,
    hint: `委托已结案，可用 relay_draft(from_quest="${quest.id}") 派生复用环境的追加实验`,
  };
}

function handleRelayStatus(
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  args: JsonRecord,
): unknown {
  const questId = readOptionalTrimmedString(args.quest_id);
  const myGpus = listGpusForViewer(ctx.db, auth.user.id).filter((g) => g.userId === auth.user.id);

  if (questId) {
    const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);
    const redacted = redactQuestForViewer(quest, { userId: auth.user.id, role: auth.user.role })!;
    const events = listQuestEvents(ctx.db, quest.id);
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
  const hasFilters = Boolean(state || q || match);

  if (hasFilters && !todo) {
    const effectiveState = state ?? (match ? "open" : undefined);
    const list = queryVisibleQuests(ctx.db, auth, { state: effectiveState, q });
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
      .filter((entry) => !match || Boolean(entry.gpuMatch?.compatible));

    if (match) {
      enriched.sort((a, b) => (b.gpuMatch?.score ?? 0) - (a.gpuMatch?.score ?? 0));
    }
    return {
      user: auth.user,
      myGpus,
      quests: enriched,
      webBaseUrl: baseUrl,
    };
  }

  // Overview / todo summary
  const allVisible = queryVisibleQuests(ctx.db, auth, {});
  const allGpus = listGpusForViewer(ctx.db, auth.user.id);

  const drafts: unknown[] = [];
  const returnedToMe: unknown[] = [];
  const reviewingMine: unknown[] = [];
  const assignedActive: unknown[] = [];
  const assignedWaitingFix: unknown[] = [];
  const directedToMe: unknown[] = [];
  const matchingOpenQuests: Array<{
    quest: Quest;
    gpuMatch: GpuMatchResult;
    webUrl: string;
    next: McpNextAction;
  }> = [];

  for (const quest of allVisible) {
    const entry = {
      quest,
      webUrl: questWebUrl(baseUrl, quest.id),
      next: nextActionForQuest(quest, auth.user.id, baseUrl),
    };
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
    todos: {
      drafts,
      returnedToMe,
      reviewingMine,
      assignedActive,
      assignedWaitingFix,
      directedToMe,
    },
    gpus: allGpus,
    myGpus,
    matchingOpenQuests,
    webBaseUrl: baseUrl,
  };
}

function handleRelayGpu(
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  args: JsonRecord,
): unknown {
  const mutationKeys = [
    "status",
    "label",
    "gpu_model",
    "gpu_count",
    "vram_gb",
    "free_disk_gb",
    "cached_datasets",
    "note",
    "visible",
  ];
  const hasMutation = mutationKeys.some((k) => args[k] !== undefined);
  const gpusUrl = `${baseUrl}/#/gpus`;

  if (!hasMutation) {
    const gpus = listGpusForViewer(ctx.db, auth.user.id);
    return {
      gpus,
      myGpus: gpus.filter((g) => g.userId === auth.user.id),
      webUrl: gpusUrl,
    };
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
  const result = upsertGpuProfile({
    ctx,
    auth,
    baseUrl,
    body: mapped,
    mode: gpuId ? "patch" : "upsert",
    gpuId,
  });

  const next: McpNextAction = {
    actor: "agent",
    action: "match",
    url: gpusUrl,
    hint: "算力状态已同步，可调用 relay_status(match=true) 查看与你机器和本地数据集匹配的待接委托",
  };
  return { ...result, webUrl: gpusUrl, next };
}

async function handleRelayDraft(
  req: http.IncomingMessage,
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  args: JsonRecord,
): Promise<unknown> {
  const idemKey = readIdempotencyKey(req, args.idempotency_key);
  const out = await runWithIdempotency<unknown>({
    db: ctx.db,
    userId: auth.user.id,
    method: "MCP",
    path: "/mcp/relay_draft",
    key: idemKey,
    execute: () => {
      const yamlText = typeof args.yaml === "string" ? args.yaml : undefined;
      const fromQuest = readOptionalTrimmedString(args.from_quest);
      const questId = readOptionalTrimmedString(args.quest_id);

      let parsedManifest: RelayManifest | undefined;

      if (yamlText !== undefined) {
        const rawFindings = scanForSecretsAndPaths(yamlText);
        if (rawFindings.length > 0) {
          throw new HttpError(
            422,
            "READINESS_FAILED",
            `检测到 ${rawFindings.length} 处疑似敏感密钥或本机绝对路径，已拦截上传，请清理后重试`,
            { findings: rawFindings },
          );
        }
        const parsed = parseRelayYaml(yamlText);
        if (!parsed.ok) {
          throw new HttpError(400, "VALIDATION_ERROR", parsed.errors.join("；"), {
            errors: parsed.errors,
          });
        }
        const manifestFindings = scanForSecretsAndPaths(parsed.manifest);
        if (manifestFindings.length > 0) {
          throw new HttpError(
            422,
            "READINESS_FAILED",
            `委托规格包含 ${manifestFindings.length} 处敏感信息或本机路径，已拦截上传`,
            { findings: manifestFindings },
          );
        }
        parsedManifest = parsed.manifest;
      }

      let result: { quest: Quest; readiness: ReturnType<typeof evaluateReadiness>; next: string };
      if (fromQuest) {
        result = deriveFollowUpQuest(ctx, auth, baseUrl, fromQuest, {
          title: readOptionalTrimmedString(args.title),
          goal: readOptionalTrimmedString(args.goal),
          context: readOptionalTrimmedString(args.context),
          commit: readOptionalTrimmedString(args.commit),
          deadline: readOptionalTrimmedString(args.deadline),
          reusesEnv: args.reuses_env !== undefined ? Boolean(args.reuses_env) : true,
          overrideManifest: parsedManifest,
        });
      } else if (questId) {
        if (!parsedManifest) {
          throw new HttpError(400, "VALIDATION_ERROR", "更新草稿时必须提供 yaml 内容");
        }
        result = updateDraftQuest(ctx, auth, baseUrl, questId, { manifest: parsedManifest });
      } else if (parsedManifest) {
        result = createDraftQuest(ctx, auth, baseUrl, { manifest: parsedManifest });
      } else {
        throw new HttpError(400, "VALIDATION_ERROR", "请提供 yaml 内容或 from_quest 原委托编号");
      }

      const webUrl = questWebUrl(baseUrl, result.quest.id);
      const next: McpNextAction = {
        actor: "human",
        action: "publish",
        url: webUrl,
        hint: result.readiness.ready
          ? `草稿 ${result.quest.id} 准备就绪，请本人在网页打开 ${webUrl} 勾选两项承诺并点击「发布委托」`
          : `草稿 ${result.quest.id} 已保存（还有 ${result.readiness.blockers.length} 项阻塞待补全），请在网页打开 ${webUrl} 查看`,
      };
      return {
        status: 200,
        body: {
          quest: result.quest,
          readiness: result.readiness,
          webUrl,
          next,
        },
      };
    },
  });

  return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
}

async function handleRelayReport(
  req: http.IncomingMessage,
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  args: JsonRecord,
): Promise<unknown> {
  const questId = readTrimmedString(args.quest_id);
  const kind = readTrimmedString(args.kind) as McpReportKind;
  if (!questId) throw new HttpError(400, "VALIDATION_ERROR", "quest_id 不能为空");
  if (!["precheck", "progress", "return", "submit"].includes(kind)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "kind 必须是 precheck、progress、return 或 submit",
    );
  }

  const idemKey = readIdempotencyKey(req, args.idempotency_key);
  const out = await runWithIdempotency<unknown>({
    db: ctx.db,
    userId: auth.user.id,
    method: "MCP",
    path: `/mcp/relay_report/${questId}/${kind}`,
    key: idemKey,
    execute: () => {
      const webUrl = questWebUrl(baseUrl, questId);

      if (kind === "precheck") {
        const res = submitQuestPrecheck(ctx, auth, baseUrl, questId, {
          gpuProfileId: args.gpu_profile_id,
          passed: args.passed,
          items: args.items,
          cachedDatasetHits: args.cached_dataset_hits,
          missingDatasets: args.missing_datasets,
          summary: args.summary,
        });
        const next: McpNextAction = {
          actor: "human",
          action: "claim",
          url: webUrl,
          hint: `前置检查已上传，请本人在网页打开 ${webUrl} 确认并点击「接取委托」`,
        };
        return { status: 200, body: { ...res, webUrl, next } };
      }

      if (kind === "progress") {
        const phase = readTrimmedString(args.phase) as QuestPhase;
        if (!VALID_PHASES.has(phase)) {
          throw new HttpError(
            400,
            "VALIDATION_ERROR",
            "phase 必须是 preparing、queued、smoking、running 或 collecting",
          );
        }
        const res = applyQuestTransition({
          ctx,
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
        const next: McpNextAction = {
          actor: "agent",
          action: "continue",
          url: webUrl,
          hint: "进度已更新；若后续遇错请立即调用 relay_report(kind=\"return\")，跑完后调用 relay_report(kind=\"submit\")",
        };
        return { status: 200, body: { quest: res.quest, event: res.event, webUrl, next } };
      }

      if (kind === "return") {
        const category = readTrimmedString(args.category) as ReturnCategory;
        if (!VALID_RETURN_CATEGORIES.has(category)) {
          throw new HttpError(400, "VALIDATION_ERROR", "category 必须是有效的退回问题类型");
        }
        const phaseRaw = readOptionalTrimmedString(args.phase);
        if (phaseRaw && !VALID_PHASES.has(phaseRaw as QuestPhase)) {
          throw new HttpError(400, "VALIDATION_ERROR", "phase 参数无效");
        }
        const res = applyQuestTransition({
          ctx,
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
        const next: McpNextAction = {
          actor: "human",
          action: "fix",
          url: webUrl,
          hint: `已按零调试原则退回给委托人，请委托人在网页打开 ${webUrl} 查看日志并在修复后点击「已修复」`,
        };
        return { status: 200, body: { quest: res.quest, event: res.event, webUrl, next } };
      }

      // kind === "submit" -> uploads draft_submission ONLY; human confirms final submit on web
      const quest = loadVisibleQuestOrThrow(ctx.db, questId, auth);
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
      const res = applyQuestTransition({
        ctx,
        auth,
        baseUrl,
        questId,
        action: { type: "draft_submission", submission },
        actionLabel: "保存交付草稿",
      });
      const next: McpNextAction = {
        actor: "human",
        action: "submit",
        url: webUrl,
        hint: `交付草稿已保存（不会代为最终提交），请本人在网页打开 ${webUrl} 核对验收单并点击「提交结果」`,
      };
      return { status: 200, body: { quest: res.quest, event: res.event, webUrl, next } };
    },
  });

  return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
}

async function handleRelayComment(
  req: http.IncomingMessage,
  ctx: RouteContext,
  auth: AuthContext,
  baseUrl: string,
  args: JsonRecord,
): Promise<unknown> {
  const questId = readTrimmedString(args.quest_id);
  const body = readTrimmedString(args.body);
  if (!questId) throw new HttpError(400, "VALIDATION_ERROR", "quest_id 不能为空");

  const idemKey = readIdempotencyKey(req, args.idempotency_key);
  const out = await runWithIdempotency<unknown>({
    db: ctx.db,
    userId: auth.user.id,
    method: "MCP",
    path: `/mcp/relay_comment/${questId}`,
    key: idemKey,
    execute: () => {
      const res = addQuestComment(ctx, auth, questId, body);
      const webUrl = questWebUrl(baseUrl, questId);
      const next: McpNextAction = {
        actor: "agent",
        action: "none",
        url: webUrl,
        hint: "留言已记录到委托时间线",
      };
      return { status: 201, body: { ...res, webUrl, next } };
    },
  });

  return out.replayed ? { ...(out.body as JsonRecord), replayed: true } : out.body;
}

async function handleRpcMessage(
  rpc: JsonRpcRequest,
  req: http.IncomingMessage,
  ctx: RouteContext,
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

  // Notifications (no id) return 202 with no response object
  if (method.startsWith("notifications/") || !hasId) {
    return null;
  }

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
        serverInfo: { name: "lab-relay", version: ctx.version },
        instructions:
          "Lab Relay v2.1 control plane (5 tools: relay_status, relay_gpu, relay_draft, relay_report, relay_comment). Human commitment actions always happen on the web UI via returned next.url.",
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (method === "tools/call") {
    const params = isRecord(rpc.params) ? rpc.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args = isRecord(params.arguments) ? params.arguments : {};

    if (!MCP_TOOLS.some((t) => t.name === name)) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown tool: ${name}` },
      };
    }

    try {
      let data: unknown;
      switch (name as McpToolName) {
        case "relay_status":
          data = handleRelayStatus(ctx, auth, baseUrl, args);
          break;
        case "relay_gpu":
          data = handleRelayGpu(ctx, auth, baseUrl, args);
          break;
        case "relay_draft":
          data = await handleRelayDraft(req, ctx, auth, baseUrl, args);
          break;
        case "relay_report":
          data = await handleRelayReport(req, ctx, auth, baseUrl, args);
          break;
        case "relay_comment":
          data = await handleRelayComment(req, ctx, auth, baseUrl, args);
          break;
      }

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
        err instanceof HttpError
          ? {
              error: {
                code: err.code,
                message: err.message,
                ...(err.details !== undefined ? { details: err.details } : {}),
                ...(err.next ? { next: err.next } : {}),
              },
            }
          : {
              error: {
                code: "INTERNAL_ERROR",
                message: err instanceof Error ? err.message : String(err),
              },
            };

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

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

export async function handleMcpHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();

  if (method === "GET") {
    res.writeHead(405, {
      Allow: "POST, DELETE",
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(
      JSON.stringify({
        error: { code: "VALIDATION_ERROR", message: "Streamable HTTP MCP 仅支持 POST /mcp 与 DELETE /mcp" },
      }),
    );
    return;
  }

  if (method === "DELETE") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method !== "POST") {
    res.writeHead(405, { Allow: "POST, DELETE" });
    res.end();
    return;
  }

  // Strict Bearer token auth for /mcp
  const auth = resolveBearerToken(req.headers.authorization, ctx.db);
  if (!auth) {
    sendError(
      res,
      401,
      "UNAUTHORIZED",
      "访问 /mcp 必须提供有效的 Authorization: Bearer lr_... 个人访问令牌",
      { next: `请在网页端 ${getBaseUrl(req, ctx)}/#/agent 生成个人 Agent 令牌` },
    );
    return;
  }

  let rawText: string;
  try {
    rawText = await readRawBody(req);
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(res, err.status, err.code, err.message);
      return;
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error: invalid JSON" },
    });
    return;
  }

  const baseUrl = getBaseUrl(req, ctx);

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request: empty batch" },
      });
      return;
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of parsed) {
      if (!isRecord(item)) {
        responses.push({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        continue;
      }
      const reply = await handleRpcMessage(item as JsonRpcRequest, req, ctx, auth, baseUrl);
      if (reply) responses.push(reply);
    }
    if (responses.length === 0) {
      res.writeHead(202);
      res.end();
      return;
    }
    sendJson(res, 200, responses);
    return;
  }

  if (!isRecord(parsed)) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    });
    return;
  }

  const reply = await handleRpcMessage(parsed as JsonRpcRequest, req, ctx, auth, baseUrl);
  if (!reply) {
    res.writeHead(202);
    res.end();
    return;
  }
  sendJson(res, 200, reply);
}

// Re-export claim plan type reference so unused import lint stays clean if referenced
export type { ClaimPlan };
