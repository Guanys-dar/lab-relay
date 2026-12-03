# 算力搭子 · Lab Relay

一个实验室内部的算力互助网站。发布实验委托，有算力的同学接单，在自己的环境运行实验，再回传结果供发布者验收。

源码采用 [MIT 许可证](LICENSE)。**开源的是网站代码；实验任务、成员信息和数据库不随源码公开。**

## 已实现

- 发布包含代码版本、数据版本、环境、启动命令和交付要求的实验任务。
- 记录 GPU 型号、卡数、单卡显存、预计耗时、最长运行时间和截止日期。
- 查看任务大厅，搜索任务，按状态及参与关系筛选。
- 接单、开始运行、退单、报告失败、提交结果、验收或要求补充。
- 服务端校验角色和任务状态，使用条件更新防止重复接单，保留操作记录。
- Cloudflare D1 持久保存共享任务；支持桌面和手机浏览。

任务从空数据库开始；页面中的模板只帮助填写表单，不会自动发布示例任务。实验由接单者手动执行，网站不连接 GPU、不执行提交的命令，也不收集 SSH 私钥或个人平台令牌。

## 协作流程

```text
待接单 → 已接单 → 运行中 → 待验收 → 已完成
           ↓         ↓         ↓
         退单       失败     补充后重新提交
```

发布者不能接自己的任务。接单者负责开始运行和提交结果；发布者负责验收。已接单但尚未运行的任务可以退单；失败或取消的任务可由发布者重新开放。运行中的实验不能仅凭网站操作自动终止。

发布前先跑通小样本，固定代码和数据版本。接单前确认资源所有方允许这类实验，以及代码、数据传入和结果传出。验收依据是完成约定运行并交付产物，实验效果未提升也可以是有效结果。

## 本地运行

需要 Node.js **22.13.0 或更新版本**、npm 和 Git。CI 使用 Node.js 24。

```sh
git clone https://github.com/Guanys-dar/lab-relay.git
cd lab-relay
npm ci
npm run build
npm run db:migrate:local
npm run dev
```

打开终端打印的本地地址，通常是 `http://localhost:5173`。点击登录会使用仅限本机开发的模拟账号。模拟登录不会进入生产构建；默认只有一个开发账号，完整的跨角色规则由自动化测试验证。

本地数据库存放在被 Git 忽略的 `.wrangler/state/`，与线上数据库独立。初次运行先构建，以生成本地数据库所需的 Worker 配置，再应用迁移。修改数据库结构后执行：

```sh
npm run db:generate
npm run build
npm run db:migrate:local
```

提交生成的 SQL 和 Drizzle 元数据。已应用的迁移应保持不变，后续变更追加新迁移。

## 验证

```sh
npm run typecheck
npm test
npm run build
```

GitHub Actions 对推送和 Pull Request 执行以上检查。测试不需要真实 GPU、GitHub 凭证或 HF 令牌。

本地 API 集成测试覆盖未登录访问、输入校验、同源检查、并发接单、角色权限、提交与验收，以及操作记录。在已构建并应用迁移后，先启动构建产物预览：

```sh
npm start -- --port 8787
```

在另一个终端执行：

```sh
npm run test:api -- http://127.0.0.1:8787
```

该测试仅允许访问本机回环地址，通过模拟身份验证多用户流程，并在本地数据库留下明确标记的验证任务。它应配合 `npm start` 使用；`npm run dev` 的开发登录会清理外部身份请求头。

## 部署与成员访问

当前生产适配目标是 **ChatGPT Sites + Cloudflare Workers + D1**，前端使用 React / Vinext，数据库访问使用 Drizzle。

1. 使用 Sites 创建自己的新站点，取得新的项目 ID。
2. 将 `.openai/hosting.json` 的 `project_id` 替换为新站点的 ID，保留 `d1: "DB"`、`r2: null`。仓库中的 ID 不是部署凭证，也不能用于发布到他人的站点。
3. 通过 Sites 的源码同步、构建、保存版本及部署流程发布。部署产物为 `dist/server/index.js`；Sites 为 `DB` 配置数据库并应用提交的迁移。
4. 保持站点私有，在 Sites 的访问设置中加入获准使用的实验室成员。每名成员登录后才可读写任务。

身份由 Sites 的受信任入口验证，应用使用其注入的用户 ID 关联任务，并在服务端检查每次操作的权限。ChatGPT 登录本身不代表实验室成员资格；成员范围由站点访问设置控制。应用当前没有独立的管理员或邀请管理页面。

**独立部署到其他 Cloudflare 环境时，需要另行实现身份验证和成员访问控制。** 当前应用信任 Sites 注入的身份请求头，不能直接作为公开 Worker 暴露，也不能信任客户端自行提供的 `oai-authenticated-user-*` 请求头。自建网关必须验证身份、移除外部传入的身份头、注入经过验证的身份，并确保 Worker 无法绕过网关访问。仓库不提供其他身份提供方的即用配置。

## 项目结构

```text
app/                 页面、样式及 API 路由
app/chatgpt-auth.ts   Sites 身份适配
lib/task-domain.ts   输入校验、权限和状态转换
db/                  D1 / Drizzle 数据库结构
drizzle/             版本化数据库迁移
tests/               业务规则与并发行为测试
worker/              Cloudflare Worker 入口
scripts/             本地开发及构建工具
.openai/hosting.json  Sites 部署声明
```

代码、数据集及实验结果保留在原有受控存储中，网站只保存描述和链接。不要在任务内容、结果链接或公开 Issue 中粘贴访问令牌、临时签名链接或未获授权的实验数据。访问结果文件仍由原存储的权限控制。

当前版本不包含自动调度、实时 GPU 监控、通知推送、文件上传和积分结算。详细贡献与安全说明见 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [SECURITY.md](SECURITY.md)；第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
