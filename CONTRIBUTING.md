# 参与贡献

欢迎提交小而完整的改进。复杂架构或契约调整请先在 Issue 中说明背景、问题与方案；清晰的小修复可以直接提交 Pull Request。

## 环境与验证

需要 **Node.js >= 24**。本地开发按 [README](README.md) 安装依赖并启动服务（支持 `RELAY_SEED_DEMO=1 npm run dev` 体验演示数据，或 `npm run cf:dev` 本地调试 Cloudflare Workers + D1）。

提交前必须全部通过与 GitHub Actions 一致的 4 项检查：

```sh
npm ci
npm run typecheck
npm test
npm run build
```

## 架构约定

- **单一事实源（`shared/`）**：领域类型、状态机、隐私脱敏、GPU 与数据集缓存匹配、`relay.yaml` 校验与 API 契约全部由 `shared/` 唯一定义，避免在 `server/`、`worker/` 与 `web/` 中分叉实现。
- **双运行时一致**：核心接口、远程 5 工具 HTTP MCP（`POST /mcp`）与人类承诺边界（`HUMAN_APPROVAL_REQUIRED`）须在 Node 自托管后端（`server/`）和 Cloudflare Workers + D1 后端（`worker/`）保持一致；`worker/` 严禁引入 `node:*` 原生模块。
- **控制面红线**：平台只做协作记录与状态流转，不引入文件传输、对象缓存、密钥托管或特定集群调度器绑定。
- **测试数据脱敏**：所有测试（`tests/*.test.ts`）均使用虚构账号、仓库与假令牌样本；严禁提交真实实验数据、本地 SQLite 数据库文件（`data/`）、环境变量文件、真实 Cloudflare `database_id` 或个人本机路径。

## Pull Request

说明解决的问题、关键改动与验证输出；涉及界面变更请兼顾桌面端与移动端（`390×844`）无横向溢出，并可附脱敏截图。

提交代码即表示你有权按本仓库的 [MIT 许可证](LICENSE) 提供该贡献。
