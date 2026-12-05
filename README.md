# 算力搭子 · Lab Relay v2

面向小圈子实验室的私密实验委托板与空闲 GPU 协作控制面：校内缺少算力的委托人发布已经调通的实验委托，拥有空闲或可排队 GPU 的冒险者按需接单运行并交回结果（GitHub PR / 外部链接 / 约定交付物）。

> 源码采用 [MIT 许可证](LICENSE)。原 v0.3.0 GitHub Pages + Issues 版本已归档在标签 `archive/v0.3.0-github-issues`（更早版本位于 `v0.2.0-sites`）。

## 核心定位与协作边界

Lab Relay v2 **只做控制面与协作记录**：

- **平台承接**：邀请制私密访问、`relay.yaml` 校验与密钥/本机路径扫描、接取前私有字段自动脱敏、空闲 GPU 状态板（含本地已缓存公共数据集匹配）、委托状态机、前置检查与退回记录、多轮追加实验派生、实时 SSE 事件流、零额外依赖 Agent CLI / MCP 接入、飞书/通用 Webhook 通知。
- **平台绝不承接**：传输、缓存或托管任何代码、数据集（可能达 TB 级）、模型权重或密钥；不接管任何集群调度器（Slurm/K8s 等）。
- **分工铁律**：
  - **委托人（师弟 / 发布者）负责「能跑通」**：代码 debug、固定 commit、小规模冒烟实测与参考区间、有实测依据的显存/磁盘/卡时预估、>8h 断点续跑、可访问依赖与验收点，以及修复一切报错。
  - **冒险者（师兄 / 接收者）负责「跑起来、交回来」**：维护 GPU 忙闲状态与本地公共数据集缓存、核对前置条件、按机器空闲/排队时机运行简单指令、提交结果并自查验收点；**绝不替委托人调试代码**，遇错直接带日志退回。
  - **Agent 跑腿，人类拍板**：CLI / MCP 负责起草预检、数据集本地缓存映射、前置自查、受控执行与失败自动退回、生成交付草稿；所有承诺类动作（发布、接取、标记修复、提交、验收/要求补充、释放、撤下）由服务端强制要求本人在网页端点击确认。

---

## 2 分钟快速启动

环境要求：**Node.js >= 24**（原生使用内置 `node:sqlite`，零原生插件编译）。

### 1. 安装依赖

```sh
npm install
```

### 2. 启动控制面与网页板

- **方式 A：干净生产启动**（默认空库，首次打开网页引导创建首位管理员并生成邀请码）：
  ```sh
  npm run dev
  ```
- **方式 B：带演示数据一键体验**（自动初始化 4 位实验室成员、2 台含缓存数据集的 GPU 与 6 条完整生命周期委托）：
  ```sh
  RELAY_SEED_DEMO=1 npm run dev
  ```
  > 演示管理员账号：`chenmu` / 密码：`demo1234`（也包含 `hanxu`、`zhouyz`、`xutl`）。也可单独执行 `npx tsx server/seed.ts` 灌入演示数据。

启动后访问网页委托板：**http://127.0.0.1:5173**（开发态自动代理 `/api` 至后端 `http://127.0.0.1:8787`）。

生产单进程构建与运行：

```sh
npm run build
npx tsx server/index.ts     # 同时提供 /api 与 dist/ 静态网页（默认 127.0.0.1:8787）
```

常用环境变量：`PORT`（默认 `8787`）、`HOST`（默认 `127.0.0.1`）、`RELAY_DB_PATH`（默认 `./data/lab-relay.sqlite`）、`RELAY_SEED_DEMO=1`（仅在空库时灌入演示数据）。

---

## 接入 Coding Agent（CLI / MCP / Skill）

无需在浏览器与终端之间来回复制提示词：登录网页后前往 **「接入 Agent」**（`http://127.0.0.1:5173/#/agent`）生成个人访问令牌（`lr_...`）。

### 1. CLI 快速登录与常用命令

```sh
# 验证令牌并写入 ~/.config/lab-relay/config.json (mode 0600)
npm run cli -- login --url http://127.0.0.1:8787 --token lr_your_token

# 查看身份与待办（轮到你处理的修复/验收/运行/可接委托）
npm run cli -- whoami
npm run cli -- todo
npm run cli -- --help
```

**委托人（发布者）流程**：

```sh
# 1. 在实验仓库生成带注释的 relay.yaml（自动填充 git remote 与 HEAD commit）
npm run cli -- init

# 2. 校验格式、扫描密钥与本机路径、可选本地跑一遍 smoke，并上传草稿
npm run cli -- draft --file relay.yaml --run-smoke
# -> 输出网页链接 #/q/LR-xxxx，由本人在网页勾选两项承诺并点击「发布委托」

# 3. 结案后追加消融/对照实验（自动标记 reusesEnvFrom，让冒险者复用环境）
npm run cli -- derive LR-0001 --title "ViT-L LoRA r=16 对照实验" --commit <new_sha>
```

**冒险者（接收者）流程**：

```sh
# 1. 一次配置本地共享盘公共数据集映射（避免 TB 级数据重复下载）
mkdir -p ~/.config/lab-relay
cp agent/datasets.example.yaml ~/.config/lab-relay/datasets.yaml
# 按机器共享盘路径编辑 ~/.config/lab-relay/datasets.yaml

# 2. 同步本机显卡、可用磁盘与本地已缓存公共数据集到空闲算力板
npm run cli -- gpu sync --status idle_now --note "今晚 8 卡空闲"

# 3. 按本机算力与数据集缓存匹配度筛选可接委托
npm run cli -- list --state open --match

# 4. 只读执行前置检查并上传报告 -> 输出网页链接由本人点击「接取委托」
npm run cli -- check LR-0001

# 5. 接取解锁命令后，按「先冒烟后运行」护栏执行（自动注入 RELAY_DATASET_* 与 envVar）
#    任意阶段报错 / OOM / 冒烟指标偏离会立即止损退回委托人，绝不继续跑正式训练
npm run cli -- run LR-0001 --workdir /path/to/repo --dry-run
npm run cli -- run LR-0001 --workdir /path/to/repo --deliver-url https://github.com/org/repo/pull/42
# -> 跑通后自动上传交付草稿，由本人在网页复核并点击「提交结果」
```

### 2. 零额外依赖 MCP stdio 服务（Claude Code / Codex / Antigravity）

`agent/mcp.ts` 直接实现标准 JSON-RPC 2.0 over stdio（同时兼容换行分隔 JSONL 与 `Content-Length` 帧格式），暴露 13 个工具：
`relay_whoami`、`relay_todo`、`relay_quest_list`、`relay_quest_get`、`relay_quest_match`、`relay_quest_draft`、`relay_quest_derive`、`relay_gpu_sync`、`relay_quest_precheck`、`relay_quest_progress`、`relay_quest_return`、`relay_quest_draft_submission`、`relay_quest_comment`。

在你的 Coding Agent MCP 配置中加入：

```json
{
  "mcpServers": {
    "lab-relay": {
      "command": "npx",
      "args": ["tsx", "/绝对路径/lab-relay/agent/mcp.ts"],
      "env": {
        "RELAY_URL": "http://127.0.0.1:8787",
        "RELAY_TOKEN": "lr_your_token"
      }
    }
  }
}
```

### 3. 协作 Skill（`agent/SKILL.md`）

将 [agent/SKILL.md](agent/SKILL.md) 放入你的 Agent skills 目录（如 Claude Code / Codex / Antigravity），即可让 Agent 自动遵循「委托人本地调通与冒烟」「冒险者本地数据集映射与零调试止损退回」「人类网页拍板」全套规范。

---

## 运行验证与测试

```sh
npm run typecheck          # 全仓 TypeScript 严格类型检查
npm test                   # 运行 shared / server / agent 全部 node:test 测试套件
npm run build              # 构建前端生产包（dist/）
```

## 项目结构与文档

```text
shared/          单一事实源：领域类型、relay.yaml 解析与发布检查、状态机、脱敏与算力匹配、REST/SSE 契约
server/          Node 24+ HTTP + SSE 后端、node:sqlite 持久化、邀请制鉴权、Webhook 与演示种子
web/             React 19 + Vite 8 浅色「冒险家委托板」前端界面
agent/           Agent 原生 CLI（cli.ts）、零依赖 MCP stdio 服务（mcp.ts）、本地缓存映射、预检执行器与 SKILL.md
tests/           node:test 单元测试与端到端集成测试
docs/teamwork/   产品目标、架构设计与六条协作护栏
```

- 产品目标与原始需求：[docs/teamwork/discussions/product-goal.md](docs/teamwork/discussions/product-goal.md)
- v2 架构设计与接口契约：[docs/teamwork/plans/relay-architecture.md](docs/teamwork/plans/relay-architecture.md)
- 日常协作六条护栏：[docs/teamwork/guides/usage-norms.md](docs/teamwork/guides/usage-norms.md)
- 贡献与安全说明：[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
