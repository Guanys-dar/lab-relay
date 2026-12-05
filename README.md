# 算力搭子 · Lab Relay v2.1

面向小圈子实验室的私密实验委托板与空闲 GPU 协作控制面：缺少算力的委托人发布已经调通的实验委托，拥有空闲或可排队 GPU 的接收者按需接单运行并交回结果（GitHub PR / 外部链接 / 约定交付物）。

> 源码采用 [MIT 许可证](LICENSE)。原 v0.3.0 GitHub Pages + Issues 版本已归档在标签 `archive/v0.3.0-github-issues`（更早版本位于 `v0.2.0-sites`）。

## 核心定位与协作边界

Lab Relay **严格只做控制面与协作记录**：

- **平台承接**：邀请制私密访问、单一 `relay.yaml` 校验与 4 项发布护栏（含密钥/本机路径拦截）、接取前私有字段脱敏、空闲 GPU 状态板（含本地公共数据集缓存命中）、委托状态机与多轮追加派生、**服务端内置 5 工具远程 HTTP MCP（`/mcp`）与 `/SKILL.md` 分发**、飞书/通用 Webhook 通知。
- **平台绝不承接**：传输、缓存或托管任何代码、TB 级数据集、权重或密钥；不绑定任何集群调度器（Slurm/K8s 等）。
- **分工铁律**：
  - **委托人（发布者）负责「能跑通」**：代码 debug、固定 commit、小规模冒烟实测与参考区间、有实测依据的资源预估、>8h 断点续跑、可核验验收点，以及修复一切报错。
  - **冒险者（接收者）负责「跑起来、交回来」**：同步空闲 GPU 与本地公共数据集缓存、核对前置条件、跑简单指令并交回结果；**绝不替委托人调试代码**，遇错直接带日志退回。
  - **Agent 跑腿，人类拍板**：Coding Agent 通过远程 MCP 负责起草、同步算力、前置自查、进度上报、遇错止损退回与交付草稿；所有承诺类动作（发布、接取、已修复、提交、验收/要求补充、释放、撤下）必须本人在网页端点击确认。

---

## 部署方式（推荐：Cloudflare Workers + D1 免费一键托管）

> 为什么不能直接部署在 GitHub Pages（`*.github.io`）？GitHub Pages 仅托管静态文件，无法运行私密登录鉴权、SQLite 持久化与远程 `/mcp` 服务端。最简洁的免费托管方案是 **Cloudflare Workers + D1（免费 Serverless SQLite）+ Static Assets**——一个 HTTPS 域名同时托管网页、REST API、5 工具 `/mcp` 与 `/SKILL.md`，零服务器运维。

### 方式 A：Cloudflare Workers + D1 免费一键托管（3 步，零服务器）

前置准备：免费注册 [Cloudflare](https://dash.cloudflare.com/) 账号，本地安装 Node.js >= 24。

```sh
npm install

# 第 1 步：登录 Cloudflare 并创建免费 D1 数据库（把输出里的 database_id 填入 wrangler.jsonc）
npx wrangler login
npx wrangler d1 create lab-relay

# 第 2 步：初始化远端 D1 数据表结构
npm run cf:migrate:remote

# 第 3 步：构建前端并一键上线（获得 https://lab-relay.<你的子域>.workers.dev）
npm run deploy
```

上线后直接打开分配的 HTTPS 链接，首次访问即引导创建第一位管理员账号并签发课题组邀请码。

本地模拟 Cloudflare Workers + D1 调试：

```sh
npm run build
npm run cf:migrate:local
npm run cf:dev
```

### 方式 B：本地开发 / Node 单进程自托管

环境要求：**Node.js >= 24**（原生内置 `node:sqlite`，零原生插件编译）。

```sh
npm install

# 干净启动（空库，首次打开网页引导创建首位管理员并签发邀请码）
npm run dev

# 或带演示数据一键体验（4 位成员、2 台含本地数据集缓存的 GPU、6 条全周期委托）
RELAY_SEED_DEMO=1 npm run dev
```

开发态访问 **http://127.0.0.1:5173**（自动代理 `/api` 至后端 `http://127.0.0.1:8787`；演示账号 `chenmu` / `hanxu` / `zhouyz` / `xutl`，密码均为 `demo1234`）。

生产单进程启动（同时托管 `/api`、`/mcp`、`/SKILL.md`、SSE 实时流与 `dist/` 前端）：

```sh
npm run build
npm start                  # 默认监听 127.0.0.1:8787，健康检查 GET /api/health
```

### 方式 C：Docker 单容器自托管

```sh
docker compose up -d --build
# 或手动构建：
# docker build -t lab-relay .
# docker run -d --name lab-relay -p 8787:8787 -v lab-relay-data:/app/data \
#   -e HOST=0.0.0.0 -e RELAY_DB_PATH=/app/data/lab-relay.sqlite lab-relay
```

常用环境变量：`HOST`（容器内设为 `0.0.0.0`，本地默认 `127.0.0.1`）、`PORT`（默认 `8787`）、`RELAY_DB_PATH`（默认 `./data/lab-relay.sqlite`）、`RELAY_SEED_DEMO=1`（仅空库生效）。

---

## 成员接入 Coding Agent（零克隆 · 零安装）

实验室成员**无需 clone 本仓库、无需 `npm install`**。登录网页进入 **「接入 Agent」**（`<RELAY_URL>/#/agent`）生成个人令牌 `lr_...`，两步即可接入 Claude Code / Codex / Cursor / Antigravity：

### 1. 配置远程 Streamable HTTP MCP（5 个工具）

```json
{
  "mcpServers": {
    "lab-relay": {
      "type": "http",
      "url": "https://lab-relay.your-subdomain.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer lr_your_token"
      }
    }
  }
}
```

服务端原生暴露的 **5 个 MCP 工具**：

| 工具 | 作用 |
| --- | --- |
| `relay_status` | 查看身份、待办（`todo=true`）、单条委托详情（自动脱敏）或按本机算力+缓存匹配待接委托（`match=true`） |
| `relay_gpu` | 同步本机 GPU 忙闲状态（`idle_now`/`idle_nights`/`queued`/`busy`）、可用磁盘与本地已缓存公共数据集 |
| `relay_draft` | 上传 `relay.yaml` 起草/更新草稿（自动扫描密钥/路径与 4 项护栏），或通过 `from_quest` 派生复用环境的追加实验 |
| `relay_report` | 接收端统一上报：`precheck`（前置检查）/ `progress`（阶段进度）/ `return`（遇错零调试退回）/ `submit`（交付草稿） |
| `relay_comment` | 在委托时间线发表协作留言 |

### 2. 下载协作 Skill 与本地数据集映射（仅接收者需要映射文件）

```sh
# 下载 36 行精简 Agent 规则到本地 Skill 目录
curl -fsSL https://lab-relay.your-subdomain.workers.dev/SKILL.md -o ~/.agents/skills/lab-relay/SKILL.md

# （可选，接收者）配置本地共享盘公共数据集路径，避免重复下载 TB 级数据
mkdir -p ~/.config/lab-relay
curl -fsSL https://lab-relay.your-subdomain.workers.dev/install/datasets.example.yaml -o ~/.config/lab-relay/datasets.yaml
```

---

## 开发测试与项目结构

```sh
npm run typecheck          # 全仓 TypeScript 严格类型检查
npm test                   # 运行 shared、Node server、MCP 与 Cloudflare Worker 全部测试套件
npm run build              # 构建前端生产包（dist/）
```

```text
shared/          单一事实源：领域类型、relay.yaml 解析与 4 护栏检查、状态机、脱敏与算力匹配、REST/SSE/MCP 契约
worker/          Cloudflare Workers + D1 无服务器控制面（纯 Web Standards：API + 5 工具 /mcp + /SKILL.md + ASSETS）
migrations/      Cloudflare D1 SQLite 迁移脚本（0001_init.sql）
server/          Node 24+ HTTP + SSE + Remote HTTP MCP（/mcp）自托管后端、node:sqlite 持久化、Webhook 与演示种子
web/             React 19 + Vite 8 纯浅色日光「冒险家委托板」前端界面
public/assets/   定制手绘冒险家协会美术资产
agent/           SKILL.md 与 datasets.example.yaml（由服务端直接对外分发）
tests/           node:test 单元测试与端到端集成测试（shared / server / mcp / worker）
docs/teamwork/   产品目标、v7 架构设计与六条协作护栏
```

- 产品目标与原始需求：[docs/teamwork/discussions/product-goal.md](docs/teamwork/discussions/product-goal.md)
- v2.1 架构与契约：[docs/teamwork/plans/relay-architecture.md](docs/teamwork/plans/relay-architecture.md)
- 日常协作六条护栏：[docs/teamwork/guides/usage-norms.md](docs/teamwork/guides/usage-norms.md)
- 日光协会视觉规范：[docs/design-spec-guild-v2.md](docs/design-spec-guild-v2.md)
- 贡献与安全说明：[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
