# 安全与隐私

Lab Relay v2.1 是面向小圈子实验室的**私密邀请制控制面**，支持 Node 24 自托管与 Cloudflare Workers + D1 托管。

## 身份认证与访问控制

- **私密邀请制**：首次部署通过 `/api/auth/bootstrap` 初始化首位管理员后，所有新成员注册必须凭管理员签发的一次性有效邀请码（`/api/auth/register`）。未登录访问不泄露任何委托内容、计数或成员信息。
- **密码与令牌存储**：密码使用标准 Web Crypto **PBKDF2-SHA256**（随机盐 + 100,000 次迭代 + 恒定时间比对，Node 端兼容验证历史 `scrypt` 哈希）；浏览器会话 Cookie 设置 `HttpOnly; SameSite=Lax`（HTTPS 下自动加 `Secure`）；个人 Agent 访问令牌（`lr_...`）仅在创建时返回一次明文，数据库只存 **SHA-256** 摘要且支持随时吊销。
- **认证防爆破与 CSRF 防护**：登录、注册与初始化接口受滑动窗口限流保护；Cookie 鉴权的写操作强制校验 `Origin` / `Sec-Fetch-Site` 防跨站请求伪造。
- **人类承诺边界**：服务端状态机（`shared/state-machine.ts`）强制区分浏览器会话（`via: "human"`）与 Agent Bearer 令牌（`via: "agent"`）。Agent 调用发布、接取、标记修复、提交、验收/要求补充、释放或撤下等承诺类接口会被一律拒绝（`HTTP 403 HUMAN_APPROVAL_REQUIRED`）。

## 数据隐私与防泄露边界

- **零数据托管**：平台不接收、缓存或转发代码、数据集或模型权重，也不记录接收端机器主机名或 IP。
- **接取前自动脱敏**：`draft` 仅委托人本人可见；`directed` 指名委托仅双方可见；未接取前，任何非委托人查看委托时，`private_data` 的 `uri` 与 `access` 以及所有执行命令（`commands`）均由服务端自动剥离脱敏（`redactQuestForViewer`），SSE 推送同样按可见性严格过滤。
- **发布前密钥与路径扫描**：`scanForSecretsAndPaths` 与 `evaluateReadiness` 自动拦截常见访问令牌（GitHub / HuggingFace / OpenAI / AWS / Lab Relay）、PEM 私钥、含凭证或签名 URL、硬编码密钥赋值以及 `/Users/`、`/home/`、`C:\Users\` 本机绝对路径。
- **Webhook SSRF 防护**：配置飞书或通用 Webhook 时默认阻断非 HTTP(S) 协议以及 `localhost`、回环地址、RFC1918 私网、`169.254/16` 链路本地地址及 IPv6 私网地址（仅当部署方显式设置 `RELAY_ALLOW_PRIVATE_WEBHOOKS=1` 时放行）。

## 信任边界

- 实验代码、数据集与运行环境完全位于协作双方自有机器上；平台不评估代码安全性，也不自动执行任何远端命令。
- 管理员与部署运维方拥有数据库与实例访问权限，属于系统信任边界，请仅向可信成员开放服务器或 Cloudflare 账号权限，并妥善保管本地 `data/` 备份。

## 报告漏洞

请勿在公开 Issue、讨论或 Pull Request 中披露可利用的安全漏洞细节、私有数据或有效凭证。请优先通过仓库的 GitHub Private Vulnerability Reporting 入口提交，或先私下联系维护者；报告时请附受影响版本、最小复现步骤与脱敏验证信息。
