import { CheckCircle2, Heart } from "lucide-react";
import { getQuestGpuHours, type Quest } from "../../../shared";
import { formatDateTime } from "../../lib/format";

export function DoneDesk({
  quest,
  acceptNote,
}: {
  quest: Quest;
  acceptNote?: string | null;
}) {
  if (quest.state === "cancelled") {
    return (
      <div className="parchment-sheet desk-card">
        <h2 className="desk-title">委托已撤下</h2>
        <p className="desk-sub" style={{ marginBottom: 0 }}>
          该委托已归档关闭，不再占用同门算力。需要重跑时让 Agent 调用{" "}
          <code className="font-mono">relay_draft</code> 推送新草稿即可。
        </p>
      </div>
    );
  }

  const thanksText = acceptNote?.trim() || quest.spec.thanks?.trim() || "";

  return (
    <div className="parchment-sheet desk-card">
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <CheckCircle2 size={18} color="var(--pine)" />
        <h2 className="desk-title">委托已结案</h2>
      </div>
      <p className="desk-sub">本次实验已归档，产物链接与流转记录永久可查。</p>

      <div
        style={{
          background: "rgba(245, 236, 216, 0.72)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 3,
          padding: "10px 12px",
          fontSize: 12.5,
          display: "flex",
          flexDirection: "column",
          gap: 5,
          marginBottom: 12,
        }}
      >
        <div>结案时间：{formatDateTime(quest.completedAt)}</div>
        {quest.submission?.actualGpuHours !== undefined && (
          <div>
            实际卡时：
            <strong className="font-mono nowrap">{quest.submission.actualGpuHours} 卡时</strong>{" "}
            <span style={{ color: "var(--ink-muted)" }}>
              （预估 <span className="nowrap">{getQuestGpuHours(quest.spec.gpu)} 卡时</span>）
            </span>
          </div>
        )}
        {thanksText && (
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 6,
              paddingTop: 5,
              marginTop: 2,
              borderTop: "1px dashed var(--border-default)",
              color: "var(--ink-primary)",
            }}
          >
            <Heart size={13} color="var(--crimson)" style={{ flexShrink: 0, marginTop: 3 }} />
            <span>{thanksText}</span>
          </div>
        )}
      </div>

      <p
        style={{
          margin: 0,
          fontSize: 12.5,
          color: "var(--ink-secondary)",
          lineHeight: 1.55,
          padding: "9px 11px",
          borderRadius: 3,
          border: "1px dashed var(--brass-border)",
          background: "var(--bg-parchment-tint)",
        }}
      >
        想复用此单环境追加消融？让 Agent 调用{" "}
        <code className="font-mono">relay_draft(from_quest="{quest.id}")</code> 即可。
      </p>
    </div>
  );
}
