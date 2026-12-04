# 算力搭子 · Lab Relay

一个完全托管在 GitHub 的实验室算力互助网站。实验发布到 GitHub Issues，有算力的同学通过评论接单，手动运行实验后提交结果，由发布者验收。

[打开网站](https://guanys-dar.github.io/lab-relay/) · [发布实验](https://github.com/Guanys-dar/lab-relay/issues/new?template=experiment.yml)

源码采用 [MIT 许可证](LICENSE)。**网站、任务说明、GitHub 用户名、评论和结果链接均公开可见，请只发布适合公开的信息。**

## 怎么使用

浏览任务不需要登录。发布、接单和验收使用你的 GitHub 账号；网站没有额外注册流程，也不会要求填写 GitHub token、密码或其他凭证。

1. 在网页点击“发布实验”，或打开 [实验委托表单](https://github.com/Guanys-dar/lab-relay/issues/new?template=experiment.yml)。填写代码与数据的固定版本、运行环境、启动命令、GPU 需求、预计耗时及交付要求。
2. 在任务对应的 Issue 下发布一条 `/claim` 评论接单。机器人检查角色与状态，接受第一个有效接单请求；发布者不能接自己的任务。
3. 接单者准备好环境后评论 `/start`，在获得授权的算力上手动运行。
4. 用 `/submit` 提交结果链接与说明；发布者评论 `/approve` 完成验收，或用 `/request_changes` 要求补充。

表单自动添加 `experiment` 标签。只有带此标签的实验 Issue 会被作为任务处理。首次通过校验的表单内容会固定为任务规格；后续修改 Issue 正文不会悄悄替换已确认的参数。需要改实验配置时，按可用状态取消原任务，再创建新任务；运行中先与接单者沟通并记录停止或失败。

网页读取 GitHub Actions 生成的任务快照，更新通常需要约 1–2 分钟，也可能因 Actions 排队而更久。可随时打开原始 Issue 查看最新评论和机器人处理结果；网页状态不是即时推送。

网页快照取最新创建的 200 个带 `experiment` 标签的 Issue 中已初始化的任务，搜索和统计也以此为范围；更早的任务仍可在 GitHub Issues 中查看。单任务最多处理 1,000 条评论和 400 条任务事件，达到相关上限后会明确报错并停止同步，不会静默丢弃历史；请由维护者整理并拆分长期任务。

## 任务命令

每条**新评论只写一个命令**。命令评论发布后不要编辑；编辑过的命令评论会被拒绝，已处理的操作也不会因为编辑而重新执行。输入错误时应另发一条新评论。

| 命令 | 谁可以使用 | 所需状态与作用 |
| --- | --- | --- |
| `/claim` | 非发布者 | 待接单 → 已接单，按评论创建顺序接受首个有效请求 |
| `/start` | 接单者 | 已接单 → 运行中 |
| `/release` | 接单者 | 已接单 → 待接单，释放任务 |
| `/submit https://...` | 接单者 | 运行中 → 待验收；下一行必须填写结果说明 |
| `/approve` | 发布者 | 待验收 → 已完成 |
| `/request_changes 补充要求` | 发布者 | 待验收 → 运行中；要求不能为空 |
| `/fail 失败原因` | 接单者 | 已接单或运行中 → 失败；原因不能为空 |
| `/reopen` | 发布者 | 失败或已取消 → 待接单，清除接单人 |
| `/cancel 可选说明` | 发布者 | 待接单、已接单或失败 → 已取消 |

请用命令改变任务状态，不要依靠 GitHub 的 Close／Reopen 按钮。机器人会让“已完成／已取消”的 Issue 保持关闭，其他状态保持打开；手动开关 Issue 会被同步回任务状态。

提交结果的评论示例：

```text
/submit https://example.org/experiment-results
已完成三个随机种子的实验，链接内包含指标表、配置、完整日志和 checkpoint。
```

网页和机器人不会启动、暂停或终止远端训练。发布前先跑通小样本；接单前确认资源所有方允许实验，以及代码、数据传入和结果传出。验收依据是完成约定运行并交付产物，实验效果没有提升也可以是有效结果。

## 架构

```text
React / Vite 网页 ── GitHub Pages 静态托管
       │
       ├─ 读取 public/data/tasks.json 的任务快照
       └─ 跳转 GitHub Issue 表单和评论
                         │
                  GitHub Actions 机器人
                  校验规格、命令、角色和状态
                         │
                  更新快照并部署 Pages
```

GitHub Issues 保存委托与讨论，GitHub Actions 处理任务状态，GitHub Pages 托管网页。网站不依赖 ChatGPT、Cloudflare、独立数据库或自建登录服务。Pages 本身只提供静态页面，所以发布和状态操作在 GitHub 完成，再由工作流更新网页快照。

机器人使用工作流环境内的 `GITHUB_TOKEN` 调用仓库 API。它只运行默认分支的受信任程序，不会执行 Issue 中的命令、实验仓库代码或用户提交的脚本；访问令牌不会放进网页或任务快照。

## 本地运行

需要 Node.js **24 或更新版本**、npm 和 Git。CI 使用 Node.js 24。

```sh
git clone https://github.com/Guanys-dar/lab-relay.git
cd lab-relay
npm ci
npm run dev
```

打开终端打印的地址。前端位于 `web/`，本地页面读取已有的任务快照，不需要数据库迁移或登录凭证。本地页面中的 GitHub 链接仍指向配置的仓库；需要验证实际发布与评论流程时，请使用测试仓库。

```sh
npm run typecheck
npm test
npm run build
```

自动化测试使用模拟 GitHub 数据检查机器人解析、角色权限、状态转换和重复处理。完整的 GitHub 联调还需要在测试仓库创建实验 Issue、发表评论并观察 Actions 及 Pages 更新。

## 部署到自己的 GitHub

1. Fork 或复制本仓库，启用 Issues 和 GitHub Actions。先在 **Issues → Labels** 中创建 `experiment` 标签，确保实验表单能自动添加它；保留 `.github/ISSUE_TEMPLATE/experiment.yml`。
2. 修改 `web/App.tsx` 的 `REPO_URL` 为自己的仓库地址。修改 `vite.config.ts` 的默认 `base`，或设置 `VITE_BASE_PATH`；本仓库默认为 `/lab-relay/`，普通项目站点应使用 `/<仓库名>/`。
3. 将 `public/data/tasks.json` 的仓库信息改为自己的仓库，清空初始 `tasks` 和 `eventsByTask`。工作流会通过 GitHub 自动提供的 `GITHUB_REPOSITORY` 读取当前仓库，无需另填 token 或写死机器人仓库名。
4. 在仓库的 **Settings → Pages** 中选择 **GitHub Actions** 作为构建和部署来源。部署文件是 `.github/workflows/pages.yml`，工作流名称为 **Publish task board**。
5. 确认工作流可使用 `contents: read`、`issues: write`、`pages: write` 和 `id-token: write` 权限。机器人仅在工作流环境中使用自动提供的 `GITHUB_TOKEN`，无需 PAT。
6. 在 Actions 中手动运行 **Publish task board**，等待成功，再使用 Pages 设置显示的网址。后续主分支推送、实验 Issue 变更和新评论会触发同步及部署；工作流共用一个队列，避免后来的部署取消尚未处理的接单请求。

工作流失败时，先检查 Actions 日志并修复原因，再重新运行。也可以在 **Run workflow** 的 `issue_number` 中填写具体任务编号：机器人会重新核对该任务，再发布快照；留空则只刷新已有任务快照。已处理的命令不会重复执行。

仓库管理员仍可修改源码、工作流、Issue 和评论。机器人校验用于正常协作，不构成无法更改的审计记录。请只给可信维护者仓库写入和管理权限。

## 项目结构

```text
web/                            React / Vite 前端
public/data/tasks.json          公开任务快照
lib/github-tasks.mjs            表单解析及任务状态规则
scripts/sync-issues.mjs         GitHub Issues 同步机器人
.github/ISSUE_TEMPLATE/         实验发布表单
.github/workflows/              检查、同步及 Pages 部署
tests/                         机器人与业务规则测试
```

旧 Sites 版本由 Git 标签 `v0.2.0-sites` 保留，当前构建不使用旧服务。GitHub 账号与旧版昵称身份、恢复码不自动对应；切换源码和部署方式不会自动迁移或删除旧站点的数据。

代码、数据集与结果文件仍保留在原存储中。私有文件本身受原存储权限控制，但放到 Issue 中的链接和描述公开可见。不要发布平台令牌、SSH 私钥、带凭证的临时链接或未获授权的实验数据。

当前版本不包含自动 GPU 调度、实时监控、文件托管或积分结算。参与贡献和报告问题请参考 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。
