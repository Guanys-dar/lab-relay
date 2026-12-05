# Lab Relay v2 架构与实现方案（v6：控制面闭环与共享契约）

状态：已进入 Lab Relay v2 实施（2026-12-05）。目标与原始需求见 [discussions/product-goal.md](../discussions/product-goal.md)；日常协作约定见 [guides/usage-norms.md](../guides/usage-norms.md)；视觉与交互细节见 [docs/design-spec.md](../../design-spec.md)。

> 版本沿革：v1–v5 完成了边界收束与前端静态原型验证；**v6（Lab Relay v2）**正式落地真实前后端与 Agent 链路：以 `shared/` 为单一事实源，废除机械 7 天周历与 6 脚本 `relay/*.sh`，改用单一 `relay.yaml`、空闲 GPU 状态板（含本地公共数据集缓存匹配）、多轮追加实验派生、零额外依赖 MCP stdio + CLI，以及飞书/通用 Webhook 异步通知。

---

## 1. 定位与边界（控制面优先）

Lab Relay v2 是私密邀请制的实验协作控制面：

| 平台承接 | 平台绝不承接 |
| --- | --- |
| 邀请制身份与权限、个人 Agent Token | 传输、缓存、托管任何代码、TB 级数据集或权重文件 |
| `relay.yaml` 解析、密钥/路径扫描与发布检查、私有字段脱敏 | 保存或分发任何密钥、Token、签名链接 |
| 空闲 GPU 状态板与本地公共数据集缓存匹配 | 对接或控制具体集群调度器（Slurm/K8s/Volc 等） |
| 委托状态机、前置检查、退回/修复、交付与验收、追加派生 | 指标曲线托管（链至 wandb 等外部工具）、积分或排名 |
| 实时 SSE 事件流与 4 类轻量 Webhook 通知 | 自动在远端拉起、杀死或计费 GPU 作业 |

---

## 2. 技术栈与目录结构

- **运行时**：Node.js `>=24`（已验证当前环境 Node `v26.2.0` 原生支持 `node:sqlite` `DatabaseSync`，无需编译 `better-sqlite3` 原生扩展）。
- **语言与构建**：全栈 TypeScript（`shared/`、`server/`、`web/`、`agent/`、`tests/`），前端 React 19 + Vite 8（开发态代理 `/api` → `http://127.0.0.1:8787`），YAML 解析采用 `yaml` 包，测试采用 `node:test`（经 `tsx --test` 运行）。
- **MCP 选型**：`@modelcontextprotocol/sdk` 当前传递依赖过重（引入 express/hono/ajv/jose/zod 等）。v2 的 `agent/mcp.ts` 直接基于标准 JSON-RPC 2.0 over stdio 实现 MCP 协议（`initialize` / `tools/list` / `tools/call` / `ping`），保持零额外依赖与瞬时启动。

```text
shared/
  types.ts          领域实体与值对象（User, Invite, PersonalToken, GpuProfile, RelayManifest, Quest, WebhookConfig 等）
  relay-yaml.ts     parseRelayYaml / serializeRelayYaml / scanForSecretsAndPaths / evaluateReadiness
  state-machine.ts  canViewQuest / redactQuestForViewer / transitionQuest / matchQuestToGpu / deriveFollowUpManifest
  api.ts            API_PATHS、REST 请求/响应 DTO、错误信封与 SSE 事件类型
  index.ts          统一导出入口
server/             Node HTTP + SSE 服务端、node:sqlite 持久化、鉴权与 Webhook 分发
web/                React + Vite 浅色「冒险家委托板」界面（依据 docs/design-spec.md）
agent/              CLI（agent/cli.ts）、MCP stdio 服务（agent/mcp.ts）与协作 Skill
tests/              单元测试与端到端集成测试
```

---

## 3. 单一声明式委托书：`relay.yaml`

仓库根目录一份 `relay.yaml` 即是委托规格源头；解析器 `parseRelayYaml` 产出规范 camelCase `RelayManifest`（同时兼容读入常见 snake_case 别名），`serializeRelayYaml` 负责无损序列化。

```yaml
schemaVersion: 2
title: ViT-L LoRA r=8 图像分类消融实验
goal: 在 ImageNet-1k 上完成 90 epoch 训练并记录 Top-1 准确率
context: 已在单卡 4090 上验证代码与数据流无报错，需要 4×A100 跑完整训练。
commit: 3f2a9c1b4d8e
repoUrl: https://github.com/zhou-lab/vit-lora
env: PyTorch 2.4 / CUDA 12.1 / uv sync --frozen
gpu:
  type: A100 80GB
  count: 4
  vramGb: 80
  diskGb: 300
  estHours: 12
  maxHours: 18
  resumable: true
  basis: 单卡 4090 实测 0.64s/step，4×A100 折算约 12 小时，显存峰值 68 GB
  humanEffort: 约 10 分钟（启动命令并提 PR）
inputs:
  - kind: public_dataset
    id: ImageNet-1k
    version: "2024-06"
    sizeGb: 150
    sizeLabel: 150 GB
    envVar: IMAGENET_DIR
  - kind: private_data
    id: lab-finetune-splits
    version: v2.1
    sizeGb: 4
    sizeLabel: 4 GB
    uri: s3://lab-private-bucket/splits-v2.1.tar.gz
    access: 接取后由委托人线下发只读临时凭据
commands:
  prepare: uv sync --frozen
  smoke: uv run python train.py --smoke --max-steps 50 --data $IMAGENET_DIR
  run: uv run torchrun --nproc_per_node=4 train.py --resume auto --data $IMAGENET_DIR
  verify: uv run python scripts/verify_metrics.py --out outputs/metrics.json
smokeRef:
  summary: 50 step 时 loss 落在 4.2–5.0，单步耗时 0.55–0.80s，显存 <= 72 GB
  maxMinutes: 8
  metrics:
    loss_at_50: [4.2, 5.0]
    sec_per_step: [0.55, 0.8]
deliver:
  kind: pr
  target: https://github.com/zhou-lab/vit-lora
  branch: results/vit-lora-r8
acceptance:
  - text: 跑满 90 个 epoch 并输出最终验证集指标
    check: metrics.json 中 epochs == 90
deadline: "2026-12-20"
thanks: 论文致谢 + 返校请喝咖啡
mode: open
# 多轮追加实验可选字段：
# parentQuestId: LR-0001
# reusesEnvFrom: LR-0001
```

### 发布门禁（`evaluateReadiness`）

草稿阶段允许随时保存；进入 `open`（发布）前，服务端强制校验以下阻塞项全部通过：

1. 标题（>=4 字）、目标（>=8 字）与背景完整。
2. `repoUrl` 有效且 `commit` 为 7–40 位十六进制 Git SHA。
3. 运行环境 `env` 与 GPU 规格齐全，`maxHours >= estHours`，且 `gpu.basis` 有实测依据（>=12 字）。
4. 预计超过 8 小时（`gpu.estHours > 8`）必须满足 `gpu.resumable === true`。
5. 输入依赖 `id` / `version` / `sizeLabel` 完整；`private_data` 必须提供 `uri` 与 `access`（未接取前自动脱敏）。
6. `commands.smoke` 与 `commands.run` 齐全，`smokeRef.summary` 写明可比对的参考区间。
7. `deliver` 明确去处；`acceptance` 至少 1 条且至少 1 条包含可核验 `check`。
8. `deadline` 格式有效；`mode === "directed"` 时已指定 `targetUserId`。
9. `scanForSecretsAndPaths` 零检出：无 GitHub/HF/OpenAI/AWS/Lab-Relay Token、无 PEM 私钥、无带凭证或带签名 URL、无硬编码密钥赋值、无 `/Users/...`、`/home/...` 或 `C:\Users\...` 本机绝对路径。
10. 委托人本人勾选两项承诺：`codeDebuggedAndSmokePassed` 与 `dependenciesAccessible`。

---

## 4. 空闲 GPU 状态板与本地数据集缓存匹配

每位成员可登记一台或多台常用算力档案（`GpuProfile`，绝不包含主机名/IP）：

- 硬件字段：`gpuModel`、`gpuCount`、`vramGb`、`freeDiskGb`
- 实时状态：`idle_now`（此刻空闲）| `idle_nights`（夜间常空）| `queued`（需排队）| `busy`（暂忙），附可选 `note`（排队提示）与 `visible` 开关
- 本地公共数据集：`cachedDatasets: string[]`（如 `imagenet-1k`、`nuscenes-v1.0`、`meta-llama/Llama-3-8B`）

`matchQuestToGpu(quest, gpu)` 统一完成硬件匹配与缓存命中计算：

- 逐项校验卡数、单卡显存、可用磁盘与当前忙闲状态，给出具体中文原因；
- 大小写不敏感比对 `public_dataset` 依赖与 `gpu.cachedDatasets`，返回 `cachedHits`、`missingPublic`、`allPublicCached` 与估算节省下载量 `savedDownloadGb`，驱动网页「只看我机器能接的」筛选、卡片「本地已有数据」标记与 Agent `quest_match`。

---

## 5. 状态机、权限与隐私脱敏

状态机由 `shared/state-machine.ts` 唯一定义，服务端持久化前必须经过 `transitionQuest` 校验并采用 `version` 乐观锁：

```text
draft ──(publish, 人类)──▶ open ──(claim, 人类)──▶ claimed ──(submit, 人类)──▶ reviewing ──(accept, 人类)──▶ done
                             ▲                        │  ▲                       │
                             └─────(release, 人类)────┘  └──(request_changes)────┘
任意非终态 ──(cancel, 人类委托人)──▶ cancelled
```

- **执行阶段（`phase`）**：`preparing` → `queued` → `smoking` → `running` → `collecting`
- **异常标记（`flags`）**：
  - `returned`：冒险者或 Agent 遇代码/环境/冒烟不符/OOM/数据异常时通过 `return_to_owner` 退回，阻塞继续汇报与提交；委托人修复后本人点 `mark_fixed`（可更新 `fixedCommit` 或整份 manifest 并递增 `spec.revision`），清除标记并回到 `smoking`。
  - `paused`：运行中途发现异常时暂停，由委托人决定 `resume` 或 `cancel`。
- **人类承诺边界（强制校验）**：
  - 仅限人类网页点击（`via === "human"`）：`publish`、`claim`、`mark_fixed`、`resume`、`submit`、`accept`、`request_changes`、`release`、`cancel`；Agent 调用将直接返回 `HUMAN_APPROVAL_REQUIRED`。
  - 允许 Agent 执行（`via === "agent" | "human"`）：创建/修改草稿、派生草稿、提交 `precheck`、`update_progress`、`return_to_owner`、`pause`、`draft_submission`、留言与同步 GPU 状态。
- **可见范围与脱敏（`canViewQuest` / `redactQuestForViewer`）**：
  - 未登录不可见任何委托；`draft` 仅委托人本人可见；`directed` 仅委托人、指定对象与接取者可见。
  - 除委托人与当前接取者外，其余可见成员读取委托时，`private_data` 的 `uri` 和 `access` 自动清除并标 `redacted: true`，`commands` 替换为 `[接取后可见]` 并标 `commandsRedacted: true`，`public_dataset` 完整保留以便事前匹配本地缓存。
- **多轮追加派生（`deriveFollowUpManifest`）**：从已有或已结案委托派生草稿，自动继承仓库/环境/依赖/交付配置，并写入 `parentQuestId` 与 `reusesEnvFrom`。

---

## 6. REST API、SSE 与 Webhook 契约

所有路径与 DTO 定义在 `shared/api.ts`（`API_PATHS`）：

| 模块 | 关键接口 |
| --- | --- |
| 认证与成员 | `GET /api/auth/me`、`POST /api/auth/bootstrap`（首任管理员初始化）、`POST /api/auth/register`（凭邀请码）、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/users` |
| 邀请码（管理员） | `GET /api/invites`、`POST /api/invites`、`DELETE /api/invites/:code` |
| Agent 令牌 | `GET /api/tokens`、`POST /api/tokens`（仅返回一次明文）、`DELETE /api/tokens/:id` |
| 空闲 GPU 板 | `GET /api/gpus`、`POST /api/gpus`、`PATCH /api/gpus/:id`、`DELETE /api/gpus/:id` |
| 委托生命周期 | `GET/POST /api/quests`、`GET/PATCH /api/quests/:id`、`POST /api/quests/:id/{publish,derive,precheck,claim,progress,return,fix,pause,resume,draft-submission,submit,review,release,cancel,comment}` |
| 通知 Webhook | `GET/POST /api/webhooks`、`PATCH/DELETE /api/webhooks/:id`、`POST /api/webhooks/:id/test` |
| 实时推送 | `GET /api/events/stream`（SSE：`connected` / `ping` / `quest.updated` / `gpu.updated`） |

### Webhook 异步通知

支持 `feishu`（飞书自定义机器人卡片/文本消息，支持加签密钥）与 `generic`（标准 JSON POST，可选 HMAC 签名），覆盖 4 类关键协作节点：

- `quest_published`：新委托发布（开放委托推送群/订阅者，指名委托仅定向触发）
- `quest_returned`：实验报错退回委托人
- `quest_submitted`：冒险者提交结果待验收
- `gpu_idle`：有成员将 GPU 状态切换为 `idle_now`

---

## 7. SQLite 存储设计（`node:sqlite`）

服务端默认读写 `./data/lab-relay.sqlite`（WAL 模式），核心表结构：

- `users`：`id`, `username` (UNIQUE), `display_name`, `role`, `title`, `password_hash`, `created_at`
- `sessions`：`id`, `user_id`, `expires_at`, `created_at`（HttpOnly Cookie 会话，区分 `via = "human"`）
- `invites`：`code` (PK), `created_by`, `role`, `note`, `expires_at`, `used_by`, `used_at`, `created_at`
- `tokens`：`id`, `user_id`, `name`, `prefix`, `token_hash`, `last_used_at`, `revoked_at`, `created_at`（Bearer 鉴权，标记 `via = "agent"`）
- `gpus`：`id`, `user_id`, `label`, `gpu_model`, `gpu_count`, `vram_gb`, `free_disk_gb`, `status`, `note`, `cached_datasets_json`, `visible`, `updated_at`, `updated_via`
- `quests`：`id`, `owner_id`, `assignee_id`, `assignee_gpu_id`, `state`, `phase`, `flags_json`, `claim_plan`, `claim_note`, `version`, `spec_json`, `pledges_json`, `parent_quest_id`, `reuses_env_from`, `latest_precheck_json`, `return_info_json`, `progress_json`, `submission_json`, `created_at`, `updated_at`, `published_at`, `claimed_at`, `completed_at`
- `quest_events`：`id`, `quest_id`, `actor_id`, `type`, `summary`, `payload_json`, `via`, `created_at`
- `webhooks`：`id`, `user_id`, `name`, `provider`, `url`, `secret`, `events_json`, `enabled`, `last_triggered_at`, `last_status_code`, `last_error`, `created_at`, `updated_at`

---

## 8. Agent 接入架构（CLI + MCP + Skill）

- **CLI（`npm run cli` / `agent/cli.ts`）**：支持登录配置、`draft`（扫描仓库生成/校验 `relay.yaml` 并上传草稿）、`gpu sync`（同步显卡/磁盘/本地缓存数据集）、`match`、`precheck`（探测本地硬件与公共数据集缓存路径）、`run`（执行 `smoke`→`run`→`verify`，遇错自动调用 `/return` 并附带尾段日志）、`draft-submission`（整理指标与 PR 链接草稿）。
- **MCP stdio（`npm run mcp` / `agent/mcp.ts`）**：暴露同源工具集给 Claude Code / Cursor / Codex / Antigravity 等编程 Agent，所有返回携带清晰的 `next` 指引；遇到承诺类动作时直接给出对应网页链接，请人类点击确认。
