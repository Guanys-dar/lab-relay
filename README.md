# 算力搭子 · Lab Relay v2

面向小圈子实验室的私密实验委托板与空闲 GPU 协作控制面：校内缺少算力的委托人发布已经调通的实验委托，拥有空闲或可排队 GPU 的冒险者按需接单运行并交回结果（PR / 链接 / 约定交付物）。

> 源码采用 [MIT 许可证](LICENSE)。原 v0.3.0 GitHub Pages + Issues 版本已保留在本地/历史标签 `archive/v0.3.0-github-issues`（更早版本位于 `v0.2.0-sites`）。

## 核心定位与边界

Lab Relay v2 **只做控制面与协作记录**：

- **平台承接**：邀请制私密访问、委托书（`relay.yaml`）校验与脱敏、空闲 GPU 状态板（含本地已缓存公共数据集）、委托状态机、前置检查与退回记录、实时事件流（SSE）、Agent CLI / MCP 接入、轻量 Webhook 通知（飞书机器人 / 通用 JSON）。
- **平台绝不承接**：传输、缓存或托管任何代码、数据集（可能达 TB 级）、模型权重或密钥；不绑定任何具体集群调度器或执行器。

## 协作分工

- **委托人（师弟 / 发布者）负责「能跑通」**：代码 debug、固定 commit、小规模冒烟实测与参考区间、有依据的显存/磁盘/卡时预估、长任务续跑支持、可访问的依赖说明、可核验的验收点，以及修复一切代码/环境/冒烟/OOM 报错。
- **冒险者（师兄 / 接收者）负责「跑起来、交回来」**：维护自己的 GPU 状态与本地已有公共数据集、核对前置条件、按空闲或排队时机运行简单指令、提交结果并自查验收点；**不负责调试委托人代码**，遇到报错直接退回。
- **Agent 先行，人做承诺**：Agent 负责起草 `relay.yaml`、本地数据集匹配、前置检查、运行与失败自动退回、生成提交草稿；人在网页点击承诺类动作（发布、接取、标记已修复、提交、验收/要求补充、释放、撤下）。

## 项目结构

```text
shared/          单一事实源：领域类型、relay.yaml 解析与发布检查、状态机、脱敏与算力匹配、REST/SSE 契约
server/          Node 24+ HTTP + SSE 后端与 node:sqlite 持久化（邀请制登录、Token、GPU、委托、Webhook）
web/             React + Vite 浅色「冒险家委托板」前端界面
agent/           Agent 原生 CLI（lab-relay）、零额外依赖 MCP stdio 服务与协作 Skill
tests/           node:test 单元测试与集成测试
docs/teamwork/   产品目标、架构方案与六条协作护栏
```

## 快速开始

环境要求：Node.js **24 或更高版本**（原生使用 `node:sqlite`，无需编译原生插件）。

```sh
npm install
npm run dev          # 同时启动后端（127.0.0.1:8787）与前端（127.0.0.1:5173）
```

常用命令：

```sh
npm run dev:server   # 仅启动控制面服务端
npm run dev:web      # 仅启动 Vite 前端（代理 /api -> 127.0.0.1:8787）
npm run typecheck    # TypeScript 类型检查
npm test             # 运行测试套件
npm run build        # 构建前端静态产物
npm run cli -- --help
npm run mcp          # 启动 MCP stdio 服务
```

## 文档

- 产品目标与原始需求：[docs/teamwork/discussions/product-goal.md](docs/teamwork/discussions/product-goal.md)
- v2 架构设计与接口契约：[docs/teamwork/plans/relay-architecture.md](docs/teamwork/plans/relay-architecture.md)
- 日常协作六条护栏：[docs/teamwork/guides/usage-norms.md](docs/teamwork/guides/usage-norms.md)
- 贡献与安全说明：[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
