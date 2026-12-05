import { CheckCircle2, Copy, GitBranch } from "lucide-react";
import { getQuestGpuHours, type Quest } from "../../../shared";
import { formatDateTime } from "../../lib/format";
import { navigate } from "../../lib/router";
import { AgentHintPill } from "../AgentHintPill";

export function DoneDesk({
  quest,
  busy,
  onOpenDerive,
}: {
  quest: Quest;
  busy: boolean;
  onOpenDerive: () => void;
}) {
  if (quest.state === "cancelled") {
    return (
      <div className="parchment-sheet desk-card">
        <h2 className="desk-title">委托已撤下</h2>
        <p className="desk-sub">该委托已归档关闭，不再占用同门算力。</p>
        <button
          type="button"
          className="btn btn-secondary btn-sm btn-block"
          onClick={() => navigate(`/new?from=${encodeURIComponent(quest.id)}`)}
        >
          <Copy size={13} />
          <span>以此为模板重新起草</span>
        </button>
      </div>
    );
  }

  return (
    <div className="parchment-sheet desk-card">
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <CheckCircle2 size={18} color="var(--pine)" />
        <h2 className="desk-title">委托已结案</h2>
      </div>
      <p className="desk-sub">本次实验已归档，后续做消融或换超参可直接复用本单环境。</p>

      <div
        style={{
          background: "rgba(245, 236, 216, 0.72)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 3,
          padding: "10px 12px",
          fontSize: 12.5,
          display: "flex",
          flexDirection: "column",
          gap: 4,
          marginBottom: 14,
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
      </div>

      <button
        type="button"
        className="btn btn-brass btn-block"
        disabled={busy}
        onClick={onOpenDerive}
      >
        <GitBranch size={14} />
        <span>基于此单追加实验</span>
      </button>

      <button
        type="button"
        className="btn btn-secondary btn-sm btn-block"
        style={{ marginTop: 8 }}
        onClick={() => navigate(`/new?from=${encodeURIComponent(quest.id)}`)}
      >
        <Copy size={13} />
        <span>复制为普通模板</span>
      </button>

      <AgentHintPill
        label="让 Agent 派生追加实验"
        prompt={`对你的 Agent 说：用 relay_draft(from_quest="${quest.id}", reuses_env=true) 派生一组新的消融对照草稿`}
      />
    </div>
  );
}
