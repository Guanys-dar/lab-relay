import { useCallback, useEffect, useState } from "react";
import { Bell, Check, Copy, KeyRound, Plus, Send, Trash2 } from "lucide-react";
import type {
  Invite,
  UserRole,
  WebhookConfig,
  WebhookEventType,
  WebhookProvider,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import {
  copyToClipboard,
  formatDateTime,
  formatRelativeTime,
  WEBHOOK_EVENT_META,
} from "../lib/format";
import { Modal } from "./Modal";

const ALL_WEBHOOK_EVENTS: WebhookEventType[] = [
  "quest_published",
  "quest_returned",
  "quest_submitted",
  "gpu_idle",
];

export function AdminInviteModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { pushToast } = useApp();
  const [tab, setTab] = useState<"invites" | "webhooks">("invites");

  // --- Invites state ---
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loadingInvites, setLoadingInvites] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [note, setNote] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [expiresInHours, setExpiresInHours] = useState<number>(168);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  // --- Webhooks state ---
  const [webhooks, setWebhooks] = useState<WebhookConfig[]>([]);
  const [loadingHooks, setLoadingHooks] = useState(false);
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
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});

  const loadInvites = useCallback(async () => {
    setLoadingInvites(true);
    setInviteError(null);
    try {
      const res = await api.listInvites();
      setInvites(res.invites);
    } catch (err) {
      setInviteError(formatApiError(err).message);
    } finally {
      setLoadingInvites(false);
    }
  }, []);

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
    if (open) {
      void loadInvites();
      void loadWebhooks();
    }
  }, [open, loadInvites, loadWebhooks]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingInvite(true);
    setInviteError(null);
    try {
      const res = await api.createInvite({
        role,
        note: note.trim() || undefined,
        expiresInHours,
      });
      setInvites((prev) => [res.invite, ...prev]);
      setNote("");
      await copyToClipboard(res.invite.code);
      setCopiedCode(res.invite.code);
      window.setTimeout(() => setCopiedCode(null), 2200);
      pushToast("success", `已生成邀请码 ${res.invite.code}`, "已自动复制到剪贴板");
    } catch (err) {
      setInviteError(formatApiError(err).message);
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (code: string) => {
    try {
      await api.revokeInvite(code);
      setInvites((prev) => prev.filter((inv) => inv.code !== code));
      pushToast("success", `已吊销邀请码 ${code}`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const handleCopyInvite = async (code: string) => {
    if (await copyToClipboard(code)) {
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 1800);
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
    setHookEvents((prev) => (prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]));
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

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="协会管理（邀请码 · 飞书通知）"
      subtitle="管理新成员入厅邀请码，并统一配置实验室飞书群机器人与 Webhook 异步通知。"
    >
      {/* Modal Section Switcher */}
      <div
        className="filter-tabs"
        role="tablist"
        aria-label="协会管理标签"
        style={{ marginBottom: 16 }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "invites"}
          className={`filter-tab ${tab === "invites" ? "active" : ""}`}
          onClick={() => setTab("invites")}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <KeyRound size={13} />
            <span>邀请码管理</span>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "webhooks"}
          className={`filter-tab ${tab === "webhooks" ? "active" : ""}`}
          onClick={() => setTab("webhooks")}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Bell size={13} />
            <span>飞书 / Webhook 通知</span>
            {webhooks.length > 0 && (
              <span className="pill pill-muted font-mono" style={{ height: 18, fontSize: 11, padding: "0 5px" }}>
                {webhooks.length}
              </span>
            )}
          </span>
        </button>
      </div>

      {/* Tab 1: Invites */}
      {tab === "invites" && (
        <>
          <form
            onSubmit={handleCreateInvite}
            style={{
              background: "var(--bg-parchment-tint)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
              padding: 14,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1.4fr) 110px 110px",
                gap: 10,
                marginBottom: 10,
              }}
            >
              <div>
                <label className="field-label" htmlFor="invite-note">
                  备注（可选）
                </label>
                <input
                  id="invite-note"
                  className="input input-sm"
                  placeholder="如：25级硕士新生 / A100 节点成员"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="invite-role">
                  角色
                </label>
                <select
                  id="invite-role"
                  className="select input-sm"
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                >
                  <option value="member">成员</option>
                  <option value="admin">管理员</option>
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="invite-exp">
                  有效期
                </label>
                <select
                  id="invite-exp"
                  className="select input-sm"
                  value={expiresInHours}
                  onChange={(e) => setExpiresInHours(Number(e.target.value))}
                >
                  <option value={24}>24 小时</option>
                  <option value={72}>3 天</option>
                  <option value={168}>7 天</option>
                  <option value={720}>30 天</option>
                </select>
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="submit" className="btn btn-primary btn-sm" disabled={creatingInvite}>
                <Plus size={14} />
                <span>{creatingInvite ? "生成中…" : "生成邀请码"}</span>
              </button>
            </div>
          </form>

          {inviteError && (
            <div className="alert-bar alert-crimson" style={{ marginBottom: 12 }}>
              {inviteError}
            </div>
          )}

          {loadingInvites ? (
            <div style={{ padding: "24px 0", textAlign: "center", color: "var(--ink-muted)" }}>
              正在读取邀请码记录…
            </div>
          ) : invites.length === 0 ? (
            <div
              style={{
                padding: "24px 16px",
                textAlign: "center",
                color: "var(--ink-muted)",
                border: "1px dashed var(--border-default)",
                borderRadius: "var(--radius-sm)",
                fontSize: 13,
              }}
            >
              暂无邀请码记录，点击上方按钮生成一个新凭证。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {invites.map((inv) => {
                const isUsed = Boolean(inv.usedBy);
                const isExpired = !isUsed && Date.parse(inv.expiresAt) < Date.now();
                return (
                  <div
                    key={inv.code}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 12px",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: "var(--radius-sm)",
                      background: isUsed || isExpired ? "#F7F4EE" : "var(--bg-parchment)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <code
                          className="font-mono"
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            letterSpacing: "0.04em",
                            color: isUsed || isExpired ? "var(--ink-muted)" : "var(--ink-primary)",
                          }}
                        >
                          {inv.code}
                        </code>
                        {isUsed ? (
                          <span className="pill pill-muted">
                            已使用{inv.usedByName ? ` · ${inv.usedByName}` : ""}
                          </span>
                        ) : isExpired ? (
                          <span className="pill pill-crimson">已过期</span>
                        ) : (
                          <span className="pill pill-pine">可用</span>
                        )}
                        {inv.role === "admin" && <span className="pill pill-brass">管理员</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                        {inv.note ? `${inv.note} · ` : ""}
                        到期：{formatDateTime(inv.expiresAt)}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {!isUsed && !isExpired && (
                        <button
                          type="button"
                          className={`btn btn-xs ${copiedCode === inv.code ? "btn-pine" : "btn-secondary"}`}
                          onClick={() => void handleCopyInvite(inv.code)}
                        >
                          {copiedCode === inv.code ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedCode === inv.code ? "已复制" : "复制"}</span>
                        </button>
                      )}
                      {!isUsed && (
                        <button
                          type="button"
                          className="btn btn-xs btn-danger-ghost"
                          onClick={() => void handleRevokeInvite(inv.code)}
                          title="吊销邀请码"
                        >
                          <Trash2 size={13} />
                          <span>吊销</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Tab 2: Feishu & Generic Webhooks */}
      {tab === "webhooks" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--ink-secondary)", flex: 1 }}>
              支持飞书群自定义机器人（含可选签名密钥）与通用 JSON Webhook，自动拦截内网地址。
            </p>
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

          {showHookForm && (
            <form
              onSubmit={handleSaveHook}
              style={{
                background: "var(--bg-parchment-tint)",
                border: "1px solid var(--brass-border)",
                borderRadius: "var(--radius-sm)",
                padding: 14,
                marginBottom: 14,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label className="field-label" htmlFor="wh-name">
                    通道名称
                  </label>
                  <input
                    id="wh-name"
                    className="input input-sm"
                    required
                    placeholder="如：实验室飞书大群"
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
                    <option value="feishu">飞书自定义机器人</option>
                    <option value="generic">通用 JSON Webhook</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="field-label" htmlFor="wh-url">
                  Webhook URL（公网 HTTP/HTTPS）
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
                  {hookProvider === "feishu" ? "飞书签名密钥（可选）" : "HMAC 密钥（可选）"}
                </label>
                <input
                  id="wh-secret"
                  type="password"
                  className="input input-sm font-mono"
                  placeholder={editingHookId ? "留空则保持原有密钥" : "如机器人开启签名校验则填入"}
                  value={hookSecret}
                  onChange={(e) => setHookSecret(e.target.value)}
                />
              </div>

              <div>
                <div className="field-label">订阅事件（至少选 1 项）</div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                    gap: 6,
                  }}
                >
                  {ALL_WEBHOOK_EVENTS.map((ev) => (
                    <label
                      key={ev}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        padding: "6px 9px",
                        background: "#FFFDF8",
                        border: "1px solid var(--border-default)",
                        borderRadius: 3,
                        fontSize: 12.5,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={hookEvents.includes(ev)}
                        onChange={() => toggleHookEvent(ev)}
                      />
                      <span>{WEBHOOK_EVENT_META[ev].label}</span>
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
                  gap: 8,
                }}
              >
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={hookEnabled}
                    onChange={(e) => setHookEnabled(e.target.checked)}
                  />
                  <span>保存后立即启用</span>
                </label>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      resetHookForm();
                      setShowHookForm(false);
                    }}
                  >
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary btn-xs" disabled={savingHook}>
                    {savingHook ? "保存中…" : "保存通知"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {loadingHooks ? (
            <div style={{ padding: "20px 0", textAlign: "center", color: "var(--ink-muted)", fontSize: 13 }}>
              正在读取通知配置…
            </div>
          ) : webhooks.length === 0 ? (
            <div
              style={{
                padding: "22px 16px",
                textAlign: "center",
                border: "1px dashed var(--border-default)",
                borderRadius: "var(--radius-sm)",
                color: "var(--ink-muted)",
                fontSize: 13,
              }}
            >
              尚未配置群通知，点击右上角「新增 Webhook」接入飞书机器人。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {webhooks.map((wh) => {
                const testRes = testResults[wh.id];
                return (
                  <div
                    key={wh.id}
                    style={{
                      padding: "11px 12px",
                      background: "var(--bg-parchment)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                          <strong>{wh.name}</strong>
                          <span className="pill pill-slate">
                            {wh.provider === "feishu" ? "飞书" : "Webhook"}
                          </span>
                          <span className={`pill ${wh.enabled ? "pill-pine" : "pill-muted"}`}>
                            {wh.enabled ? "已启用" : "已暂停"}
                          </span>
                          {wh.hasSecret && <span className="pill pill-brass">已签名</span>}
                        </div>
                        <div
                          className="font-mono"
                          style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 4, wordBreak: "break-all" }}
                        >
                          {wh.url}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                          {wh.events.map((ev) => (
                            <span key={ev} className="pill pill-muted">
                              {WEBHOOK_EVENT_META[ev].label}
                            </span>
                          ))}
                        </div>
                        {wh.lastTriggeredAt && (
                          <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 5 }}>
                            最近触发：{formatRelativeTime(wh.lastTriggeredAt)}
                            {wh.lastStatusCode !== null ? ` · HTTP ${wh.lastStatusCode}` : ""}
                            {wh.lastError ? ` · ${wh.lastError}` : ""}
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                        <button
                          type="button"
                          className="btn btn-brass-outline btn-xs"
                          disabled={testingId === wh.id}
                          onClick={() => void handleTestWebhook(wh)}
                        >
                          <Send size={11} />
                          <span>{testingId === wh.id ? "测试中" : "测试"}</span>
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
                          aria-label={`删除 ${wh.name}`}
                          onClick={() => void handleDeleteWebhook(wh)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {testRes && (
                      <div
                        style={{
                          marginTop: 7,
                          fontSize: 12,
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
        </>
      )}
    </Modal>
  );
}
