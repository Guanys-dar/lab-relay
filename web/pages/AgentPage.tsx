import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  API_PATHS,
  type McpToolName,
  type WebhookConfig,
  type WebhookEventType,
  type WebhookProvider,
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

const MCP_TOOLS_REFERENCE: Array<{
  name: McpToolName;
  args: string;
  desc: string;
  role: string;
}> = [
  {
    name: "relay_status",
    args: "(quest_id?, state?, match?, q?)",
    desc: "查看身份、待办轮次、单条委托详情（自动脱敏）或按你机器配置匹配待接委托。",
    role: "双方通用",
  },
  {
    name: "relay_gpu",
    args: "(status?, gpu_model?, gpu_count?, vram_gb?, free_disk_gb?, cached_datasets?)",
    desc: "同步本机实时忙闲状态、空余磁盘与本地公共数据集缓存清单（不含主机名/IP）。",
    role: "冒险者",
  },
  {
    name: "relay_draft",
    args: "(yaml?, quest_id?, from_quest?, title?, commit?, reuses_env?)",
    desc: "从 relay.yaml 创建/更新草稿（自动扫描密钥与本机路径），或基于旧单派生追加实验。",
    role: "委托人",
  },
  {
    name: "relay_report",
    args: "(quest_id, kind: 'precheck'|'progress'|'return'|'submit', ...)",
    desc: "上报只读预检、阶段进度、遇错零调试止损退回，或上传交付草稿（待人类点提交）。",
    role: "冒险者",
  },
  {
    name: "relay_comment",
    args: "(quest_id, body)",
    desc: "在委托流转时间线上留下一条简明协同说明。",
    role: "双方通用",
  },
];

export function AgentPage() {
  const { user, tokens, refreshTokens, pushToast } = useApp();

  // Token creator
  const [tokenName, setTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [freshRawToken, setFreshRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Onboarding tab
  const [setupTab, setSetupTab] = useState<"claude" | "generic" | "skill">("claude");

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

  const originUrl =
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787";
  const mcpUrl = `${originUrl}${API_PATHS.mcp}`;
  const skillUrl = `${originUrl}${API_PATHS.skill}`;
  const datasetsUrl = `${originUrl}${API_PATHS.datasetsExample}`;
  const tokenPlaceholder = freshRawToken || "<YOUR_RELAY_TOKEN>";

  const claudeSnippet = `# 1. 15 秒接入远程 Streamable HTTP MCP（零 clone、零 npm install）
claude mcp add --transport http lab-relay ${mcpUrl} --header "Authorization: Bearer ${tokenPlaceholder}"

# 2. 一行安装 36 行协作规则 Skill
mkdir -p ~/.claude/skills/lab-relay && curl -fsSL ${skillUrl} -o ~/.claude/skills/lab-relay/SKILL.md`;

  const genericMcpJson = JSON.stringify(
    {
      mcpServers: {
        "lab-relay": {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${tokenPlaceholder}`,
          },
        },
      },
    },
    null,
    2,
  );

  const datasetsYamlSnippet = `# 冒险者可选配置：保存至 ~/.config/lab-relay/datasets.yaml
# Agent 同步空闲算力与跑实验时自动映射到已有共享目录，避免重复下载 TB 级数据
datasets:
  imagenet-1k: /mnt/shared-data/vision/imagenet-1k
  nuscenes-v1.0: /mnt/shared-data/autonomous-driving/nuscenes-v1.0
  meta-llama/Llama-3-8B: /mnt/shared-models/hf/Llama-3-8B
  whisper-large-v3: /mnt/shared-models/audio/whisper-large-v3`;

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    setCreatingToken(true);
    try {
      const res = await api.createToken({ name: tokenName.trim() });
      setFreshRawToken(res.rawToken);
      setTokenName("");
      await refreshTokens();
      pushToast("success", "个人访问令牌已生成", "已自动注入下方 15 秒接入命令，请立即复制保存");
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string, name: string) => {
    if (!window.confirm(`确定吊销令牌「${name}」吗？使用该令牌的远程 MCP 连接将立即失效。`)) {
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
          [wh.id]: {
            ok: false,
            text: res.error || `发送失败（HTTP ${res.statusCode ?? "无响应"}）`,
          },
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
            15 秒直连远程 HTTP MCP（零 clone、零本地安装）· 5 工具极简协同 · 飞书异步通知
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Card 1: Personal Access Tokens */}
        <section
          className="parchment-sheet"
          style={{ padding: "20px 22px", borderTop: "3.5px solid var(--brass)" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <KeyRound size={17} color="var(--brass-dark)" />
            <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              随行 Agent 令牌（通行印信）
            </h2>
          </div>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-secondary)" }}>
            签发个人令牌后会自动填入下方接入命令。令牌仅用于 Agent 跑腿（状态查询、同步显卡、推草稿、预检/进度/报错退回与交付草稿），服务端强制拦截令牌代点人类承诺按钮。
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
                <span>令牌仅此次完整展示（已自动注入下方接入片段），关闭页面后无法再次查看：</span>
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
            <div style={{ fontSize: 13, color: "var(--ink-muted)", padding: "6px 0" }}>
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
                    background: "rgba(245, 236, 216, 0.72)",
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

        {/* Card 2: 15-Second Zero-Clone Remote HTTP MCP Onboarding */}
        <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <Sparkles size={16} color="var(--brass-dark)" />
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                15 秒远程 MCP 接入（零 clone · 零安装）
              </h2>
            </div>
            <span className="pill pill-pine font-mono">{mcpUrl}</span>
          </div>

          <div className="scroll-tabs" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`scroll-tab ${setupTab === "claude" ? "active" : ""}`}
              onClick={() => setSetupTab("claude")}
            >
              Claude Code 一键接入
            </button>
            <button
              type="button"
              className={`scroll-tab ${setupTab === "generic" ? "active" : ""}`}
              onClick={() => setSetupTab("generic")}
            >
              通用远程 MCP JSON（Cursor / Antigravity / Codex）
            </button>
            <button
              type="button"
              className={`scroll-tab ${setupTab === "skill" ? "active" : ""}`}
              onClick={() => setSetupTab("skill")}
            >
              协作规则与数据集映射
            </button>
          </div>

          {setupTab === "claude" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                无需拉取仓库或安装任何本地包，复制以下两条命令即可完成远程 HTTP MCP 绑定与协作 Skill 安装：
              </div>
              <CodeBlock title="Claude Code 一键配置" code={claudeSnippet} wrap />
            </div>
          )}

          {setupTab === "generic" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                <strong>零 clone、零安装</strong>——直接将以下远程 HTTP MCP 片段粘贴进 Cursor、Antigravity 或 Codex 的 MCP 配置文件即可生效：
              </div>
              <CodeBlock title="mcp.json（Remote Streamable HTTP）" code={genericMcpJson} />
            </div>
          )}

          {setupTab === "skill" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                  padding: "11px 13px",
                  background: "rgba(245, 236, 216, 0.72)",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                }}
              >
                <div style={{ fontSize: 13 }}>
                  <strong>36 行精简协作规则（SKILL.md）</strong>
                  <div className="font-mono" style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                    {skillUrl}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <a
                    href={API_PATHS.skill}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary btn-xs"
                    style={{ textDecoration: "none" }}
                  >
                    <span>打开 SKILL.md</span>
                    <ExternalLink size={12} />
                  </a>
                  <a
                    href={API_PATHS.datasetsExample}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary btn-xs"
                    style={{ textDecoration: "none" }}
                  >
                    <span>示例 datasets.yaml</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
              </div>

              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                下载模板命令：<code className="font-mono">curl -fsSL {datasetsUrl} -o ~/.config/lab-relay/datasets.yaml</code>
              </div>
              <CodeBlock title="~/.config/lab-relay/datasets.yaml（冒险者可选）" code={datasetsYamlSnippet} wrap />
            </div>
          )}
        </section>

        {/* Card 3: 5-Tool Minimal MCP Quick Reference (ServerPilot clarity) */}
        <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
          <h2 className="font-serif" style={{ margin: "0 0 6px", fontSize: 17, fontWeight: 700 }}>
            5 个极简 MCP 工具速查
          </h2>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-secondary)" }}>
            Shell、Git 与本地文件操作由 Coding Agent 原生执行；跨人协作与控制面全部收敛在这 5 个工具内，人类承诺动作（发布/接取/修复/提交/验收/释放）始终保留在网页点击。
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {MCP_TOOLS_REFERENCE.map((tool, idx) => (
              <div
                key={tool.name}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "10px 12px",
                  background: "rgba(245, 236, 216, 0.68)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                }}
              >
                <span className="acceptance-num">
                  <span>{idx + 1}</span>
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <code className="font-mono" style={{ fontSize: 13, fontWeight: 700, color: "var(--crimson)" }}>
                      {tool.name}
                    </code>
                    <code className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)", overflowWrap: "anywhere" }}>
                      {tool.args}
                    </code>
                    <span className="pill pill-brass">{tool.role}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginTop: 4, lineHeight: 1.5 }}>
                    {tool.desc}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Card 4: Webhook Manager */}
        <section
          id="webhooks"
          className="parchment-sheet"
          style={{ padding: "20px 22px", borderTop: "3.5px solid var(--crimson)" }}
        >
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
            支持飞书自定义机器人（含可选签名密钥）及通用 JSON Webhook，失败自动指数退避重试；出于 SSRF 安全防护，默认拦截 <code className="font-mono">localhost</code> 与内网私网地址。
          </p>

          {showHookForm && (
            <form
              onSubmit={handleSaveHook}
              style={{
                background: "rgba(245, 236, 216, 0.72)",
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
                  Webhook URL（须为公网 HTTP/HTTPS 地址）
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

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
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
                      background: "rgba(245, 236, 216, 0.72)",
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
