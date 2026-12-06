import { CheckCircle2, ExternalLink } from "lucide-react";
import type { Quest } from "../../../shared";
import { formatDateTime } from "../../lib/format";
import type { DeskModalKind } from "./types";

export function ReviewDesk({
  quest,
  isOwner,
  busy,
  onOpenAccept,
  onOpenModal,
}: {
  quest: Quest;
  isOwner: boolean;
  busy: boolean;
  onOpenAccept: () => void;
  onOpenModal: (m: DeskModalKind) => void;
}) {
  if (isOwner) {
    return (
      <div className="parchment-sheet desk-card turn-border">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2 className="desk-title">结果待你验收</h2>
          <span className="pill pill-crimson-solid">轮到你</span>
        </div>
        <p className="desk-sub">验收以是否按规格跑完并交付可核验产物为准，不要求指标达预期。</p>

        {quest.submission && (
          <div
            style={{
              background: "rgba(245, 236, 216, 0.72)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 3,
              padding: "10px 12px",
              marginBottom: 14,
              fontSize: 13,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span>
                自查通过：
                <strong className="font-mono">
                  {quest.submission.acceptanceChecks.filter((c) => c.passed).length}/
                  {quest.submission.acceptanceChecks.length}
                </strong>
              </span>
              <a
                href={quest.submission.artifactUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary btn-xs"
                style={{ textDecoration: "none" }}
              >
                <span>打开交付物</span>
                <ExternalLink size={12} />
              </a>
            </div>
          </div>
        )}

        <button
          type="button"
          className="btn btn-pine btn-block"
          disabled={busy}
          onClick={onOpenAccept}
        >
          <CheckCircle2 size={15} />
          <span>确认验收并结案</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary btn-sm btn-block"
          style={{ marginTop: 8 }}
          disabled={busy}
          onClick={() => onOpenModal("changes")}
        >
          要求补充交付
        </button>
      </div>
    );
  }

  return (
    <div className="parchment-sheet desk-card">
      <h2 className="desk-title">已提交，待委托人验收</h2>
      <p className="desk-sub">已通知委托人核对交付物与验收清单。</p>
      {quest.submission && (
        <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
          <div>提交时间：{formatDateTime(quest.submission.submittedAt)}</div>
          <a
            href={quest.submission.artifactUrl}
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm btn-block"
            style={{ marginTop: 10, textDecoration: "none" }}
          >
            <span>查看已提交交付物</span>
            <ExternalLink size={13} />
          </a>
        </div>
      )}
    </div>
  );
}
