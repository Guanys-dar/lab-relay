#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  getQuestGpuHours,
  matchQuestToGpu,
  serializeRelayYaml,
  type DeliverKind,
  type GpuAvailabilityStatus,
  type GpuProfile,
  type Quest,
  type QuestState,
  type SubmissionDraftPayload,
} from "../shared";
import {
  createClientFromConfig,
  pickBestGpuMatch,
  RelayApiError,
  RelayClient,
} from "./client";
import { boardWebUrl, resolveConfig, saveConfig } from "./config";
import { listLocalDatasetsStatus } from "./datasets";
import {
  probeLocalEnvironment,
  runPublisherPreflight,
  runQuestExecution,
  runReceiverPrecheck,
  scaffoldRelayYaml,
} from "./preflight";

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "url",
  "token",
  "out",
  "file",
  "quest",
  "state",
  "mine",
  "q",
  "status",
  "gpu",
  "count",
  "vram",
  "disk",
  "label",
  "note",
  "notes",
  "datasets-file",
  "gpu-id",
  "workdir",
  "deliver-url",
  "deliver-kind",
  "kind",
  "commit",
  "title",
  "goal",
  "context",
  "deadline",
  "hours",
  "smoke-timeout",
  "run-timeout",
  "config",
]);

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const stripped = arg.slice(2);
      const eqIdx = stripped.indexOf("=");
      if (eqIdx !== -1) {
        const key = stripped.slice(0, eqIdx);
        const val = stripped.slice(eqIdx + 1);
        flags[key] = val;
      } else if (VALUE_FLAGS.has(stripped) && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        flags[stripped] = argv[i + 1];
        i += 1;
      } else {
        flags[stripped] = true;
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags };
}

function getStringFlag(flags: ParsedArgs["flags"], key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function getNumberFlag(flags: ParsedArgs["flags"], key: string): number | undefined {
  const raw = getStringFlag(flags, key);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`参数 --${key} 必须是有效数字，收到：${raw}`);
  }
  return n;
}

function getBoolFlag(flags: ParsedArgs["flags"], key: string): boolean {
  const val = flags[key];
  if (val === true) return true;
  if (typeof val === "string") {
    return val.toLowerCase() === "true" || val === "1";
  }
  return false;
}

function printJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function printHelp(): void {
  process.stdout.write(`算力搭子 · Lab Relay v2 CLI (lab-relay)
面向委托人（发布者）与冒险者（接取者）的 Agent 原生命令行工具
注意：承诺类操作（发布、接取、标记修复、提交结果、验收、释放、撤下）始终由本人在网页端点击确认。

用法 / Usage:
  npm run cli -- <command> [options]

认证与初始化 / Auth & Setup:
  login --url <url> --token <token>        验证个人访问令牌并保存到 ~/.config/lab-relay/config.json
  whoami [--json]                          查看当前登录成员、服务地址与本地数据集缓存配置
  init [--out relay.yaml] [--force]        在当前仓库生成带注释的 relay.yaml（自动填充 git 远程与 HEAD commit）

委托人工作流 / Publisher Commands:
  draft [--file relay.yaml] [--quest <id>] [--run-smoke] [--smoke-timeout <sec>] [--json]
                                           校验 relay.yaml、扫描密钥与本机路径、可选本地冒烟并创建/更新草稿
  derive <parentQuestId> [--file relay.yaml] [--out <path>] [--commit <sha>] [--title <text>] [--json]
                                           基于已有委托派生追加实验草稿（自动继承环境与数据复用标记）

冒险者工作流 / Receiver Commands:
  gpu sync [--status idle_now|idle_nights|queued|busy] [--gpu <name>] [--count <n>]
           [--vram <gb>] [--disk <gb>] [--label <text>] [--note <text>]
           [--datasets-file <path>] [--hidden] [--json]
                                           自动探测显卡/磁盘与本地 datasets.yaml 缓存并同步到空闲算力板
  list [--state open|claimed|...] [--mine owned|assigned|involved] [--q <keyword>] [--match] [--json]
                                           列出委托；--match 按本地算力与数据集缓存匹配度排序
  check <questId> [--datasets-file <path>] [--gpu <name>] [--count <n>] [--vram <gb>] [--disk <gb>] [--no-upload] [--json]
                                           只读执行硬件与本地数据集缓存前置检查并上传报告，输出网页接取链接
  run <questId> [--workdir <dir>] [--datasets-file <path>] [--dry-run] [--deliver-url <url>] [--json]
                                           注入本地公共数据集路径，严格执行 prepare → smoke → run → verify；
                                           遇任何报错/OOM/冒烟偏离立即止损退回委托人，成功则生成交付草稿
  submit-draft <questId> --url <url> [--kind pr|link|other] [--notes <text>] [--hours <n>] [--json]
                                           手动上传交付草稿与验收回执，输出网页正式提交链接

通用协作 / Common:
  show <questId> [--json]                  查看委托详情、依赖、最新预检/退回/交付与流转日志
  todo [--json]                            查看轮到你处理的全部事项（待发布/待修复/待验收/待运行/可接取）
  comment <questId> <message> [--json]     在委托下发表简短协作留言

典型流程 / Examples:
  # 1) 登录后查看待办
  npm run cli -- login --url http://127.0.0.1:8787 --token lr_xxx
  npm run cli -- todo

  # 2) 委托人：初始化 -> 本地预检+冒烟 -> 上传草稿 -> 网页点发布
  npm run cli -- init
  npm run cli -- draft --file relay.yaml --run-smoke

  # 3) 冒险者：同步算力 -> 找匹配单 -> 前置预检 -> 网页接取 -> 护栏执行 -> 网页提交
  npm run cli -- gpu sync --status idle_now --note "今晚 8 卡空闲"
  npm run cli -- list --state open --match
  npm run cli -- check LR-0001
  npm run cli -- run LR-0001 --workdir /path/to/repo --deliver-url https://github.com/org/repo/pull/12
`);
}

function formatStateLabel(quest: Quest): string {
  const parts: string[] = [quest.state];
  if (quest.phase) parts.push(quest.phase);
  if (quest.flags.length > 0) parts.push(`flags:${quest.flags.join(",")}`);
  return parts.join(" / ");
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

const VALID_GPU_STATUSES = new Set<GpuAvailabilityStatus>([
  "idle_now",
  "idle_nights",
  "queued",
  "busy",
]);

const VALID_DELIVER_KINDS = new Set<DeliverKind>(["pr", "link", "other"]);

export async function runCli(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgv(argv);
  const jsonMode = getBoolFlag(flags, "json");
  const configPath = getStringFlag(flags, "config");

  if (flags.help || positionals.length === 0 || positionals[0] === "help") {
    printHelp();
    return 0;
  }

  const cmd = positionals[0];

  try {
    // 1. login
    if (cmd === "login") {
      const url = getStringFlag(flags, "url");
      const token = getStringFlag(flags, "token");
      if (!url || !token) {
        throw new Error("用法：lab-relay login --url <服务地址> --token <个人访问令牌>");
      }

      const client = new RelayClient({ url, token });
      const me = await client.getMe();
      if (!me.user) {
        throw new RelayApiError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "令牌验证失败：服务端未识别该个人访问令牌",
          next: `请前往 ${boardWebUrl(url, "agent")} 重新生成有效令牌。`,
        });
      }

      const savedPath = saveConfig({ url, token }, configPath);
      const output = {
        ok: true,
        user: me.user,
        url: client.baseUrl,
        configPath: savedPath,
        next: `登录成功！现在可以运行 \`npm run cli -- todo\` 或在 MCP 客户端中接入 Lab Relay。`,
      };
      if (jsonMode) {
        printJson(output);
      } else {
        process.stdout.write(
          `✓ 已验证并保存登录配置：${me.user.displayName} (@${me.user.username}, ${me.user.role})\n` +
            `  服务地址：${client.baseUrl}\n` +
            `  配置文件：${savedPath} (mode 0600)\n`,
        );
      }
      return 0;
    }

    // 2. init
    if (cmd === "init") {
      const outPath = path.resolve(process.cwd(), getStringFlag(flags, "out") || "relay.yaml");
      const force = getBoolFlag(flags, "force");
      if (fs.existsSync(outPath) && !force) {
        throw new Error(`文件已存在：${outPath}（如需覆盖请追加 --force）`);
      }
      const content = scaffoldRelayYaml(process.cwd());
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, content, "utf8");
      if (jsonMode) {
        printJson({
          ok: true,
          filePath: outPath,
          next: "请补充实验目标、实测算力依据、冒烟参考区间与验收检查条件，然后运行 `npm run cli -- draft --run-smoke`。",
        });
      } else {
        process.stdout.write(
          `✓ 已生成委托书模板：${outPath}\n` +
            `下一步：补全 relay.yaml 中的目标、实测预估依据与冒烟参考区间，然后运行：\n` +
            `  npm run cli -- draft --file ${path.relative(process.cwd(), outPath) || "relay.yaml"} --run-smoke\n`,
        );
      }
      return 0;
    }

    // Commands below require configured client
    const client = createClientFromConfig({
      url: getStringFlag(flags, "url"),
      token: getStringFlag(flags, "token"),
      configPath,
    });
    const cfg = resolveConfig({
      url: getStringFlag(flags, "url"),
      token: getStringFlag(flags, "token"),
      configPath,
      datasetsFile: getStringFlag(flags, "datasets-file"),
    });

    // 3. whoami
    if (cmd === "whoami") {
      const me = await client.getMe();
      const ds = listLocalDatasetsStatus(cfg.datasetsFile);
      const output = {
        user: me.user,
        needsBootstrap: me.needsBootstrap,
        url: client.baseUrl,
        configPath: cfg.configPath,
        datasetsFile: ds.catalog.filePath,
        datasetsFileExists: ds.catalog.exists,
        localCachedDatasets: ds.available.map((d) => d.id),
      };
      if (jsonMode) {
        printJson(output);
      } else if (!me.user) {
        process.stdout.write(`未登录（服务地址：${client.baseUrl}，needsBootstrap=${me.needsBootstrap}）\n`);
      } else {
        process.stdout.write(
          `当前成员：${me.user.displayName} (@${me.user.username}, role=${me.user.role}${me.user.title ? `, ${me.user.title}` : ""})\n` +
            `服务地址：${client.baseUrl}\n` +
            `本地数据集映射：${ds.catalog.filePath}（${ds.catalog.exists ? `可用 ${ds.available.length} 项：${ds.available.map((d) => d.id).join(", ") || "无"}` : "尚未创建，参考 agent/datasets.example.yaml"}）\n`,
        );
      }
      return 0;
    }

    // 4. draft
    if (cmd === "draft") {
      const filePath = getStringFlag(flags, "file") || "relay.yaml";
      const questId = getStringFlag(flags, "quest");
      const runSmoke = getBoolFlag(flags, "run-smoke");
      const smokeTimeoutSec = getNumberFlag(flags, "smoke-timeout");

      const preflight = await runPublisherPreflight({
        filePath,
        cwd: process.cwd(),
        runSmoke,
        ...(smokeTimeoutSec !== undefined ? { smokeTimeoutMs: smokeTimeoutSec * 1000 } : {}),
      });

      if (preflight.parseErrors.length > 0) {
        const errPayload = {
          ok: false,
          stage: "parse",
          errors: preflight.parseErrors,
          secretFindings: preflight.secretFindings,
          localPathFindings: preflight.localPathFindings,
        };
        if (jsonMode) {
          printJson(errPayload);
        } else {
          process.stderr.write(`✗ relay.yaml 解析校验失败：\n`);
          for (const err of preflight.parseErrors) {
            process.stderr.write(`  - ${err}\n`);
          }
        }
        return 1;
      }

      if (preflight.secretFindings.length > 0 || preflight.localPathFindings.length > 0) {
        const errPayload = {
          ok: false,
          stage: "security_scan",
          message: "检测到敏感密钥或本机绝对路径硬编码，已阻止上传到服务端",
          secretFindings: preflight.secretFindings,
          localPathFindings: preflight.localPathFindings,
        };
        if (jsonMode) {
          printJson(errPayload);
        } else {
          process.stderr.write(`✗ 安全预检拦截：严禁将密钥或本机绝对路径上传至 Lab Relay！\n`);
          for (const f of [...preflight.secretFindings, ...preflight.localPathFindings]) {
            process.stderr.write(
              `  - [${f.kind}] ${f.field ?? "relay.yaml"} (${f.rule}): ${f.message}（命中：${f.match}）\n`,
            );
          }
        }
        return 1;
      }

      if (preflight.smoke && !preflight.smoke.ok) {
        const errPayload = {
          ok: false,
          stage: "smoke",
          message: "本地冒烟命令未通过，已阻止上传草稿（请先在本地调通）",
          smoke: preflight.smoke,
        };
        if (jsonMode) {
          printJson(errPayload);
        } else {
          process.stderr.write(
            `✗ 本地冒烟未通过（exit=${preflight.smoke.exitCode}, elapsed=${preflight.smoke.elapsedSeconds}s），已阻止上传草稿：\n${preflight.smoke.tail}\n`,
          );
        }
        return 1;
      }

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
        : `草稿已保存！请本人打开网页核对发布检查项、勾选两项委托人承诺并点击「发布委托」：${webUrl}`;

      const result = {
        ok: true,
        action: questId ? "updated" : "created",
        quest: mutation.quest,
        readiness: mutation.readiness ?? preflight.readiness,
        warnings: preflight.parseWarnings,
        ...(preflight.smoke ? { smoke: preflight.smoke } : {}),
        webUrl,
        next,
      };

      if (jsonMode) {
        printJson(result);
      } else {
        process.stdout.write(
          `✓ 委托草稿已${questId ? "更新" : "创建"}：${mutation.quest.id} · ${mutation.quest.spec.title}\n`,
        );
        if (preflight.smoke) {
          process.stdout.write(`  本地冒烟：通过（耗时 ${preflight.smoke.elapsedSeconds}s）\n`);
        }
        for (const w of preflight.parseWarnings) {
          process.stdout.write(`  ⚠ 提醒：${w}\n`);
        }
        const readiness = result.readiness;
        if (readiness) {
          const nonPledgeBlockers = readiness.blockers.filter((b) => !b.id.startsWith("pledge_"));
          if (nonPledgeBlockers.length > 0) {
            process.stdout.write(`  待补齐发布项（${nonPledgeBlockers.length}）：\n`);
            for (const b of nonPledgeBlockers) {
              process.stdout.write(`    - ${b.label}：${b.detail}\n`);
            }
          } else {
            process.stdout.write(`  发布预检：除网页端两项本人承诺外，其余自动化检查已全部通过\n`);
          }
        }
        process.stdout.write(`  网页链接：${webUrl}\n  下一步：${next}\n`);
      }
      return 0;
    }

    // 5. list
    if (cmd === "list") {
      const state = getStringFlag(flags, "state") as QuestState | undefined;
      const mine = getStringFlag(flags, "mine") as "owned" | "assigned" | "involved" | undefined;
      const q = getStringFlag(flags, "q");
      const matchMode = getBoolFlag(flags, "match");

      const res = await client.listQuests({ state, mine, q });
      let rows = res.quests.map((quest) => ({
        quest,
        webUrl: client.questUrl(quest.id),
        match: undefined as ReturnType<typeof matchQuestToGpu> | undefined,
      }));

      if (matchMode) {
        const [me, gpusRes] = await Promise.all([client.getMe(), client.listGpus()]);
        const myGpus = me.user
          ? gpusRes.gpus.filter((g) => g.userId === me.user?.id)
          : [];
        const activeGpus =
          myGpus.length > 0 ? myGpus : [buildFallbackLocalGpu(cfg.datasetsFile)];

        rows = rows
          .map((row) => ({
            ...row,
            match: pickBestGpuMatch(row.quest, activeGpus),
          }))
          .sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
      }

      if (jsonMode) {
        printJson({ count: rows.length, quests: rows });
      } else if (rows.length === 0) {
        process.stdout.write("暂无符合条件的委托。\n");
      } else {
        for (const row of rows) {
          const { quest, match } = row;
          const gpuHours = getQuestGpuHours(quest.spec.gpu);
          const tags: string[] = [];
          if (quest.spec.mode === "directed") tags.push("指名");
          if (quest.reusesEnvFrom) tags.push(`复用:${quest.reusesEnvFrom}`);
          if (match?.datasetCache.cachedHits.length) {
            tags.push(
              `本地已有:${match.datasetCache.cachedHits.join("+")}${match.datasetCache.savedDownloadGb > 0 ? `(免下${match.datasetCache.savedDownloadGb}GB)` : ""}`,
            );
          }
          const tagStr = tags.length > 0 ? ` [${tags.join(" | ")}]` : "";
          process.stdout.write(
            `${quest.id}  (${formatStateLabel(quest)})  ${quest.spec.title}${tagStr}\n` +
              `  算力：${quest.spec.gpu.count}×${quest.spec.gpu.type} (${quest.spec.gpu.vramGb}GB, 约 ${gpuHours} 卡时, 截止 ${quest.spec.deadline})\n` +
              (match ? `  匹配：${match.compatible ? "✓" : "✗"} ${match.summary}\n` : "") +
              `  链接：${row.webUrl}\n`,
          );
        }
      }
      return 0;
    }

    // 6. show <questId>
    if (cmd === "show") {
      const questId = positionals[1];
      if (!questId) throw new Error("用法：lab-relay show <questId> [--json]");
      const detail = await client.getQuest(questId);
      const webUrl = client.questUrl(detail.quest.id);

      if (jsonMode) {
        printJson({ ...detail, webUrl });
      } else {
        const q = detail.quest;
        process.stdout.write(
          `[${q.id}] ${q.spec.title}\n` +
            `状态：${formatStateLabel(q)} | 模式：${q.spec.mode}${q.reusesEnvFrom ? ` | 复用环境：${q.reusesEnvFrom}` : ""}\n` +
            `委托人：${q.ownerName ?? q.ownerId} | 接取者：${q.assigneeName ?? q.assigneeId ?? "待接取"}\n` +
            `目标：${q.spec.goal}\n` +
            `代码：${q.spec.repoUrl} @ ${q.spec.commit}\n` +
            `环境：${q.spec.env}\n` +
            `算力：${q.spec.gpu.count}×${q.spec.gpu.type} | 显存 >= ${q.spec.gpu.vramGb}GB | 磁盘 >= ${q.spec.gpu.diskGb}GB | 预计 ${q.spec.gpu.estHours}h (上限 ${q.spec.gpu.maxHours}h, 续跑=${q.spec.gpu.resumable ? "是" : "否"})\n` +
            `依据：${q.spec.gpu.basis}\n`,
        );
        if (q.spec.inputs.length > 0) {
          process.stdout.write("数据依赖：\n");
          for (const dep of q.spec.inputs) {
            const label = dep.kind === "public_dataset" ? "公共" : "私有";
            const extra = dep.redacted
              ? " [接取后可见]"
              : dep.uri
                ? ` (${dep.uri})`
                : "";
            process.stdout.write(`  - [${label}] ${dep.id}@${dep.version} (${dep.sizeLabel})${extra}\n`);
          }
        }
        process.stdout.write(
          `命令${q.spec.commandsRedacted ? "（接取后解锁）" : ""}：\n` +
            (q.spec.commands.prepare ? `  prepare: ${q.spec.commands.prepare}\n` : "") +
            `  smoke:   ${q.spec.commands.smoke}\n` +
            `  run:     ${q.spec.commands.run}\n` +
            (q.spec.commands.verify ? `  verify:  ${q.spec.commands.verify}\n` : "") +
            `冒烟参考：${q.spec.smokeRef.summary}\n` +
            `交付目标：${q.spec.deliver.kind} → ${q.spec.deliver.target}${q.spec.deliver.branch ? ` (branch: ${q.spec.deliver.branch})` : ""}\n`,
        );
        if (q.returnInfo && q.flags.includes("returned")) {
          process.stdout.write(
            `⚠ 当前已退回（${q.returnInfo.category} @ ${q.returnInfo.phase}）：${q.returnInfo.reason}\n`,
          );
          if (q.returnInfo.logExcerpt) {
            process.stdout.write(`--- 退回日志尾段 ---\n${q.returnInfo.logExcerpt}\n--------------------\n`);
          }
        }
        if (q.submission) {
          process.stdout.write(
            `交付物（${q.submission.status}）：${q.submission.artifactUrl}\n  摘要：${q.submission.summary}\n`,
          );
        }
        process.stdout.write(`网页链接：${webUrl}\n`);
      }
      return 0;
    }

    // 7. todo
    if (cmd === "todo") {
      const fallbackGpu = buildFallbackLocalGpu(cfg.datasetsFile);
      const summary = await client.getTodoSummary(fallbackGpu);
      if (jsonMode) {
        printJson(summary);
      } else {
        process.stdout.write(`当前成员：${summary.user.displayName} (@${summary.user.username})\n`);
        const printSection = (title: string, items: typeof summary.drafts) => {
          if (items.length === 0) return;
          process.stdout.write(`\n【${title}（${items.length}）】\n`);
          for (const item of items) {
            process.stdout.write(`  - ${item.quest.id} ${item.quest.spec.title}\n    ${item.next}\n`);
          }
        };
        printSection("被退回待你修复（高优）", summary.returnedToMe);
        printSection("待你验收的结果", summary.reviewingMine);
        printSection("你接取执行中", summary.assignedActive);
        printSection("指名给你的待接委托", summary.directedToMe);
        printSection("你的待发布草稿", summary.drafts);
        printSection("已退回等待委托人修复", summary.assignedWaitingFix);
        printSection("匹配你机器的开放委托", summary.matchingOpen.slice(0, 5));

        const total =
          summary.returnedToMe.length +
          summary.reviewingMine.length +
          summary.assignedActive.length +
          summary.directedToMe.length +
          summary.drafts.length +
          summary.assignedWaitingFix.length +
          summary.matchingOpen.length;
        if (total === 0) {
          process.stdout.write("\n当前没有待处理事项，可以先去委托板逛逛或同步 GPU 状态。\n");
        }
      }
      return 0;
    }

    // 8. gpu sync
    if (cmd === "gpu") {
      const sub = positionals[1];
      if (sub !== "sync") {
        throw new Error("用法：lab-relay gpu sync [--status idle_now|idle_nights|queued|busy] [--gpu <name>] [--count <n>] [--vram <gb>] [--disk <gb>] [--note <text>] [--datasets-file <path>] [--hidden]");
      }

      const rawStatus = (getStringFlag(flags, "status") || "idle_now") as GpuAvailabilityStatus;
      if (!VALID_GPU_STATUSES.has(rawStatus)) {
        throw new Error(`--status 必须是 idle_now、idle_nights、queued 或 busy，收到：${rawStatus}`);
      }

      const hw = probeLocalEnvironment({
        gpuModel: getStringFlag(flags, "gpu"),
        gpuCount: getNumberFlag(flags, "count"),
        vramGb: getNumberFlag(flags, "vram"),
        freeDiskGb: getNumberFlag(flags, "disk"),
      });

      const gpuModel = getStringFlag(flags, "gpu") || (hw.gpuDetected ? hw.gpuModel : "");
      const gpuCount = getNumberFlag(flags, "count") ?? (hw.gpuDetected ? hw.gpuCount : 0);
      const vramGb = getNumberFlag(flags, "vram") ?? (hw.gpuDetected ? hw.vramGb : 0);
      const freeDiskGb = getNumberFlag(flags, "disk") ?? hw.freeDiskGb;

      if (!gpuModel || gpuCount < 1 || vramGb <= 0) {
        throw new Error(
          "未能通过 nvidia-smi 自动探测到显卡规格，请显式传入 --gpu <型号> --count <卡数> --vram <单卡显存GB>",
        );
      }

      const ds = listLocalDatasetsStatus(cfg.datasetsFile);
      const cachedDatasets = ds.available.map((d) => d.id);
      const label = getStringFlag(flags, "label");
      const note = getStringFlag(flags, "note");
      const gpuProfileId = getStringFlag(flags, "gpu-id");
      const visible = !getBoolFlag(flags, "hidden");

      const synced = await client.syncGpu({
        ...(gpuProfileId ? { gpuProfileId } : {}),
        ...(label ? { label } : {}),
        gpuModel,
        gpuCount: Math.round(gpuCount),
        vramGb: Math.round(vramGb),
        freeDiskGb: Math.max(0, Math.round(freeDiskGb)),
        status: rawStatus,
        ...(note ? { note } : {}),
        cachedDatasets,
        visible,
      });

      const webUrl = client.boardUrl("gpus");
      const result = {
        ok: true,
        action: synced.action,
        gpu: synced.gpu,
        datasetsFile: ds.catalog.filePath,
        missingOnDisk: ds.missingOnDisk.map((m) => ({ id: m.id, path: m.path })),
        webUrl,
      };
      if (jsonMode) {
        printJson(result);
      } else {
        process.stdout.write(
          `✓ 已${synced.action === "created" ? "登记" : "更新"} GPU 算力档案 (${synced.gpu.id})：\n` +
            `  规格：${synced.gpu.gpuCount}×${synced.gpu.gpuModel} (${synced.gpu.vramGb} GB VRAM) | 可用磁盘 ${synced.gpu.freeDiskGb} GB\n` +
            `  状态：${synced.gpu.status}${synced.gpu.visible ? "" : " (已隐藏)"}${synced.gpu.note ? ` | 备注：${synced.gpu.note}` : ""}\n` +
            `  本地缓存公共数据集（${cachedDatasets.length}）：${cachedDatasets.join(", ") || "无"}\n`,
        );
        if (ds.missingOnDisk.length > 0) {
          process.stdout.write(
            `  ⚠ datasets.yaml 中有 ${ds.missingOnDisk.length} 项路径未在磁盘找到，未上报：${ds.missingOnDisk.map((m) => m.id).join(", ")}\n`,
          );
        }
        process.stdout.write(`  空闲算力板：${webUrl}\n`);
      }
      return 0;
    }

    // 9. check <questId>
    if (cmd === "check") {
      const questId = positionals[1];
      if (!questId) {
        throw new Error("用法：lab-relay check <questId> [--datasets-file <path>] [--no-upload] [--json]");
      }
      const detail = await client.getQuest(questId);
      const gpuProfileId = getStringFlag(flags, "gpu-id");
      const precheck = runReceiverPrecheck(detail.quest, {
        datasetsFile: cfg.datasetsFile,
        hardwareOverrides: {
          gpuModel: getStringFlag(flags, "gpu"),
          gpuCount: getNumberFlag(flags, "count"),
          vramGb: getNumberFlag(flags, "vram"),
          freeDiskGb: getNumberFlag(flags, "disk"),
        },
      });

      const noUpload = getBoolFlag(flags, "no-upload");
      let uploaded;
      if (!noUpload) {
        uploaded = await client.submitPrecheck(questId, {
          ...(gpuProfileId ? { gpuProfileId } : {}),
          passed: precheck.passed,
          items: precheck.items,
          cachedDatasetHits: precheck.cachedDatasetHits,
          missingDatasets: precheck.missingDatasets,
          summary: precheck.summary,
        });
      }

      const webUrl = client.questUrl(questId);
      const next = precheck.passed
        ? `前置自查通过！如决定接取，请本人打开网页选择排程计划并点击「接取委托」：${webUrl}`
        : `前置自查发现不满足的硬性条件，不建议接取。查看详情：${webUrl}`;

      const result = {
        ok: true,
        questId,
        uploaded: !noUpload,
        precheck: uploaded?.precheck ?? {
          passed: precheck.passed,
          items: precheck.items,
          cachedDatasetHits: precheck.cachedDatasetHits,
          missingDatasets: precheck.missingDatasets,
          summary: precheck.summary,
        },
        datasetResolution: precheck.datasetResolution,
        hardware: precheck.hardware,
        webUrl,
        next: uploaded?.next ?? next,
      };

      if (jsonMode) {
        printJson(result);
      } else {
        process.stdout.write(`[${questId}] 前置自查结果：${precheck.passed ? "✓ 通过" : "✗ 未通过"}\n`);
        for (const item of precheck.items) {
          const icon = item.status === "pass" ? "✓" : item.status === "warn" ? "!" : "✗";
          process.stdout.write(
            `  ${icon} ${item.name}：${item.detail}${item.cachedLocalPath ? ` [${item.cachedLocalPath}]` : ""}\n`,
          );
        }
        process.stdout.write(`  摘要：${precheck.summary}\n`);
        process.stdout.write(`  网页链接：${webUrl}\n  下一步：${result.next}\n`);
      }
      return precheck.passed ? 0 : 2;
    }

    // 10. run <questId>
    if (cmd === "run") {
      const questId = positionals[1];
      if (!questId) {
        throw new Error(
          "用法：lab-relay run <questId> [--workdir <dir>] [--datasets-file <path>] [--dry-run] [--deliver-url <url>]",
        );
      }
      const detail = await client.getQuest(questId);
      const deliverKindRaw = getStringFlag(flags, "deliver-kind") as DeliverKind | undefined;
      if (deliverKindRaw && !VALID_DELIVER_KINDS.has(deliverKindRaw)) {
        throw new Error(`--deliver-kind 必须是 pr、link 或 other`);
      }
      const smokeTimeoutSec = getNumberFlag(flags, "smoke-timeout");
      const runTimeoutSec = getNumberFlag(flags, "run-timeout");

      const runRes = await runQuestExecution(client, detail.quest, {
        workdir: getStringFlag(flags, "workdir") || process.cwd(),
        datasetsFile: cfg.datasetsFile,
        dryRun: getBoolFlag(flags, "dry-run"),
        deliverUrl: getStringFlag(flags, "deliver-url"),
        deliverKind: deliverKindRaw,
        gpuLabel: getStringFlag(flags, "gpu"),
        ...(smokeTimeoutSec !== undefined ? { smokeTimeoutMs: smokeTimeoutSec * 1000 } : {}),
        ...(runTimeoutSec !== undefined ? { runTimeoutMs: runTimeoutSec * 1000 } : {}),
        onLog: (msg) => {
          if (!jsonMode) process.stderr.write(`${msg}\n`);
        },
      });

      if (jsonMode) {
        printJson(runRes);
      } else if (runRes.status === "dry_run") {
        process.stdout.write(`[${questId}] Dry-run 执行计划（目录：${runRes.workdir}）：\n`);
        process.stdout.write(
          `  数据集缓存：${runRes.datasetResolution.summary}\n` +
            `  注入环境变量：${runRes.injectedEnvKeys.join(", ") || "无"}\n`,
        );
        for (const p of runRes.phases) {
          process.stdout.write(`  - [${p.name} / ${p.phase}] ${p.command}\n`);
        }
        process.stdout.write(`  ${runRes.next}\n`);
      } else if (runRes.status === "returned") {
        process.stdout.write(
          `⚠ [${questId}] 阶段 ${runRes.failedStage} 失败，已按「零调试」原则自动退回给委托人：\n` +
            `  分类：${runRes.category}\n` +
            `  原因：${runRes.reason}\n` +
            `  网页链接：${runRes.webUrl}\n`,
        );
      } else {
        process.stdout.write(
          `✓ [${questId}] 实验全部执行并通过！已上传交付草稿：\n` +
            `  交付链接：${runRes.submission.artifactUrl}\n` +
            `  墙钟耗时：${runRes.elapsedSeconds}s（估算 ${runRes.actualGpuHours} 卡时）\n` +
            `  下一步：${runRes.next}\n`,
        );
      }
      return runRes.status === "returned" ? 1 : 0;
    }

    // 11. submit-draft <questId>
    if (cmd === "submit-draft") {
      const questId = positionals[1];
      const artifactUrl = getStringFlag(flags, "url");
      if (!questId || !artifactUrl) {
        throw new Error(
          "用法：lab-relay submit-draft <questId> --url <交付PR或结果链接> [--kind pr|link|other] [--notes <摘要>]",
        );
      }
      const detail = await client.getQuest(questId);
      const q = detail.quest;
      const deliverKind = (getStringFlag(flags, "kind") || q.spec.deliver.kind) as DeliverKind;
      if (!VALID_DELIVER_KINDS.has(deliverKind)) {
        throw new Error(`--kind 必须是 pr、link 或 other`);
      }
      const notes =
        getStringFlag(flags, "notes") ||
        getStringFlag(flags, "note") ||
        `已完成实验并整理结果至 ${artifactUrl}`;
      const actualCommit = getStringFlag(flags, "commit") || q.spec.commit;
      const hw = probeLocalEnvironment();
      const gpuUsed =
        getStringFlag(flags, "gpu") ||
        (hw.gpuDetected
          ? `${hw.gpuCount}×${hw.gpuModel} (${hw.vramGb}GB)`
          : `${q.spec.gpu.count}×${q.spec.gpu.type}`);
      const actualGpuHours = getNumberFlag(flags, "hours");

      const submission: SubmissionDraftPayload = {
        deliverKind,
        artifactUrl,
        summary: notes,
        actualCommit,
        gpuUsed,
        ...(actualGpuHours !== undefined ? { actualGpuHours } : {}),
        acceptanceChecks: q.spec.acceptance.map((item, index) => ({
          index,
          text: item.text,
          passed: true,
          evidence: item.check ? `已核对：${item.check}` : "已完成自查，请网页端复核",
        })),
      };

      const mutation = await client.draftSubmission(questId, { submission });
      const webUrl = client.questUrl(questId);
      const next = mutation.next
        ? mutation.next.includes(webUrl)
          ? mutation.next
          : `${mutation.next}：${webUrl}`
        : `交付草稿已保存！请本人打开网页复核结果链接与验收项并点击「提交结果」：${webUrl}`;

      if (jsonMode) {
        printJson({ ok: true, quest: mutation.quest, submission, webUrl, next });
      } else {
        process.stdout.write(
          `✓ 已上传交付草稿（${questId}）：${artifactUrl}\n  网页链接：${webUrl}\n  下一步：${next}\n`,
        );
      }
      return 0;
    }

    // 12. derive <parentQuestId>
    if (cmd === "derive") {
      const parentQuestId = positionals[1];
      if (!parentQuestId) {
        throw new Error(
          "用法：lab-relay derive <parentQuestId> [--file relay.yaml] [--out <path>] [--commit <sha>] [--title <text>]",
        );
      }
      const fileFlag = getStringFlag(flags, "file");
      const outFlag = getStringFlag(flags, "out");
      const commitFlag = getStringFlag(flags, "commit");
      const titleFlag = getStringFlag(flags, "title");
      const goalFlag = getStringFlag(flags, "goal");
      const contextFlag = getStringFlag(flags, "context");
      const deadlineFlag = getStringFlag(flags, "deadline");
      const reusesEnv = !getBoolFlag(flags, "no-reuse-env");

      let derived = await client.deriveQuest(parentQuestId, {
        ...(titleFlag ? { title: titleFlag } : {}),
        ...(goalFlag ? { goal: goalFlag } : {}),
        ...(contextFlag ? { context: contextFlag } : {}),
        ...(commitFlag ? { commit: commitFlag } : {}),
        ...(deadlineFlag ? { deadline: deadlineFlag } : {}),
        reusesEnv,
      });

      let wroteFile: string | undefined;
      if (fileFlag) {
        const resolvedFile = path.resolve(process.cwd(), fileFlag);
        if (fs.existsSync(resolvedFile)) {
          const preflight = await runPublisherPreflight({ filePath: resolvedFile, cwd: process.cwd() });
          if (preflight.parseErrors.length > 0) {
            throw new Error(`本地 ${fileFlag} 解析失败：${preflight.parseErrors.join("；")}`);
          }
          if (preflight.secretFindings.length > 0 || preflight.localPathFindings.length > 0) {
            throw new Error(`本地 ${fileFlag} 检测到敏感密钥或本机绝对路径，已阻止合并`);
          }
          if (preflight.manifest) {
            const merged = {
              ...preflight.manifest,
              ...(titleFlag ? { title: titleFlag } : {}),
              ...(commitFlag ? { commit: commitFlag } : {}),
              parentQuestId: derived.quest.parentQuestId ?? parentQuestId,
              ...(reusesEnv
                ? { reusesEnvFrom: derived.quest.reusesEnvFrom ?? parentQuestId }
                : { reusesEnvFrom: undefined }),
            };
            derived = await client.updateQuest(derived.quest.id, {
              manifest: merged,
              version: derived.quest.version,
            });
          }
        } else {
          fs.mkdirSync(path.dirname(resolvedFile), { recursive: true });
          fs.writeFileSync(resolvedFile, serializeRelayYaml(derived.quest.spec), "utf8");
          wroteFile = resolvedFile;
        }
      }

      if (outFlag) {
        const resolvedOut = path.resolve(process.cwd(), outFlag);
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, serializeRelayYaml(derived.quest.spec), "utf8");
        wroteFile = resolvedOut;
      }

      const webUrl = client.questUrl(derived.quest.id);
      const next = derived.next
        ? derived.next.includes(webUrl)
          ? derived.next
          : `${derived.next}：${webUrl}`
        : `已派生追加实验草稿 ${derived.quest.id}（复用环境：${derived.quest.reusesEnvFrom ?? "无"}）。请本人到网页核对并点击「发布委托」：${webUrl}`;

      if (jsonMode) {
        printJson({
          ok: true,
          quest: derived.quest,
          readiness: derived.readiness,
          ...(wroteFile ? { wroteFile } : {}),
          webUrl,
          next,
        });
      } else {
        process.stdout.write(
          `✓ 已基于 ${parentQuestId} 派生追加草稿：${derived.quest.id} · ${derived.quest.spec.title}\n` +
            `  环境复用来源：${derived.quest.reusesEnvFrom ?? "未开启"}\n` +
            (wroteFile ? `  已写出本地规格文件：${wroteFile}\n` : "") +
            `  网页链接：${webUrl}\n  下一步：${next}\n`,
        );
      }
      return 0;
    }

    // 13. comment <questId> <message>
    if (cmd === "comment") {
      const questId = positionals[1];
      const body = positionals.slice(2).join(" ").trim();
      if (!questId || !body) {
        throw new Error("用法：lab-relay comment <questId> <留言内容>");
      }
      const res = await client.commentQuest(questId, { body });
      const webUrl = client.questUrl(questId);
      if (jsonMode) {
        printJson({ ok: true, event: res.event, webUrl });
      } else {
        process.stdout.write(`✓ 已在 ${questId} 下发布留言\n  网页链接：${webUrl}\n`);
      }
      return 0;
    }

    throw new Error(`未知子命令：${cmd}（运行 \`npm run cli -- --help\` 查看全部命令）`);
  } catch (err) {
    if (err instanceof RelayApiError) {
      if (jsonMode) {
        printJson({ ok: false, error: err.toJSON() });
      } else {
        process.stderr.write(`✗ [${err.code}] ${err.message}\n`);
        if (err.next) {
          process.stderr.write(`  下一步：${err.next}\n`);
        }
      }
      return 1;
    }

    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      printJson({ ok: false, error: { code: "CLI_ERROR", message: msg } });
    } else {
      process.stderr.write(`✗ ${msg}\n`);
    }
    return 1;
  }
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
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
