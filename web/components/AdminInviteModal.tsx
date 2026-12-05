import { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import type { Invite, UserRole } from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { copyToClipboard, formatDateTime } from "../lib/format";
import { Modal } from "./Modal";

export function AdminInviteModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { pushToast } = useApp();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  const [note, setNote] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [expiresInHours, setExpiresInHours] = useState<number>(168);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listInvites();
      setInvites(res.invites);
    } catch (err) {
      setError(formatApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadInvites();
    }
  }, [open, loadInvites]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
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
      const { message } = formatApiError(err);
      setError(message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (code: string) => {
    try {
      await api.revokeInvite(code);
      setInvites((prev) => prev.filter((inv) => inv.code !== code));
      pushToast("success", `已吊销邀请码 ${code}`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const handleCopy = async (code: string) => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 1800);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="邀请码管理"
      subtitle="仅限协会管理员生成与吊销；每位新同门凭有效邀请码注册入厅。"
    >
      <form
        onSubmit={handleCreate}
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
          <button type="submit" className="btn btn-primary btn-sm" disabled={creating}>
            <Plus size={14} />
            <span>{creating ? "生成中…" : "生成邀请码"}</span>
          </button>
        </div>
      </form>

      {error && (
        <div className="alert-bar alert-crimson" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ padding: "24px 0", textAlign: "center", color: "var(--ink-muted)" }}>
          正在读取邀请码记录…
        </div>
      ) : invites.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            textAlign: "center",
            color: "var(--ink-muted)",
            border: "1px dashed var(--border-default)",
            borderRadius: "var(--radius-sm)",
          }}
        >
          <KeyRound size={20} style={{ marginBottom: 6, opacity: 0.65 }} />
          <div>暂无邀请码记录，点击上方按钮生成一个新凭证。</div>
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
                      onClick={() => handleCopy(inv.code)}
                    >
                      {copiedCode === inv.code ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedCode === inv.code ? "已复制" : "复制"}</span>
                    </button>
                  )}
                  {!isUsed && (
                    <button
                      type="button"
                      className="btn btn-xs btn-danger-ghost"
                      onClick={() => handleRevoke(inv.code)}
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
    </Modal>
  );
}
