import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { API_PATHS } from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { CodeBlock } from "../components/CodeBlock";
import { copyToClipboard, formatDateTime, formatRelativeTime } from "../lib/format";

export function AgentPage() {
  const { user, tokens, refreshTokens, pushToast } = useApp();

  const [tokenName, setTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [freshRawToken, setFreshRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [setupTab, setSetupTab] = useState<"claude" | "json">("claude");

  useEffect(() => {
    void refreshTokens();
  }, [refreshTokens]);

  if (!user) return null;

  const originUrl =
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787";
  const mcpUrl = `${originUrl}${API_PATHS.mcp}`;
  const skillUrl = `${originUrl}${API_PATHS.skill}`;
  const tokenPlaceholder = freshRawToken || "<YOUR_RELAY_TOKEN>";

  const claudeSnippet = `claude mcp add --transport http lab-relay ${mcpUrl} --header "Authorization: Bearer ${tokenPlaceholder}"
mkdir -p ~/.claude/skills/lab-relay && curl -fsSL ${skillUrl} -o ~/.claude/skills/lab-relay/SKILL.md`;

  const remoteMcpJson = JSON.stringify(
    {
      mcpServers: {
        "lab-relay": {
          type: "http",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${tokenPlaceholder}` },
        },
      },
    },
    null,
    2,
  );

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    setCreatingToken(true);
    try {
      const res = await api.createToken({ name: tokenName.trim() });
      setFreshRawToken(res.rawToken);
      setTokenName("");
      await refreshTokens();
      pushToast("success", "个人令牌已生成", "已自动填入下方接入命令，请立即复制保存");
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

  const activeTokens = tokens.filter((t) => !t.revokedAt);

  return (
    <main className="page-shell-narrow">
      <div className="board-wood-plaque" style={{ marginBottom: 20 }}>
        <span className="plaque-stud tl" aria-hidden="true" />
        <span className="plaque-stud tr" aria-hidden="true" />
        <span className="plaque-stud bl" aria-hidden="true" />
        <span className="plaque-stud br" aria-hidden="true" />
        <div className="plaque-title-group">
          <h1 className="plaque-title">接入随行 Agent</h1>
          <span className="plaque-sub">
            领个人令牌，复制命令 15 秒直连远程 MCP（零 clone、零本地安装）
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {/* 1. Personal Access Tokens */}
        <section
          className="parchment-sheet"
          style={{ padding: "20px 22px", borderTop: "3.5px solid var(--brass)" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <KeyRound size={17} color="var(--brass-dark)" />
            <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              1. 通行令牌（Personal Access Tokens）
            </h2>
          </div>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-secondary)" }}>
            令牌仅用于 Agent 跑腿（同步显卡、推草稿、预检、报进度与交付草稿），服务端拦截令牌代点人类拍板按钮。
          </p>

          <form
            onSubmit={handleCreateToken}
            style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}
          >
            <input
              className="input"
              style={{ flex: "1 1 240px" }}
              placeholder="令牌备注，如：A100 节点 / MacBook Claude Code"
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
                <span>令牌仅此次完整展示（已自动填入下方命令），关闭页面后无法再次查看：</span>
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
            <div style={{ fontSize: 13, color: "var(--ink-muted)", padding: "4px 0" }}>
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
                      创建于 {formatDateTime(tok.createdAt)} ·{" "}
                      {tok.lastUsedAt
                        ? `最近调用 ${formatRelativeTime(tok.lastUsedAt)}`
                        : "尚未调用"}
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

        {/* 2. 15-Second Remote HTTP MCP Setup */}
        <section
          className="parchment-sheet"
          style={{ padding: "20px 22px", borderTop: "3.5px solid var(--pine)" }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              marginBottom: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Sparkles size={17} color="var(--pine)" />
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                2. 15 秒接入命令（自动填入当前域名与令牌）
              </h2>
            </div>

            <div className="filter-tabs" role="tablist" aria-label="接入方式">
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === "claude"}
                className={`filter-tab ${setupTab === "claude" ? "active" : ""}`}
                onClick={() => setSetupTab("claude")}
              >
                Claude Code 一键命令
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === "json"}
                className={`filter-tab ${setupTab === "json" ? "active" : ""}`}
                onClick={() => setSetupTab("json")}
              >
                远程 MCP JSON
              </button>
            </div>
          </div>

          {setupTab === "claude" ? (
            <CodeBlock title="在终端执行以下 2 行即可完成接入" code={claudeSnippet} wrap />
          ) : (
            <CodeBlock title="Cursor / Codex / 通用 MCP 客户端配置" code={remoteMcpJson} wrap />
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              marginTop: 12,
              fontSize: 12.5,
              color: "var(--ink-muted)",
            }}
          >
            <span>
              接入后在实验仓库直接对 Agent 说「跑完冒烟推草稿」或「帮我上报当前显卡状态」即可。
            </span>
            <a
              href={skillUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                color: "var(--brass-dark)",
                fontWeight: 500,
                textDecoration: "none",
              }}
            >
              <span>查看 36 行协作规则 /SKILL.md</span>
              <ExternalLink size={12} />
            </a>
          </div>
        </section>
      </div>
    </main>
  );
}
