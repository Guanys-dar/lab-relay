import { AlertTriangle, CheckCircle2, X, XCircle } from "lucide-react";
import { useApp } from "../context/AppContext";

export function ToastStack() {
  const { toasts, dismissToast } = useApp();
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast-item ${t.kind === "error" ? "error" : t.kind === "warn" ? "warn" : ""}`}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            {t.kind === "error" ? (
              <XCircle size={16} color="var(--crimson)" style={{ flexShrink: 0, marginTop: 2 }} />
            ) : t.kind === "warn" ? (
              <AlertTriangle size={16} color="var(--ochre)" style={{ flexShrink: 0, marginTop: 2 }} />
            ) : (
              <CheckCircle2 size={16} color="var(--pine)" style={{ flexShrink: 0, marginTop: 2 }} />
            )}
            <div>
              <div style={{ fontWeight: 500, lineHeight: 1.4 }}>{t.message}</div>
              {t.detail && (
                <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                  {t.detail}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ padding: 2, height: 20 }}
            onClick={() => dismissToast(t.id)}
            aria-label="关闭提示"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
