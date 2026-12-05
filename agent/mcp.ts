#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AcceptanceCheckResult,
  type DeliverKind,
  type GpuAvailabilityStatus,
  type GpuProfile,
  type PrecheckItem,
  type QuestPhase,
  type QuestState,
  type ReturnCategory,
  type SubmissionDraftPayload,
} from "../shared";
import {
  createClientFromConfig,
  pickBestGpuMatch,
  RelayApiError,
  type RelayClient,
} from "./client";
import { resolveConfig } from "./config";
import { listLocalDatasetsStatus } from "./datasets";
import {
  formatEnvironmentSnapshot,
  probeLocalEnvironment,
  redactSecretsInText,
  runPublisherPreflight,
  runReceiverPrecheck,
} from "./preflight";

const SERVER_NAME = "lab-relay";
const SERVER_VERSION = "2.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "relay_whoami",
    description:
      "查看当前 Lab Relay 登录身份、控制面地址以及本机 datasets.yaml 已缓存的公共数据集清单。",
    inputSchema: {
      type: "object",
      properties: {
        datasetsFile: {
          type: "string",
          description: "可选，覆盖默认的 ~/.config/lab-relay/datasets.yaml 路径",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_todo",
    description:
      "汇总当前轮到你处理的全部 Lab Relay 事项：被退回待修复、待验收结果、正在执行的委托、指名委托、待发布草稿与匹配本机算力的开放委托，每条均带网页链接与下一步指引。",
    inputSchema: {
      type: "object",
      properties: {
        datasetsFile: {
          type: "string",
          description: "可选，本地公共数据集缓存映射文件路径",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_list",
    description: "查询实验委托列表，支持按状态（draft/open/claimed/reviewing/done/cancelled）、关键词、归属范围与 GPU 档案过滤。",
    inputSchema: {
      type: "object",
      properties: {
        state: {
          type: "string",
          enum: ["draft", "open", "claimed", "reviewing", "done", "cancelled"],
          description: "按委托状态筛选",
        },
        q: { type: "string", description: "关键词搜索（标题/目标/仓库/数据集）" },
        mine: {
          type: "string",
          enum: ["owned", "assigned", "involved"],
          description: "只看我发布的、我接取的或我参与的委托",
        },
        fitGpuId: { type: "string", description: "按服务端登记的 GPU Profile ID 筛选适配委托" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_get",
    description:
      "获取单个委托的完整规格、流转事件日志与发布准备度检查。未接取前私有数据地址与执行命令由服务端自动脱敏。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "委托编号，例如 LR-0001" },
      },
      required: ["questId"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_match",
    description:
      "用当前成员的 GPU 档案（或自动探测的本地显卡/磁盘 + datasets.yaml 本地缓存）匹配待接委托，返回硬件匹配度、本地公共数据集命中清单与预计免下载 GB 数。",
    inputSchema: {
      type: "object",
      properties: {
        state: {
          type: "string",
          enum: ["open", "claimed", "draft", "reviewing", "done"],
          description: "默认匹配 open 状态的待接委托",
        },
        gpuProfileId: {
          type: "string",
          description: "可选，指定用于匹配的已登记 GPU Profile ID",
        },
        datasetsFile: {
          type: "string",
          description: "可选，本地 datasets.yaml 路径",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_draft",
    description:
      "【委托人】校验 relay.yaml（传 yaml 文本或 filePath），强制扫描密钥/签名链接/本机绝对路径并检查发布准备度（可选本地执行 smoke），通过后创建或更新草稿并返回网页发布链接（最终发布必须由本人在网页确认）。",
    inputSchema: {
      type: "object",
      properties: {
        yaml: { type: "string", description: "relay.yaml 原文内容（与 filePath 二选一）" },
        filePath: { type: "string", description: "本地 relay.yaml 文件路径（与 yaml 二选一）" },
        questId: { type: "string", description: "可选，传入已有草稿 ID 时更新该草稿" },
        runSmoke: { type: "boolean", description: "是否先在本地运行 commands.smoke 验证（默认 false）" },
        smokeTimeoutSeconds: { type: "number", description: "本地冒烟超时时间（秒）" },
        cwd: { type: "string", description: "可选，代码仓库工作目录（用于 git 状态检查与冒烟执行）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_derive",
    description:
      "【委托人】基于已有或已结案委托派生追加/消融实验草稿，自动写入 parentQuestId 与 reusesEnvFrom 以便冒险者零成本复用现成环境与数据。",
    inputSchema: {
      type: "object",
      properties: {
        parentQuestId: { type: "string", description: "父委托编号，例如 LR-0001" },
        title: { type: "string", description: "新追加实验标题" },
        goal: { type: "string", description: "新实验目标" },
        context: { type: "string", description: "追加实验说明" },
        commit: { type: "string", description: "新的 7–40 位 Git Commit SHA" },
        deadline: { type: "string", description: "截止日期 YYYY-MM-DD" },
        reusesEnv: { type: "boolean", description: "是否标记可复用父委托环境与数据（默认 true）" },
      },
      required: ["parentQuestId"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_gpu_sync",
    description:
      "【冒险者】将本机 GPU 型号、卡数、显存、可用磁盘、忙闲状态以及 datasets.yaml 中在磁盘实际存在的公共数据集同步到空闲算力板（绝不上传主机名或 IP）。",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["idle_now", "idle_nights", "queued", "busy"],
          description: "当前忙闲状态（默认 idle_now）",
        },
        label: { type: "string", description: "可选，便于自己区分的机器标签（勿填 IP/主机名）" },
        gpuModel: { type: "string", description: "GPU 型号（省略时自动通过 nvidia-smi 探测）" },
        gpuCount: { type: "number", description: "可用卡数（省略时自动探测）" },
        vramGb: { type: "number", description: "单卡显存 GB（省略时自动探测）" },
        freeDiskGb: { type: "number", description: "可用磁盘 GB（省略时自动通过 df 探测）" },
        note: { type: "string", description: "排队或可用时段说明，例如「今晚 22:00 后空闲」" },
        datasetsFile: { type: "string", description: "可选，本地 datasets.yaml 路径" },
        gpuProfileId: { type: "string", description: "可选，更新指定 GPU Profile ID" },
        visible: { type: "boolean", description: "是否在实验室空闲板展示（默认 true）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_precheck",
    description:
      "【冒险者】只读探测本地硬件与 datasets.yaml 公共数据集缓存命中情况（或提交自定义 items），上传前置自查报告到委托并返回网页接取链接（接取必须由人类在网页点击）。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "目标委托编号" },
        gpuProfileId: { type: "string", description: "可选，关联的 GPU Profile ID" },
        datasetsFile: { type: "string", description: "可选，本地 datasets.yaml 路径" },
        gpuModel: { type: "string", description: "可选，手动覆盖 GPU 型号" },
        gpuCount: { type: "number", description: "可选，手动覆盖 GPU 卡数" },
        vramGb: { type: "number", description: "可选，手动覆盖单卡显存 GB" },
        freeDiskGb: { type: "number", description: "可选，手动覆盖可用磁盘 GB" },
        upload: { type: "boolean", description: "是否上传自查报告至服务端（默认 true）" },
        passed: { type: "boolean", description: "仅当手动提供 items 时指定是否通过" },
        summary: { type: "string", description: "仅当手动提供 items 时指定汇总说明" },
        items: {
          type: "array",
          description: "可选，直接提交自定义前置检查项数组；省略时自动执行本地只读探测",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              status: { type: "string", enum: ["pass", "warn", "fail"] },
              detail: { type: "string" },
              cachedLocalPath: { type: "string" },
            },
            required: ["name", "status", "detail"],
          },
        },
      },
      required: ["questId"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_progress",
    description:
      "【冒险者】在已接取的委托上汇报执行阶段（preparing/queued/smoking/running/collecting）、百分比、当前步数或 checkpoint 位置。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "委托编号" },
        phase: {
          type: "string",
          enum: ["preparing", "queued", "smoking", "running", "collecting"],
          description: "当前执行阶段",
        },
        percent: { type: "number", description: "可选，0-100 进度百分比" },
        step: { type: "string", description: "可选，当前步骤或日志摘要" },
        checkpoint: { type: "string", description: "可选，最近断点路径或步数（便于续跑）" },
        note: { type: "string", description: "可选，补充说明" },
        version: { type: "number", description: "可选，乐观锁版本号" },
      },
      required: ["questId", "phase"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_return",
    description:
      "【冒险者·零调试止损】遇到代码异常、依赖报错、冒烟偏离参考区间、显存 OOM 或数据权限问题时，严禁代改委托人代码，立即调用此工具带脱敏尾段日志将委托退回委托人。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "委托编号" },
        category: {
          type: "string",
          enum: [
            "code_error",
            "env_error",
            "smoke_mismatch",
            "oom",
            "data_access",
            "estimate_exceeded",
            "other",
          ],
          description: "错误分类",
        },
        phase: {
          type: "string",
          enum: ["preparing", "queued", "smoking", "running", "collecting"],
          description: "出错阶段（默认由当前阶段推导）",
        },
        reason: { type: "string", description: "简明扼要的错误原因说明" },
        logExcerpt: { type: "string", description: "尾段报错日志（上传前会自动脱敏密钥）" },
        includeEnvSnapshot: {
          type: "boolean",
          description: "是否自动附加无主机名/IP 的安全硬件环境快照（默认 true）",
        },
        version: { type: "number", description: "可选，乐观锁版本号" },
      },
      required: ["questId", "category", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_draft_submission",
    description:
      "【冒险者】实验跑完并核验后，上传交付链接（GitHub PR / 外部链接 / 其他）、实际卡时、指标摘要与验收点自查回执作为交付草稿，返回网页链接请人类复核并点击「提交结果」。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "委托编号" },
        artifactUrl: { type: "string", description: "交付链接（PR URL / 共享存储链接 / 约定路径）" },
        summary: { type: "string", description: "结果摘要与关键指标说明" },
        deliverKind: {
          type: "string",
          enum: ["pr", "link", "other"],
          description: "交付方式（省略时默认取委托书约定）",
        },
        actualCommit: { type: "string", description: "实际运行的 Git Commit SHA（省略时取委托书 commit）" },
        gpuUsed: { type: "string", description: "实际使用的 GPU 规格描述（例如 4×A100 80GB）" },
        actualGpuHours: { type: "number", description: "可选，实际消耗卡时" },
        metrics: {
          type: "object",
          description: "可选，关键指标键值对（如 { val_top1: 81.4 }）",
          additionalProperties: true,
        },
        acceptanceChecks: {
          type: "array",
          description: "可选，逐项验收自查结果；省略时基于委托书验收清单自动生成待复核条目",
          items: {
            type: "object",
            properties: {
              index: { type: "number" },
              text: { type: "string" },
              passed: { type: "boolean" },
              evidence: { type: "string" },
            },
            required: ["index", "text", "passed"],
          },
        },
        adjustments: {
          type: "array",
          description: "可选，在委托书允许的 adjustable 范围内做过的微调记录",
          items: { type: "string" },
        },
        version: { type: "number", description: "可选，乐观锁版本号" },
      },
      required: ["questId", "artifactUrl", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_quest_comment",
    description: "在指定委托的时间线中发表一条简短协作留言（严禁写入密钥或本机路径）。",
    inputSchema: {
      type: "object",
      properties: {
        questId: { type: "string", description: "委托编号" },
        body: { type: "string", description: "留言正文" },
      },
      required: ["questId", "body"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function buildFallbackLocalGpu(datasetsFile?: string): GpuProfile {
  const hw = probeLocalEnvironment();
  const { available } = listLocalDatasetsStatus(datasetsFile);
  return {
    id: "local-probe",
    userId: "local",
    gpuModel: hw.gpuModel,
    gpuCount: hw.gpuCount,
    vramGb: hw.vramGb,
    freeDiskGb: hw.freeDiskGb,
    status: "idle_now",
    cachedDatasets: available.map((d) => d.id),
    visible: true,
    updatedAt: new Date().toISOString(),
    updatedVia: "agent",
  };
}

export interface McpToolExecutionResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function toolOk(payload: unknown): McpToolExecutionResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function toolErr(payload: unknown): McpToolExecutionResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export interface McpRuntimeOptions {
  clientFactory?: () => RelayClient;
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  options: McpRuntimeOptions = {},
): Promise<McpToolExecutionResult> {
  const getClient = () => (options.clientFactory ? options.clientFactory() : createClientFromConfig());

  try {
    switch (name) {
      case "relay_whoami": {
        const client = getClient();
        const cfg = resolveConfig({ datasetsFile: asString(args.datasetsFile) });
        const me = await client.getMe();
        const ds = listLocalDatasetsStatus(cfg.datasetsFile);
        return toolOk({
          user: me.user,
          needsBootstrap: me.needsBootstrap,
          serverUrl: client.baseUrl,
          datasetsFile: ds.catalog.filePath,
          datasetsFileExists: ds.catalog.exists,
          localCachedDatasets: ds.available.map((d) => ({
            id: d.id,
            path: d.path,
            ...(d.note ? { note: d.note } : {}),
          })),
          missingOnDisk: ds.missingOnDisk.map((d) => ({ id: d.id, path: d.path })),
        });
      }

      case "relay_todo": {
        const client = getClient();
        const cfg = resolveConfig({ datasetsFile: asString(args.datasetsFile) });
        const summary = await client.getTodoSummary(buildFallbackLocalGpu(cfg.datasetsFile));
        return toolOk({
          user: summary.user,
          counts: {
            returnedToMe: summary.returnedToMe.length,
            reviewingMine: summary.reviewingMine.length,
            assignedActive: summary.assignedActive.length,
            directedToMe: summary.directedToMe.length,
            drafts: summary.drafts.length,
            assignedWaitingFix: summary.assignedWaitingFix.length,
            matchingOpen: summary.matchingOpen.length,
          },
          returnedToMe: summary.returnedToMe,
          reviewingMine: summary.reviewingMine,
          assignedActive: summary.assignedActive,
          directedToMe: summary.directedToMe,
          drafts: summary.drafts,
          assignedWaitingFix: summary.assignedWaitingFix,
          matchingOpen: summary.matchingOpen.slice(0, 10),
          boardUrl: client.boardUrl(),
        });
      }

      case "relay_quest_list": {
        const client = getClient();
        const res = await client.listQuests({
          state: asString(args.state) as QuestState | undefined,
          q: asString(args.q),
          mine: asString(args.mine) as "owned" | "assigned" | "involved" | undefined,
          fitGpuId: asString(args.fitGpuId),
        });
        return toolOk({
          count: res.quests.length,
          quests: res.quests.map((quest) => ({
            id: quest.id,
            title: quest.spec.title,
            state: quest.state,
            phase: quest.phase,
            flags: quest.flags,
            mode: quest.spec.mode,
            ownerName: quest.ownerName ?? quest.ownerId,
            assigneeName: quest.assigneeName ?? quest.assigneeId,
            gpu: quest.spec.gpu,
            deadline: quest.spec.deadline,
            reusesEnvFrom: quest.reusesEnvFrom,
            webUrl: client.questUrl(quest.id),
          })),
        });
      }

      case "relay_quest_get": {
        const questId = asString(args.questId);
        if (!questId) {
          return toolErr({ code: "VALIDATION_ERROR", message: "缺少必填参数 questId" });
        }
        const client = getClient();
        const detail = await client.getQuest(questId);
        const webUrl = client.questUrl(questId);
        let next = `查看详情与操作：${webUrl}`;
        if (detail.quest.state === "draft") {
          next = `草稿状态：请委托人在网页确认承诺并点击「发布委托」→ ${webUrl}`;
        } else if (detail.quest.state === "open") {
          next = `待接取：可先调用 relay_quest_precheck 执行本地只读检查，再由冒险者在网页点击「接取委托」→ ${webUrl}`;
        } else if (detail.quest.flags.includes("returned")) {
          next = `已退回修复中：委托人修复推送新 commit 后在网页点击「已修复，通知重跑」→ ${webUrl}`;
        } else if (detail.quest.state === "claimed" && detail.quest.submission?.status === "draft") {
          next = `交付草稿已就绪：请冒险者在网页复核并点击「提交结果」→ ${webUrl}`;
        } else if (detail.quest.state === "reviewing") {
          next = `待验收：请委托人在网页核对验收项并点击「确认验收」或「要求补充」→ ${webUrl}`;
        }
        return toolOk({
          quest: detail.quest,
          events: detail.events,
          readiness: detail.readiness,
          webUrl,
          next,
        });
      }

      case "relay_quest_match": {
        const client = getClient();
        const state = (asString(args.state) || "open") as QuestState;
        const gpuProfileId = asString(args.gpuProfileId);
        const cfg = resolveConfig({ datasetsFile: asString(args.datasetsFile) });

        const [me, gpusRes, questsRes] = await Promise.all([
          client.getMe(),
          client.listGpus(),
          client.listQuests({ state }),
        ]);

        let candidateGpus: GpuProfile[] = [];
        if (gpuProfileId) {
          const found = gpusRes.gpus.find((g) => g.id === gpuProfileId);
          if (found) candidateGpus = [found];
        } else if (me.user) {
          candidateGpus = gpusRes.gpus.filter((g) => g.userId === me.user?.id);
        }

        const usedLocalFallback = candidateGpus.length === 0;
        if (usedLocalFallback) {
          candidateGpus = [buildFallbackLocalGpu(cfg.datasetsFile)];
        } else {
          // Enrich registered GPU profiles with locally verified datasets.yaml entries
          const { available } = listLocalDatasetsStatus(cfg.datasetsFile);
          if (available.length > 0) {
            const localIds = available.map((d) => d.id);
            candidateGpus = candidateGpus.map((g) => ({
              ...g,
              cachedDatasets: Array.from(new Set([...g.cachedDatasets, ...localIds])),
            }));
          }
        }

        const matches = questsRes.quests
          .filter((q) => !me.user || q.ownerId !== me.user.id)
          .map((quest) => {
            const match = pickBestGpuMatch(quest, candidateGpus);
            const webUrl = client.questUrl(quest.id);
            return {
              questId: quest.id,
              title: quest.spec.title,
              state: quest.state,
              mode: quest.spec.mode,
              ownerName: quest.ownerName ?? quest.ownerId,
              gpu: quest.spec.gpu,
              deadline: quest.spec.deadline,
              reusesEnvFrom: quest.reusesEnvFrom,
              match,
              webUrl,
              next: match?.compatible
                ? `可先调用 relay_quest_precheck("${quest.id}") 做只读自查，再由本人在网页点击「接取委托」→ ${webUrl}`
                : `当前机器暂不满足硬性条件：${match?.summary ?? "未知"}`,
            };
          })
          .sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));

        return toolOk({
          usedLocalFallback,
          evaluatedGpus: candidateGpus.map((g) => ({
            id: g.id,
            gpuModel: g.gpuModel,
            gpuCount: g.gpuCount,
            vramGb: g.vramGb,
            freeDiskGb: g.freeDiskGb,
            status: g.status,
            cachedDatasets: g.cachedDatasets,
          })),
          count: matches.length,
          compatibleCount: matches.filter((m) => m.match?.compatible).length,
          matches,
        });
      }

      case "relay_quest_draft": {
        const yamlText = asString(args.yaml);
        const filePath = asString(args.filePath);
        if (!yamlText && !filePath) {
          return toolErr({
            code: "VALIDATION_ERROR",
            message: "必须提供 yaml（原文内容）或 filePath（本地 relay.yaml 路径）之一",
          });
        }

        const questId = asString(args.questId);
        const runSmoke = asBoolean(args.runSmoke) ?? false;
        const smokeTimeoutSec = asNumber(args.smokeTimeoutSeconds);
        const cwd = asString(args.cwd) || (filePath ? path.dirname(path.resolve(filePath)) : process.cwd());

        const preflight = await runPublisherPreflight({
          ...(yamlText ? { yamlText } : {}),
          ...(filePath ? { filePath } : {}),
          cwd,
          runSmoke,
          ...(smokeTimeoutSec !== undefined ? { smokeTimeoutMs: smokeTimeoutSec * 1000 } : {}),
        });

        if (preflight.parseErrors.length > 0) {
          return toolErr({
            code: "VALIDATION_ERROR",
            message: "relay.yaml 解析失败，未上传草稿",
            errors: preflight.parseErrors,
            secretFindings: preflight.secretFindings,
            localPathFindings: preflight.localPathFindings,
          });
        }

        if (preflight.secretFindings.length > 0 || preflight.localPathFindings.length > 0) {
          return toolErr({
            code: "READINESS_FAILED",
            message:
              "安全扫描拦截：检测到疑似密钥、签名链接或本机绝对路径（/Users/...、/home/...），严禁上传到 Lab Relay",
            secretFindings: preflight.secretFindings,
            localPathFindings: preflight.localPathFindings,
            next: "请清除所有明文密钥并改用环境变量占位（如 $HF_TOKEN / $IMAGENET_DIR），清除本机绝对路径后重试。",
          });
        }

        if (preflight.smoke && !preflight.smoke.ok) {
          return toolErr({
            code: "SMOKE_FAILED",
            message: "本地冒烟命令未通过，已阻止上传草稿，请先在本地修复代码",
            smoke: preflight.smoke,
          });
        }

        const client = getClient();
        let mutation;
        if (questId) {
          const existing = await client.getQuest(questId);
          mutation = await client.updateQuest(questId, {
            manifest: preflight.manifest,
            version: existing.quest.version,
          });
        } else {
          mutation = await client.createQuest({
            manifest: preflight.manifest,
          });
        }

        const webUrl = client.questUrl(mutation.quest.id);
        const next = mutation.next
          ? mutation.next.includes(webUrl)
            ? mutation.next
            : `${mutation.next}：${webUrl}`
          : `草稿已保存！最终发布属于委托人承诺动作，请由本人在网页端核对检查项、勾选两项承诺并点击「发布委托」：${webUrl}`;
        return toolOk({
          action: questId ? "updated" : "created",
          quest: mutation.quest,
          readiness: mutation.readiness ?? preflight.readiness,
          warnings: preflight.parseWarnings,
          ...(preflight.smoke ? { smoke: preflight.smoke } : {}),
          webUrl,
          next,
        });
      }

      case "relay_quest_derive": {
        const parentQuestId = asString(args.parentQuestId);
        if (!parentQuestId) {
          return toolErr({ code: "VALIDATION_ERROR", message: "缺少必填参数 parentQuestId" });
        }
        const client = getClient();
        const derived = await client.deriveQuest(parentQuestId, {
          title: asString(args.title),
          goal: asString(args.goal),
          context: asString(args.context),
          commit: asString(args.commit),
          deadline: asString(args.deadline),
          reusesEnv: asBoolean(args.reusesEnv) ?? true,
        });
        const webUrl = client.questUrl(derived.quest.id);
        const next = derived.next
          ? derived.next.includes(webUrl)
            ? derived.next
            : `${derived.next}：${webUrl}`
          : `已派生追加实验草稿 ${derived.quest.id}（reusesEnvFrom=${derived.quest.reusesEnvFrom ?? "none"}）。请委托人到网页核对并点击「发布委托」：${webUrl}`;
        return toolOk({
          quest: derived.quest,
          readiness: derived.readiness,
          webUrl,
          next,
        });
      }

      case "relay_gpu_sync": {
        const client = getClient();
        const cfg = resolveConfig({ datasetsFile: asString(args.datasetsFile) });
        const status = (asString(args.status) || "idle_now") as GpuAvailabilityStatus;
        const hw = probeLocalEnvironment({
          gpuModel: asString(args.gpuModel),
          gpuCount: asNumber(args.gpuCount),
          vramGb: asNumber(args.vramGb),
          freeDiskGb: asNumber(args.freeDiskGb),
        });

        const gpuModel = asString(args.gpuModel) || (hw.gpuDetected ? hw.gpuModel : "");
        const gpuCount = asNumber(args.gpuCount) ?? (hw.gpuDetected ? hw.gpuCount : 0);
        const vramGb = asNumber(args.vramGb) ?? (hw.gpuDetected ? hw.vramGb : 0);
        const freeDiskGb = asNumber(args.freeDiskGb) ?? hw.freeDiskGb;

        if (!gpuModel || gpuCount < 1 || vramGb <= 0) {
          return toolErr({
            code: "VALIDATION_ERROR",
            message:
              "未能通过 nvidia-smi 自动探测到显卡规格，请显式传入 gpuModel、gpuCount 与 vramGb",
            hardwareProbe: hw,
          });
        }

        const ds = listLocalDatasetsStatus(cfg.datasetsFile);
        const cachedDatasets = ds.available.map((d) => d.id);
        const synced = await client.syncGpu({
          gpuProfileId: asString(args.gpuProfileId),
          label: asString(args.label),
          gpuModel,
          gpuCount: Math.round(gpuCount),
          vramGb: Math.round(vramGb),
          freeDiskGb: Math.max(0, Math.round(freeDiskGb)),
          status,
          note: asString(args.note),
          cachedDatasets,
          visible: asBoolean(args.visible) ?? true,
        });

        const webUrl = client.boardUrl("gpus");
        return toolOk({
          action: synced.action,
          gpu: synced.gpu,
          localDatasets: {
            filePath: ds.catalog.filePath,
            available: cachedDatasets,
            missingOnDisk: ds.missingOnDisk.map((m) => ({ id: m.id, path: m.path })),
          },
          webUrl,
          next: `已同步算力档案与 ${cachedDatasets.length} 个本地公共数据集缓存。可调用 relay_quest_match 查找匹配委托，或访问 ${webUrl}`,
        });
      }

      case "relay_quest_precheck": {
        const questId = asString(args.questId);
        if (!questId) {
          return toolErr({ code: "VALIDATION_ERROR", message: "缺少必填参数 questId" });
        }
        const client = getClient();
        const cfg = resolveConfig({ datasetsFile: asString(args.datasetsFile) });
        const detail = await client.getQuest(questId);
        const upload = asBoolean(args.upload) ?? true;
        const gpuProfileId = asString(args.gpuProfileId);

        let passed: boolean;
        let items: PrecheckItem[];
        let cachedDatasetHits: string[] = [];
        let missingDatasets: string[] = [];
        let summary: string;
        let extraDetails: Record<string, unknown> = {};

        if (Array.isArray(args.items) && args.items.length > 0) {
          items = args.items
            .filter(isRecord)
            .map((item) => ({
              name: String(item.name ?? ""),
              status: (item.status === "pass" || item.status === "warn" || item.status === "fail"
                ? item.status
                : "warn") as PrecheckItem["status"],
              detail: String(item.detail ?? ""),
              ...(typeof item.cachedLocalPath === "string" && item.cachedLocalPath.trim()
                ? { cachedLocalPath: item.cachedLocalPath.trim() }
                : {}),
            }));
          passed = asBoolean(args.passed) ?? items.every((i) => i.status !== "fail");
          summary =
            asString(args.summary) ||
            (passed ? "前置检查通过" : "前置检查存在未通过项");
        } else {
          const auto = runReceiverPrecheck(detail.quest, {
            datasetsFile: cfg.datasetsFile,
            hardwareOverrides: {
              gpuModel: asString(args.gpuModel),
              gpuCount: asNumber(args.gpuCount),
              vramGb: asNumber(args.vramGb),
              freeDiskGb: asNumber(args.freeDiskGb),
            },
          });
          passed = auto.passed;
          items = auto.items;
          cachedDatasetHits = auto.cachedDatasetHits;
          missingDatasets = auto.missingDatasets;
          summary = auto.summary;
          extraDetails = {
            datasetResolution: auto.datasetResolution,
            hardware: auto.hardware,
          };
        }

        let uploadedReport;
        if (upload) {
          const res = await client.submitPrecheck(questId, {
            ...(gpuProfileId ? { gpuProfileId } : {}),
            passed,
            items,
            cachedDatasetHits,
            missingDatasets,
            summary,
          });
          uploadedReport = res.precheck;
        }

        const webUrl = client.questUrl(questId);
        return toolOk({
          questId,
          uploaded: upload,
          precheck: uploadedReport ?? {
            passed,
            items,
            cachedDatasetHits,
            missingDatasets,
            summary,
          },
          ...extraDetails,
          webUrl,
          next: passed
            ? `只读前置检查通过！正式接取属于冒险者承诺动作，请由本人在网页端选择排程计划并点击「接取委托」：${webUrl}`
            : `前置检查未通过，不建议接取该委托。查看详情：${webUrl}`,
        });
      }

      case "relay_quest_progress": {
        const questId = asString(args.questId);
        const phase = asString(args.phase) as QuestPhase | undefined;
        if (!questId || !phase) {
          return toolErr({ code: "VALIDATION_ERROR", message: "缺少必填参数 questId 或 phase" });
        }
        const client = getClient();
        const res = await client.updateProgress(questId, {
          phase,
          percent: asNumber(args.percent),
          step: asString(args.step),
          checkpoint: asString(args.checkpoint),
          note: asString(args.note),
          version: asNumber(args.version),
        });
        const webUrl = client.questUrl(questId);
        return toolOk({
          quest: res.quest,
          webUrl,
          next: res.next || `进度已更新至 ${phase}。实时看板：${webUrl}`,
        });
      }

      case "relay_quest_return": {
        const questId = asString(args.questId);
        const category = asString(args.category) as ReturnCategory | undefined;
        const reason = asString(args.reason);
        if (!questId || !category || !reason) {
          return toolErr({
            code: "VALIDATION_ERROR",
            message: "缺少必填参数 questId、category 或 reason",
          });
        }
        const client = getClient();
        const rawLog = asString(args.logExcerpt);
        const includeEnv = asBoolean(args.includeEnvSnapshot) ?? true;
        const parts: string[] = [];
        if (rawLog) parts.push(redactSecretsInText(rawLog));
        if (includeEnv) {
          const hw = probeLocalEnvironment();
          parts.push(formatEnvironmentSnapshot(hw));
        }
        const logExcerpt = parts.length > 0 ? parts.join("\n\n") : undefined;

        const res = await client.returnQuest(questId, {
          category,
          phase: asString(args.phase) as QuestPhase | undefined,
          reason,
          ...(logExcerpt ? { logExcerpt } : {}),
          version: asNumber(args.version),
        });
        const webUrl = client.questUrl(questId);
        return toolOk({
          quest: res.quest,
          webUrl,
          next:
            res.next ||
            `已按零调试原则将委托退回委托人（${category}）。请等待委托人修复并点击「已修复」后再重跑冒烟：${webUrl}`,
        });
      }

      case "relay_quest_draft_submission": {
        const questId = asString(args.questId);
        const artifactUrl = asString(args.artifactUrl);
        const summary = asString(args.summary);
        if (!questId || !artifactUrl || !summary) {
          return toolErr({
            code: "VALIDATION_ERROR",
            message: "缺少必填参数 questId、artifactUrl 或 summary",
          });
        }
        const client = getClient();
        const detail = await client.getQuest(questId);
        const q = detail.quest;
        const hw = probeLocalEnvironment();

        let acceptanceChecks: AcceptanceCheckResult[];
        if (Array.isArray(args.acceptanceChecks) && args.acceptanceChecks.length > 0) {
          acceptanceChecks = args.acceptanceChecks.filter(isRecord).map((c, idx) => ({
            index: typeof c.index === "number" ? c.index : idx,
            text: String(c.text ?? q.spec.acceptance[idx]?.text ?? `验收项 ${idx + 1}`),
            passed: Boolean(c.passed),
            ...(typeof c.evidence === "string" && c.evidence.trim()
              ? { evidence: c.evidence.trim() }
              : {}),
          }));
        } else {
          acceptanceChecks = q.spec.acceptance.map((item, index) => ({
            index,
            text: item.text,
            passed: true,
            evidence: item.check ? `请复核：${item.check}` : "已完成并生成草稿，请网页端复核",
          }));
        }

        const rawMetrics = isRecord(args.metrics) ? args.metrics : undefined;
        let metrics: Record<string, string | number> | undefined;
        if (rawMetrics) {
          metrics = {};
          for (const [k, v] of Object.entries(rawMetrics)) {
            if (typeof v === "number" || typeof v === "string") {
              metrics[k] = v;
            }
          }
          if (Object.keys(metrics).length === 0) metrics = undefined;
        }

        const adjustments = Array.isArray(args.adjustments)
          ? args.adjustments.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          : undefined;

        const submission: SubmissionDraftPayload = {
          deliverKind: (asString(args.deliverKind) || q.spec.deliver.kind) as DeliverKind,
          artifactUrl,
          summary,
          actualCommit: asString(args.actualCommit) || q.spec.commit,
          gpuUsed:
            asString(args.gpuUsed) ||
            (hw.gpuDetected
              ? `${hw.gpuCount}×${hw.gpuModel} (${hw.vramGb}GB)`
              : `${q.spec.gpu.count}×${q.spec.gpu.type}`),
          ...(asNumber(args.actualGpuHours) !== undefined
            ? { actualGpuHours: asNumber(args.actualGpuHours) }
            : {}),
          ...(metrics ? { metrics } : {}),
          acceptanceChecks,
          ...(adjustments && adjustments.length > 0 ? { adjustments } : {}),
        };

        const res = await client.draftSubmission(questId, {
          submission,
          version: asNumber(args.version),
        });
        const webUrl = client.questUrl(questId);
        const next = res.next
          ? res.next.includes(webUrl)
            ? res.next
            : `${res.next}：${webUrl}`
          : `交付草稿与验收回执已保存！正式提交属于冒险者承诺动作，请由本人在网页端复核并点击「提交结果」：${webUrl}`;
        return toolOk({
          quest: res.quest,
          submission: res.quest.submission ?? submission,
          webUrl,
          next,
        });
      }

      case "relay_quest_comment": {
        const questId = asString(args.questId);
        const body = asString(args.body);
        if (!questId || !body) {
          return toolErr({ code: "VALIDATION_ERROR", message: "缺少必填参数 questId 或 body" });
        }
        const client = getClient();
        const res = await client.commentQuest(questId, { body: redactSecretsInText(body) });
        const webUrl = client.questUrl(questId);
        return toolOk({
          event: res.event,
          webUrl,
        });
      }

      default:
        return toolErr({ code: "UNKNOWN_TOOL", message: `未知工具：${name}` });
    }
  } catch (err) {
    if (err instanceof RelayApiError) {
      return toolErr(err.toJSON());
    }
    const msg = err instanceof Error ? err.message : String(err);
    return toolErr({ code: "INTERNAL_ERROR", message: msg });
  }
}

export async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  options: McpRuntimeOptions = {},
): Promise<JsonRpcResponse | null> {
  const isNotification = msg.id === undefined;
  const id = msg.id ?? null;

  if (typeof msg.method !== "string") {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid Request: missing method" },
    };
  }

  switch (msg.method) {
    case "initialize": {
      const requestedVersion =
        isRecord(msg.params) && typeof msg.params.protocolVersion === "string"
          ? msg.params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
          instructions:
            "Lab Relay v2 控制面 MCP 工具集：负责草稿预检与密钥扫描、空闲 GPU 与本地公共数据集缓存同步、只读前置检查、进度汇报、零调试报错退回及交付草稿上传。涉及责任承诺的操作（发布、接取、标记修复、提交、验收、释放、撤下）必须由本人在网页端点击确认。",
        },
      };
    }

    case "notifications/initialized":
    case "notifications/cancelled":
      return null;

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };

    case "tools/call": {
      const params = isRecord(msg.params) ? msg.params : {};
      const toolName = typeof params.name === "string" ? params.name : "";
      const toolArgs = isRecord(params.arguments) ? params.arguments : {};

      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: missing tool name" },
        };
      }
      if (!MCP_TOOLS.some((t) => t.name === toolName)) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        };
      }

      const result = await executeMcpTool(toolName, toolArgs, options);
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    default: {
      if (isNotification || msg.method.startsWith("notifications/")) {
        return null;
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      };
    }
  }
}

type FramingMode = "jsonl" | "content-length";

function writeFramedResponse(
  stdout: NodeJS.WritableStream,
  response: JsonRpcResponse,
  mode: FramingMode,
): void {
  const payload = JSON.stringify(response);
  if (mode === "content-length") {
    const byteLen = Buffer.byteLength(payload, "utf8");
    stdout.write(`Content-Length: ${byteLen}\r\n\r\n${payload}`);
  } else {
    stdout.write(`${payload}\n`);
  }
}

export function startStdioMcpServer(
  stdin: NodeJS.ReadableStream = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout,
  options: McpRuntimeOptions = {},
): void {
  let buffer = Buffer.alloc(0);
  let pendingChain: Promise<void> = Promise.resolve();

  const enqueuePayload = (rawJson: string, framing: FramingMode) => {
    pendingChain = pendingChain
      .then(async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          writeFramedResponse(
            stdout,
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error" },
            },
            framing,
          );
          return;
        }

        if (!isRecord(parsed)) {
          writeFramedResponse(
            stdout,
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32600, message: "Invalid Request" },
            },
            framing,
          );
          return;
        }

        const response = await handleJsonRpcMessage(
          parsed as unknown as JsonRpcRequest,
          options,
        );
        if (response) {
          writeFramedResponse(stdout, response, framing);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[lab-relay-mcp] unhandled error: ${msg}\n`);
      });
  };

  const drainBuffer = (flushRemainder = false) => {
    while (buffer.length > 0) {
      // Skip leading blank CR/LF bytes
      let offset = 0;
      while (offset < buffer.length && (buffer[offset] === 0x0d || buffer[offset] === 0x0a)) {
        offset += 1;
      }
      if (offset > 0) {
        buffer = buffer.subarray(offset);
      }
      if (buffer.length === 0) break;

      const prefix = buffer.subarray(0, Math.min(32, buffer.length)).toString("ascii");
      if (/^content-length\s*:/i.test(prefix)) {
        let sepIdx = buffer.indexOf("\r\n\r\n");
        let sepLen = 4;
        if (sepIdx === -1) {
          sepIdx = buffer.indexOf("\n\n");
          sepLen = 2;
        }
        if (sepIdx === -1) {
          // Wait for full headers
          break;
        }
        const headerText = buffer.subarray(0, sepIdx).toString("ascii");
        const match = /content-length\s*:\s*(\d+)/i.exec(headerText);
        if (!match) {
          // Discard malformed header block
          buffer = buffer.subarray(sepIdx + sepLen);
          continue;
        }
        const contentLen = Number.parseInt(match[1], 10);
        const bodyStart = sepIdx + sepLen;
        if (buffer.length < bodyStart + contentLen) {
          // Wait for full body
          break;
        }
        const bodyText = buffer.subarray(bodyStart, bodyStart + contentLen).toString("utf8");
        buffer = buffer.subarray(bodyStart + contentLen);
        enqueuePayload(bodyText, "content-length");
        continue;
      }

      // Newline-delimited JSON-RPC (standard MCP stdio framing)
      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) {
        if (flushRemainder) {
          const line = buffer.toString("utf8").trim();
          buffer = Buffer.alloc(0);
          if (line) enqueuePayload(line, "jsonl");
        }
        break;
      }

      const line = buffer.subarray(0, nlIdx).toString("utf8").trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (line) {
        enqueuePayload(line, "jsonl");
      }
    }
  };

  stdin.on("data", (chunk: Buffer | string) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    buffer = Buffer.concat([buffer, buf]);
    drainBuffer(false);
  });

  stdin.on("end", () => {
    drainBuffer(true);
  });
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href;
  }
}

if (isDirectExecution()) {
  startStdioMcpServer();
}
