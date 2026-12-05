import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Check,
  Copy,
  KeyRound,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type {
  WebhookConfig,
  WebhookEventType,
  WebhookProvider,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { CodeBlock } from "../components/CodeBlock";
import {
  copyToClipboard,
  formatDateTime,
  formatRelativeTime,
  WEBHOOK_EVENT_META,
} from "../lib/format";

const ALL_WEBHOOK_EVENTS: WebhookEventType[] = [
  "quest_published",
  "quest_returned",
  "quest_submitted",
  "gpu_idle",
];

export function AgentPage() {
  const { user, tokens, refreshTokens, pushToast } = useApp();

  // Token creator
  const [tokenName, setTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [freshRawToken, setFreshRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Snippet tab
  const [snippetTab, setSnippetTab] = useState<"cli" | "mcp" | "skill">("mcp");

  // Webhooks state
  const [webhooks, setWebhooks] = useState<WebhookConfig[]>([]);
  const [loadingHooks, setLoadingHooks] = useState(true);
  const [showHookForm, setShowHookForm] = useState(false);
  const [editingHookId, setEditingHookId] = useState<string | null>(null);

  const [hookName, setHookName] = useState("");
  const [hookProvider, setHookProvider] = useState<WebhookProvider>("feishu");
  const [hookUrl, setHookUrl] = useState("");
  const [hookSecret, setHookSecret] = useState("");
  const [hookEvents, setHookEvents] = useState<WebhookEventType[]>([
    "quest_published",
    "quest_returned",
    "quest_submitted",
  ]);
  const [hookEnabled, setHookEnabled] = useState(true);
  const [savingHook, setSavingHook] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const loadWebhooks = useCallback(async () => {
    setLoadingHooks(true);
    try {
      const res = await api.listWebhooks();
      setWebhooks(res.webhooks);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setLoadingHooks(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void refreshTokens();
    void loadWebhooks();
  }, [refreshTokens, loadWebhooks]);

  if (!user) return null;

  const originUrl = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787";
  const tokenPlaceholder = freshRawToken || "<YOUR_RELAY_TOKEN>";

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "lab-relay": {
          command: "npm",
          args: ["run", "--silent", "mcp"],
          cwd: "/path/to/lab-relay",
          env: {
            RELAY_URL: originUrl,
            RELAY_TOKEN: tokenPlaceholder,
          },
        },
      },
    },
    null,
    2,
  );

  const cliSnippet = `# 1. 登录并保存本地配置（~/.config/lab-relay/config.json）
npm run cli -- login --url ${originUrl} --token ${tokenPlaceholder}

# 2. 委托人（校内）：生成 relay.yaml、跑本地冒烟并推送草稿
npm run cli -- init
npm run cli -- draft --run-smoke

# 3. 冒险者（公司集群）：同步空闲显卡与本地数据集缓存、预检并守护运行
npm run cli -- gpu sync --status idle_now --datasets-file ~/.config/lab-relay/datasets.yaml
npm run cli -- list --match
npm run cli -- check LR-0001
npm run cli -- run LR-0001`;

  const skillSnippet = `# 在 Claude Code / Codex / Antigravity 中直接加载项目内置 Skill
仓库路径：agent/SKILL.md

建议在项目或全局指令中告诉你的 Coding Agent：
"协助我使用 Lab Relay 协作跑实验时，先阅读 agent/SKILL.md，并通过 lab-relay MCP 工具执行起草、GPU 同步、只读自查、守护运行与报错退回；所有人类承诺动作（发布/接取/提交/验收）只给出网页链接让我点击确认。"`;

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    setCreatingToken(true);
    try {
      const res = await api.createToken({ name: tokenName.trim() });
      setFreshRawToken(res.rawToken);
      setTokenName("");
      await refreshTokens();
      pushToast("success", "个人访问令牌已生成", "请立即复制保存，页面关闭后将不再展示明文");
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string, name: string) => {
    if (!window.confirm(`确定吊销令牌「${name}」吗？使用该令牌的 CLI / MCP 将立即失效。`)) {
      return;
    }
    try {
      await api.revokeToken(id);
      await refreshTokens();
      pushToast("success", `已吊销令牌「${name}」`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const resetHookForm = () => {
    setEditingHookId(null);
    setHookName("");
    setHookProvider("feishu");
    setHookUrl("");
    setHookSecret("");
    setHookEvents(["quest_published", "quest_returned", "quest_submitted"]);
    setHookEnabled(true);
  };

  const openEditHook = (wh: WebhookConfig) => {
    setEditingHookId(wh.id);
    setHookName(wh.name);
    setHookProvider(wh.provider);
    setHookUrl(wh.url);
    setHookSecret("");
    setHookEvents([...wh.events]);
    setHookEnabled(wh.enabled);
    setShowHookForm(true);
  };

  const toggleHookEvent = (ev: WebhookEventType) => {
    setHookEvents((prev) =>
      prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev],
    );
  };

  const handleSaveHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hookName.trim() || !hookUrl.trim()) {
      pushToast("warn", "请填写通知名称与 Webhook 地址");
      return;
    }
    if (hookEvents.length === 0) {
      pushToast("warn", "请至少勾选 1 项订阅事件");
      return;
    }
    setSavingHook(true);
    try {
      if (editingHookId) {
        await api.updateWebhook(editingHookId, {
          name: hookName.trim(),
          provider: hookProvider,
          url: hookUrl.trim(),
          ...(hookSecret.trim() ? { secret: hookSecret.trim() } : {}),
          events: hookEvents,
          enabled: hookEnabled,
        });
        pushToast("success", "Webhook 通知配置已更新");
      } else {
        await api.createWebhook({
          name: hookName.trim(),
          provider: hookProvider,
          url: hookUrl.trim(),
          secret: hookSecret.trim() || undefined,
          events: hookEvents,
          enabled: hookEnabled,
        });
        pushToast("success", "Webhook 通知已添加");
      }
      resetHookForm();
      setShowHookForm(false);
      await loadWebhooks();
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setSavingHook(false);
    }
  };

  const handleToggleWebhookEnabled = async (wh: WebhookConfig) => {
    try {
      await api.updateWebhook(wh.id, { enabled: !wh.enabled });
      await loadWebhooks();
      pushToast("success", !wh.enabled ? `已启用「${wh.name}」` : `已暂停「${wh.name}」`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const handleDeleteWebhook = async (wh: WebhookConfig) => {
    if (!window.confirm(`确定删除 Webhook「${wh.name}」吗？`)) return;
    try {
      await api.deleteWebhook(wh.id);
      await loadWebhooks();
      pushToast("success", `已删除「${wh.name}」`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const handleTestWebhook = async (wh: WebhookConfig) => {
    setTestingId(wh.id);
    try {
      const res = await api.testWebhook(wh.id);
      if (res.ok) {
        setTestResults((prev) => ({
          ...prev,
          [wh.id]: { ok: true, text: `✓ 测试消息已送达（HTTP ${res.statusCode ?? 200}）` },
        }));
        pushToast("success", `「${wh.name}」测试通知发送成功`);
      } else {
        setTestResults((prev) => ({
          ...prev,
          [wh.id]: { ok: false, text: res.error || `发送失败（HTTP ${res.statusCode ?? "无响应"}）` },
        }));
        pushToast("error", `测试通知失败：${res.error || "目标未返回 2xx"}`);
      }
      await loadWebhooks();
    } catch (err) {
      const msg = formatApiError(err).message;
      setTestResults((prev) => ({ ...prev, [wh.id]: { ok: false, text: msg } }));
      pushToast("error", msg);
    } finally {
      setTestingId(null);
    }
  };

  const activeTokens = tokens.filter((t) => !t.revokedAt);

  return (
    <main className="page-shell-narrow">
      <div className="board-wood-plaque" style={{ marginBottom: 20 }}>
        <span className="plaque-stud tl" aria-hidden="true" />
        <span className="plaque-stud tr" aria-hidden="true" />
        <span className="plaque-stud bl" aria-hidden="true" />
        <span className="plaque-stud br" aria-hidden="true" />
        <div className="plaque-title-group">
          <h1 className="plaque-title">随行 Agent 接入与通知</h1>
          <span className="plaque-sub">
            为你的 Claude Code / Cursor / Codex / Antigravity 签发个人通行令牌，接入 CLI、MCP 与飞书异步通知
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Card 1: Personal Access Tokens */}
        <section className="parchment-sheet" style={{ padding: "20px 22px", borderTop: "3.5px solid var(--brass)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <KeyRound size={17} color="var(--brass-dark)" />
            <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              随行 Agent 令牌（通行印信）
            </h2>
          </div>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-secondary)" }}>
            令牌仅用于 Agent 跑腿（起草、同步算力、自查、汇报进度、报错退回与交付草稿），服务端强制禁止令牌代点任何人类承诺按钮。
          </p>

          <form
            onSubmit={handleCreateToken}
            style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}
          >
            <input
              className="input"
              style={{ flex: "1 1 240px" }}
              placeholder="令牌备注，如：公司 A100 节点 / MacBook Claude Code"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              required
            />
            <button type="submit" className="btn btn-primary" disabled={creatingToken}>
              <Plus size={14} />
              <span>{creatingToken ? "生成中…" : "生成新令牌"}</span>
            </button>
          </form>

          {/* One-time Raw Token Highlight */}
          {freshRawToken && (
            <div
              style={{
                background: "var(--brass-soft)",
                border: "1.5px solid var(--brass)",
                borderRadius: "var(--radius-sm)",
                padding: "12px 14px",
                marginBottom: 14,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: "var(--brass-dark)",
                  marginBottom: 8,
                }}
              >
                <ShieldAlert size={14} />
                <span>令牌仅此次完整展示，关闭或刷新页面后将无法再次查看：</span>
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  background: "#FFFDF8",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                  padding: "8px 10px",
                }}
              >
                <code className="font-mono" style={{ fontSize: 13, wordBreak: "break-all" }}>
                  {freshRawToken}
                </code>
                <button
                  type="button"
                  className={`btn btn-sm ${copiedToken ? "btn-pine" : "btn-primary"}`}
                  onClick={async () => {
                    if (await copyToClipboard(freshRawToken)) {
                      setCopiedToken(true);
                      window.setTimeout(() => setCopiedToken(false), 2000);
                    }
                  }}
                >
                  {copiedToken ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedToken ? "已复制" : "复制令牌"}</span>
                </button>
              </div>
            </div>
          )}

          {activeTokens.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--ink-muted)", padding: "8px 0" }}>
              当前暂无活跃的个人令牌。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {activeTokens.map((tok) => (
                <div
                  key={tok.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 10,
                    padding: "10px 12px",
                    background: "var(--bg-parchment-tint)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong>{tok.name}</strong>
                      <code className="pill pill-muted font-mono">{tok.prefix}…</code>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                      创建于 {formatDateTime(tok.createdAt)} · 最近使用：
                      {tok.lastUsedAt ? formatRelativeTime(tok.lastUsedAt) : "尚未使用"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger-ghost btn-xs"
                    onClick={() => void handleRevokeToken(tok.id, tok.name)}
                  >
                    <Trash2 size={13} />
                    <span>吊销</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Card 2: CLI / MCP / Skill Snippets */}
        <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
          <h2 className="font-serif" style={{ margin: "0 0 12px", fontSize: 17, fontWeight: 700 }}>
            CLI / MCP / Skill 接入配置
          </h2>

          <div className="scroll-tabs" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`scroll-tab ${snippetTab === "mcp" ? "active" : ""}`}
              onClick={() => setSnippetTab("mcp")}
            >
              MCP 配置（Claude / Cursor / Antigravity）
            </button>
            <button
              type="button"
              className={`scroll-tab ${snippetTab === "cli" ? "active" : ""}`}
              onClick={() => setSnippetTab("cli")}
            >
              CLI 命令行
            </button>
            <button
              type="button"
              className={`scroll-tab ${snippetTab === "skill" ? "active" : ""}`}
              onClick={() => setSnippetTab("skill")}
            >
              Agent Skill 引导
            </button>
          </div>

          {snippetTab === "mcp" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                将下方 JSON 加入客户端 MCP 配置即可零依赖启用 13 个标准工具（也可将命令替换为{" "}
                <code className="font-mono">npx tsx agent/mcp.ts</code>）：
              </div>
              <CodeBlock title="mcp.json" code={mcpSnippet} />
            </div>
          )}

          {snippetTab === "cli" && (
            <CodeBlock title="lab-relay CLI 常用命令" code={cliSnippet} wrap />
          )}

          {snippetTab === "skill" && (
            <CodeBlock title="agent/SKILL.md 使用说明" code={skillSnippet} wrap />
          )}
        </section>

        {/* Card 3: Human vs Agent Quick Reference */}
        <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
          <h2 className="font-serif" style={{ margin: "0 0 12px", fontSize: 17, fontWeight: 700 }}>
            人机分工速查
          </h2>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
            }}
          >
            <div
              style={{
                padding: 14,
                background: "var(--bg-parchment-tint)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <div className="font-serif" style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                委托人（校内侧）
              </div>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.65 }}>
                <div>
                  <strong>Agent 跑腿：</strong>扫描仓库生成 <code className="font-mono">relay.yaml</code>、
                  本地冒烟预检、密钥/绝对路径拦截、拉取退回日志协助定位。
                </div>
                <div style={{ marginTop: 6 }}>
                  <strong>人类拍板：</strong>网页点「发布」「已修复」「确认验收 / 要求补充」「撤下」。
                </div>
              </div>
            </div>

            <div
              style={{
                padding: 14,
                background: "var(--bg-parchment-tint)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <div className="font-serif" style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                冒险者（公司集群侧）
              </div>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.65 }}>
                <div>
                  <strong>Agent 跑腿：</strong>同步空闲显卡与本地数据集路径映射、只读自查、按顺序执行冒烟→运行、遇错自动带日志退回、生成交付草稿。
                </div>
                <div style={{ marginTop: 6 }}>
                  <strong>人类拍板：</strong>网页点「确认接取」「正式提交结果」「释放回板」。
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Card 4: Webhook Manager */}
        <section id="webhooks" className="parchment-sheet" style={{ padding: "20px 22px", borderTop: "3.5px solid var(--crimson)" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              marginBottom: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Bell size={17} color="var(--crimson)" />
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                飞书信鸽与 Webhook 异步通知
              </h2>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                if (showHookForm && !editingHookId) {
                  setShowHookForm(false);
                } else {
                  resetHookForm();
                  setShowHookForm(true);
                }
              }}
            >
              <Plus size={14} />
              <span>{showHookForm && !editingHookId ? "收起表单" : "新增 Webhook"}</span>
            </button>
          </div>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-secondary)" }}>
            支持飞书自定义机器人（含可选签名密钥）及通用 JSON Webhook，覆盖发布、报错退回、结果提交与显卡空闲 4 类节点。
          </p>

          {/* Add / Edit Webhook Form */}
          {showHookForm && (
            <form
              onSubmit={handleSaveHook}
              style={{
                background: "var(--bg-parchment-tint)",
                border: "1px solid var(--brass-border)",
                borderRadius: "var(--radius-sm)",
                padding: 16,
                marginBottom: 16,
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {editingHookId ? "编辑 Webhook 配置" : "新建 Webhook 通知通道"}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label className="field-label" htmlFor="wh-name">
                    通道名称
                  </label>
                  <input
                    id="wh-name"
                    className="input input-sm"
                    required
                    placeholder="如：实验室飞书小群"
                    value={hookName}
                    onChange={(e) => setHookName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="wh-provider">
                    通道类型
                  </label>
                  <select
                    id="wh-provider"
                    className="select input-sm"
                    value={hookProvider}
                    onChange={(e) => setHookProvider(e.target.value as WebhookProvider)}
                  >
                    <option value="feishu">飞书自定义机器人 Webhook</option>
                    <option value="generic">通用 JSON Webhook</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="field-label" htmlFor="wh-url">
                  Webhook URL
                </label>
                <input
                  id="wh-url"
                  className="input input-sm font-mono"
                  required
                  placeholder={
                    hookProvider === "feishu"
                      ? "https://open.feishu.cn/open-apis/bot/v2/hook/..."
                      : "https://example.com/webhook"
                  }
                  value={hookUrl}
                  onChange={(e) => setHookUrl(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="wh-secret">
                  {hookProvider === "feishu" ? "飞书签名密钥（可选）" : "HMAC 签名密钥（可选）"}
                </label>
                <input
                  id="wh-secret"
                  type="password"
                  className="input input-sm font-mono"
                  placeholder={editingHookId ? "留空则保持原有密钥不变" : "如机器人开启签名校验则填入"}
                  value={hookSecret}
                  onChange={(e) => setHookSecret(e.target.value)}
                />
              </div>

              <div>
                <div className="field-label">订阅事件（至少选 1 项）</div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 8,
                  }}
                >
                  {ALL_WEBHOOK_EVENTS.map((ev) => (
                    <label
                      key={ev}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "8px 10px",
                        background: "#FFFDF8",
                        border: "1px solid var(--border-default)",
                        borderRadius: 3,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={hookEvents.includes(ev)}
                        onChange={() => toggleHookEvent(ev)}
                        style={{ marginTop: 3 }}
                      />
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>
                          {WEBHOOK_EVENT_META[ev].label}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          {WEBHOOK_EVENT_META[ev].desc}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={hookEnabled}
                    onChange={(e) => setHookEnabled(e.target.checked)}
                  />
                  <span>保存后立即启用</span>
                </label>

                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      resetHookForm();
                      setShowHookForm(false);
                    }}
                  >
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={savingHook}>
                    {savingHook ? "保存中…" : "保存通知配置"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Existing Webhooks List */}
          {loadingHooks ? (
            <div style={{ padding: "14px 0", color: "var(--ink-muted)", fontSize: 13 }}>
              正在读取通知配置…
            </div>
          ) : webhooks.length === 0 ? (
            <div
              style={{
                padding: "22px 16px",
                textAlign: "center",
                border: "1px dashed var(--border-default)",
                borderRadius: 3,
                color: "var(--ink-muted)",
                fontSize: 13,
              }}
            >
              尚未配置 Webhook，点击右上角「新增 Webhook」接入飞书机器人或自定义通知。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {webhooks.map((wh) => {
                const testRes = testResults[wh.id];
                return (
                  <div
                    key={wh.id}
                    style={{
                      padding: "13px 14px",
                      background: "var(--bg-parchment-tint)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 3,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
                          <strong>{wh.name}</strong>
                          <span className="pill pill-slate">
                            {wh.provider === "feishu" ? "飞书机器人" : "通用 Webhook"}
                          </span>
                          <span className={`pill ${wh.enabled ? "pill-pine" : "pill-muted"}`}>
                            {wh.enabled ? "已启用" : "已暂停"}
                          </span>
                          {wh.hasSecret && <span className="pill pill-brass">已配签名</span>}
                        </div>
                        <div
                          className="font-mono"
                          style={{
                            fontSize: 12,
                            color: "var(--ink-muted)",
                            marginTop: 4,
                            wordBreak: "break-all",
                          }}
                        >
                          {wh.url}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 7 }}>
                          {wh.events.map((ev) => (
                            <span key={ev} className="pill pill-muted">
                              {WEBHOOK_EVENT_META[ev].label}
                            </span>
                          ))}
                        </div>
                        {wh.lastTriggeredAt && (
                          <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 6 }}>
                            最近触发：{formatRelativeTime(wh.lastTriggeredAt)}
                            {wh.lastStatusCode !== null ? ` · HTTP ${wh.lastStatusCode}` : ""}
                            {wh.lastError ? ` · 错误：${wh.lastError}` : ""}
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-brass-outline btn-xs"
                          disabled={testingId === wh.id}
                          onClick={() => void handleTestWebhook(wh)}
                        >
                          <Send size={12} />
                          <span>{testingId === wh.id ? "测试中…" : "发送测试"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => void handleToggleWebhookEnabled(wh)}
                        >
                          {wh.enabled ? "暂停" : "启用"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => openEditHook(wh)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-ghost btn-xs"
                          title="删除通知通道"
                          aria-label={`删除通知通道 ${wh.name}`}
                          onClick={() => void handleDeleteWebhook(wh)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {testRes && (
                      <div
                        style={{
                          marginTop: 8,
                          fontSize: 12.5,
                          color: testRes.ok ? "var(--pine)" : "var(--crimson)",
                          fontWeight: 500,
                        }}
                      >
                        {testRes.text}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
