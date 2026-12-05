# Lab Relay v2.1 架构与实现方案（v7：远程 5 工具 HTTP MCP、零克隆接入与生产加固）

状态：v2.1 精简与生产加固实施中（2026-12-06）。目标与原始需求见 [discussions/product-goal.md](../discussions/product-goal.md)；日常协作约定见 [guides/usage-norms.md](../guides/usage-norms.md)；日光冒险家协会视觉规范见 [docs/design-spec-guild-v2.md](../../design-spec-guild-v2.md)。

> 版本沿革：v1–v5 完成边界收束与静态原型；v6（v2.0）落地全栈控制面、日光协会 UI 与共享契约；**v7（v2.1）**删掉 ~3,655 行本地 CLI/stdio/预检脚本与冗余 `paused/resumed` 状态，由服务端直接托管 **5 工具远程 Streamable HTTP MCP（`POST /mcp`）** 与 **`GET /SKILL.md`**，实验室成员接入 Coding Agent 实现**零克隆、零 `npm install`**，并补充 `/api/health` 与单容器 Docker 生产部署。

---

## 1. 定位与边界（控制面优先）

Lab Relay 是私密邀请制的实验协作控制面：

| 平台承接 | 平台绝不承接 |
| --- | --- |
| 邀请制身份与权限、个人 Agent Token | 传输、缓存、托管任何代码、TB 级数据集或权重文件 |
| `relay.yaml` 解析、4 项发布护栏、密钥/路径扫描与私有字段脱敏 | 保存或分发任何密钥、Token、签名链接 |
| 空闲 GPU 状态板与本地公共数据集缓存匹配 | 对接或控制具体集群调度器（Slurm/K8s/Volc 等） |
| 委托状态机、前置检查、退回/修复、交付与验收、追加派生 | 指标曲线托管（链至 wandb 等外部工具）、积分或排名 |
| 远程 5 工具 HTTP MCP（`/mcp`）、`/SKILL.md`、SSE 实时流与 4 类 Webhook | 本地重型 CLI/Runner 安装包或远端作业拉起/计费 |

---

## 2. 技术栈与目录结构

- **运行时**：Node.js `>=24`（原生内置 `node:sqlite` `DatabaseSync`、`node:http`、`node:crypto`，零原生插件编译）。
- **语言与构建**：全栈 TypeScript（`shared/`、`server/`、`web/`、`tests/`），前端 React 19 + Vite 8（开发态代理 `/api` → `http://127.0.0.1:8787`），YAML 解析采用 `yaml` 包，测试采用 `node:test`（`tsx --test`）。
- **部署**：单进程同时提供 `/api/*`、`/mcp`、`/SKILL.md`、`/install/datasets.example.yaml` 与 `dist/` 静态前端（含 `public/assets/*` 4 张手绘协会美术资产），通过 Docker + 挂载卷持久化 SQLite，并以 `GET /api/health` 做容器健康检查。

```text
shared/
  types.ts          领域实体与值对象（User, Invite, PersonalToken, GpuProfile, RelayManifest, Quest, WebhookConfig 等）
  relay-yaml.ts     parseRelayYaml / serializeRelayYaml / scanForSecretsAndPaths / evaluateReadiness（4 护栏 + 2 承诺）
  state-machine.ts  canViewQuest / redactQuestForViewer / transitionQuest / matchQuestToGpu / deriveFollowUpManifest
  api.ts            API_PATHS（含 /api/health, /mcp, /SKILL.md, /install/datasets.example.yaml）、REST/SSE/MCP 契约
  index.ts          统一导出入口
server/             Node 24+ HTTP + SSE + Remote Streamable HTTP MCP 服务端、node:sqlite 持久化、鉴权、Webhook 与演示种子
web/                React + Vite 纯浅色日光「冒险家委托板」界面（依据 docs/design-spec-guild-v2.md）
public/assets/      4 张定制手绘美术资产（协会大厅画窗、透明盾徽、软木板、羊皮纸）
agent/
  SKILL.md          ~55 行精简 Agent 协作规范（由服务端 GET /SKILL.md 直接分发）
  datasets.example.yaml 本地共享盘公共数据集映射模板（由 GET /install/datasets.example.yaml 分发）
tests/              shared 与 server 端到端集成测试（含 /mcp 5 工具与 /api/health 验证）
```

---

## 3. 单一声明式委托书：`relay.yaml` 与 4 项发布护栏

仓库根目录一份 `relay.yaml` 即是委托规格源头；`parseRelayYaml` 产出规范 camelCase `RelayManifest`（同时兼容常见 snake_case 别名），`serializeRelayYaml` 无损序列化。

### 发布门禁（`evaluateReadiness`：4 项自动护栏 + 2 项人工承诺）

草稿阶段允许随时保存；进入 `open`（发布）前，服务端强制校验以下 6 项阻塞项全部通过：

1. **`reproducible_spec`（可复现规格齐全）**：标题/目标/背景完整、有效 `repoUrl` 与 7–40 位 Commit SHA、`env` 说明、`inputs` 完整（`private_data` 须含 `uri` 与 `access`，未接取前自动脱敏）、`commands.{smoke,run}`、`smokeRef.summary`（>=8 字）、`deliver.{kind,target}`、至少 1 条含 `check` 的可核验验收点、ISO `deadline`、`mode === "directed"` 时已填 `targetUserId`。
2. **`resources_and_resumable`（算力预估有依据且长任务可续跑）**：GPU 型号/卡数/显存/磁盘/预计与上限时长（`maxHours >= estHours`）/人工投入完整、`gpu.basis` 实测依据 >=12 字，且预计超过 8 小时（`estHours > 8`）必须满足 `gpu.resumable === true`。
3. **`no_secret_leaks`（无敏感密钥或签名链接泄露）**：`scanForSecretsAndPaths` 零检出 Token（GitHub/HF/OpenAI/AWS/Lab-Relay）、PEM 私钥、带凭证/签名 URL 与硬编码密钥赋值（不误报 `$VAR` 环境变量占位）。
4. **`no_hardcoded_local_paths`（无本机绝对路径硬编码）**：`scanForSecretsAndPaths` 零检出 `/Users/...`、`/home/...`、`C:\Users\...`（不误报常规 HTTPS URL 中的 `/home/`）。
5. **`pledge_debugged_smoke`**：委托人本人勾选确认「代码已调通且小样本冒烟通过」。
6. **`pledge_dependencies`**：委托人本人勾选确认「依赖可用且接取后及时授权」。

另保留两项非阻塞建议警告：`smoke_duration_warn`（`smokeRef.maxMinutes > 15`）与 `pr_branch_warn`（`deliver.kind === "pr"` 未填 `branch`）。

---

## 4. 空闲 GPU 状态板与本地数据集缓存匹配

每位成员可登记一台或多台常用算力档案（`GpuProfile`，绝不包含主机名/IP）：

- 硬件字段：`gpuModel`、`gpuCount`、`vramGb`、`freeDiskGb`
- 实时状态：`idle_now`（此刻空闲）| `idle_nights`（夜间常空）| `queued`（需排队）| `busy`（暂忙），附可选 `note` 与 `visible` 开关
- 本地公共数据集：`cachedDatasets: string[]`（如 `imagenet-1k`、`nuscenes-v1.0`、`meta-llama/Llama-3-8B`）

`matchQuestToGpu(quest, gpu)` 统一完成硬件匹配与大小写无关的公共数据集缓存命中计算，返回 `cachedHits`、`missingPublic`、`allPublicCached` 与估算节省下载量 `savedDownloadGb`，驱动网页「只看我机器能接的」筛选与远程 MCP `relay_status(match=true)`。

---

## 5. 状态机、权限与隐私脱敏

状态机由 `shared/state-machine.ts` 唯一定义，持久化前经 `transitionQuest` 校验并采用 `version` 乐观锁：

```text
draft ──(publish, 人类)──▶ open ──(claim, 人类)──▶ claimed ──(submit, 人类)──▶ reviewing ──(accept, 人类)──▶ done
                             ▲                        │  ▲                       │
                             └─────(release, 人类)────┘  └──(request_changes)────┘
任意非终态 ──(cancel, 人类委托人)──▶ cancelled
```

- **执行阶段（`phase`，事件日志自动中文化）**：`preparing`（准备中）→ `queued`（排队中）→ `smoking`（冒烟验证）→ `running`（正式运行）→ `collecting`（整理交付）。
- **唯一异常标记（`QuestFlag = "returned"`）**：冒险者或其 Agent 遇代码/环境/冒烟不符/OOM/数据异常时通过 `return_to_owner` 退回，阻塞继续汇报与提交；委托人修复后本人点 `mark_fixed`（可更新 `fixedCommit` 或整份 manifest 并递增 `spec.revision`），清除 `returned` 并回到 `smoking`。（v2.1 已移除冗余 `paused/resumed` 状态。）
- **人类承诺边界（强制校验）**：
  - 仅限人类网页点击（`via === "human"`）：`publish`、`claim`、`mark_fixed`、`submit`、`accept`、`request_changes`、`release`、`cancel`；Agent 调用直接返回 HTTP `403 HUMAN_APPROVAL_REQUIRED` 并附 `#/q/<id>` 网页直达指引。
  - 允许 Agent 通过远程 `/mcp` 执行（`via === "agent"`）：查询/匹配委托、同步 GPU、起草/派生草稿、`precheck`、`progress`、`return`、`draft_submission`、留言。
- **可见范围与脱敏**：未登录不可见任何委托；`draft` 仅委托人可见；`directed` 仅委托人、指定对象与接取者可见；非委托人且未接取时，`private_data` 的 `uri`/`access` 自动剥离（`redacted: true`），`commands` 替换为 `[接取后可见]`（`commandsRedacted: true`），`public_dataset` 完整保留供缓存匹配。
- **多轮追加派生（`deriveFollowUpManifest`）**：从已有或已结案委托一键派生草稿，写入 `parentQuestId` 与 `reusesEnvFrom`。

---

## 6. 远程 5 工具 Streamable HTTP MCP（`POST /mcp`）

v2.1 彻底取消本地 CLI 与 stdio MCP 脚本：Coding Agent（Claude Code / Codex / Cursor / Antigravity）本来就能原生运行 shell、git、探测 `nvidia-smi`/`df` 与读 `~/.config/lab-relay/datasets.yaml`，因此只需配置一条远程 HTTP MCP 端点（带 `Authorization: Bearer <lr_token>`）并加载 `/SKILL.md`：

| MCP 工具 | 用途与关键参数 |
| --- | --- |
| `relay_status` | 查看本人身份、待办（`todo=true`）、单条委托详情（`quest_id`，自动应用隐私脱敏）或按本人算力+本地缓存匹配待接委托（`match=true`） |
| `relay_gpu` | 登记或更新本机 GPU 忙闲状态（`idle_now`/`idle_nights`/`queued`/`busy`）、可用磁盘与本地已缓存公共数据集 ID 列表 |
| `relay_draft` | 上传 `relay.yaml` 创建/更新草稿（自动运行密钥/路径扫描与 4 护栏检查），或通过 `from_quest` 派生复用环境的后续实验草稿，返回 `#/q/<id>` 网页链接 |
| `relay_report` | 统一接收端上报：`kind="precheck"`（前置自查）/ `kind="progress"`（阶段进度）/ `kind="return"`（遇错零调试立即退回）/ `kind="submit"`（上传交付草稿，人类网页最终确认） |
| `relay_comment` | 在委托时间线上发表一条协作留言 |

所有返回均附带结构化 `McpNextAction`（`actor`, `action`, `url`, `hint`），需要人类拍板时直接给出 `#/q/<id>` 链接。

---

## 7. REST API、SSE、Webhook 与 SQLite 存储

所有路径与 DTO 定义在 `shared/api.ts`（`API_PATHS`）：

| 模块 | 关键接口 |
| --- | --- |
| 系统与 Agent 分发 | `GET /api/health`、`POST /mcp`（远程 Streamable HTTP MCP）、`GET /SKILL.md`、`GET /install/datasets.example.yaml` |
| 认证与成员 | `GET /api/auth/me`、`POST /api/auth/bootstrap`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/users` |
| 邀请码与令牌 | `GET/POST /api/invites`、`DELETE /api/invites/:code`、`GET/POST /api/tokens`、`DELETE /api/tokens/:id` |
| 空闲 GPU 板 | `GET/POST /api/gpus`、`PATCH/DELETE /api/gpus/:id` |
| 委托生命周期 | `GET/POST /api/quests`、`GET/PATCH/DELETE /api/quests/:id`、`POST /api/quests/:id/{publish,derive,precheck,claim,progress,return,fix,draft-submission,submit,review,release,cancel,comment}` |
| 通知 Webhook 与 SSE | `GET/POST /api/webhooks`、`PATCH/DELETE /api/webhooks/:id`、`POST /api/webhooks/:id/test`（`feishu`/`generic`，4 事件 `quest_published`/`quest_returned`/`quest_submitted`/`gpu_idle`）；`GET /api/events/stream`（SSE） |

SQLite 表结构（`node:sqlite` WAL，默认 `./data/lab-relay.sqlite`）：`sequences`、`users`、`sessions`、`invites`、`tokens`、`gpus`、`quests`、`quest_events`、`webhooks`。
