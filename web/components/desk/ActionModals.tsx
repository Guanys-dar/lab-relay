import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Send, XCircle } from "lucide-react";
import type { Quest } from "../../../shared";
import { api, formatApiError } from "../../api";
import { useApp } from "../../context/AppContext";
import { DELIVER_KIND_LABELS } from "../../lib/format";
import { navigate } from "../../lib/router";
import { Modal } from "../Modal";
import type { DeskModalKind, RunDeskAction } from "./types";

export function ActionModals({
  activeModal,
  onClose,
  quest,
  busy,
  setBusy,
  runAction,
}: {
  activeModal: DeskModalKind;
  onClose: () => void;
  quest: Quest;
  busy: boolean;
  setBusy: (b: boolean) => void;
  runAction: RunDeskAction;
}) {
  const { pushToast, refreshQuests } = useApp();

  const [acceptNote, setAcceptNote] = useState("");
  const [acceptChecklist, setAcceptChecklist] = useState<boolean[]>([]);
  const [changesReason, setChangesReason] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [declineReason, setDeclineReason] = useState("");

  useEffect(() => {
    if (activeModal === "accept") {
      setAcceptNote("");
      setAcceptChecklist(
        quest.spec.acceptance.map((_, idx) => {
          const subCheck = quest.submission?.acceptanceChecks.find((c) => c.index === idx);
          return subCheck ? subCheck.passed : true;
        }),
      );
    }
  }, [activeModal, quest]);

  const draftSub = quest.submission;

  return (
    <>
      {/* Confirm Submit Modal (Reviews Agent-prepared draft submission) */}
      <Modal
        open={activeModal === "submit"}
        onClose={onClose}
        wide
        title="确认正式提交结果"
        subtitle="核对 Agent 上传的交付草稿无误后，一键正式提交并通知委托人验收。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !draftSub}
              onClick={() =>
                void runAction(async () => {
                  if (!draftSub) return;
                  await api.submitQuest(quest.id, {
                    submission: {
                      deliverKind: draftSub.deliverKind,
                      artifactUrl: draftSub.artifactUrl,
                      summary: draftSub.summary,
                      actualCommit: draftSub.actualCommit,
                      gpuUsed: draftSub.gpuUsed,
                      actualGpuHours: draftSub.actualGpuHours,
                      acceptanceChecks: draftSub.acceptanceChecks,
                    },
                    version: quest.version,
                  });
                }, "结果已正式提交，等待委托人验收")
              }
            >
              <Send size={14} />
              <span>{busy ? "提交中…" : "确认正式提交"}</span>
            </button>
          </>
        }
      >
        {!draftSub ? (
          <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
            尚未收到 Agent 上传的交付草稿。
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div
              style={{
                background: "rgba(245, 236, 216, 0.72)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
                padding: "11px 13px",
                fontSize: 13,
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span className="pill pill-brass">{DELIVER_KIND_LABELS[draftSub.deliverKind]}</span>
                <a
                  href={draftSub.artifactUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-xs"
                  style={{ textDecoration: "none" }}
                >
                  <span>打开交付链接</span>
                  <ExternalLink size={12} />
                </a>
              </div>
              <div className="font-mono" style={{ fontSize: 12, color: "var(--ink-secondary)", wordBreak: "break-all" }}>
                {draftSub.artifactUrl}
              </div>
              <div className="font-mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                Commit: {draftSub.actualCommit} · {draftSub.gpuUsed}
                {draftSub.actualGpuHours !== undefined ? ` · ${draftSub.actualGpuHours} 卡时` : ""}
              </div>
              <div style={{ color: "var(--ink-primary)", lineHeight: 1.55 }}>{draftSub.summary}</div>
            </div>

            {draftSub.acceptanceChecks.length > 0 && (
              <div>
                <div className="field-label">Agent 验收自查明细</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {draftSub.acceptanceChecks.map((chk) => (
                    <div
                      key={chk.index}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "8px 10px",
                        background: "var(--bg-parchment-tint)",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: 3,
                        fontSize: 12.5,
                      }}
                    >
                      {chk.passed ? (
                        <CheckCircle2 size={14} color="var(--pine)" style={{ flexShrink: 0, marginTop: 2 }} />
                      ) : (
                        <XCircle size={14} color="var(--crimson)" style={{ flexShrink: 0, marginTop: 2 }} />
                      )}
                      <div>
                        <div style={{ fontWeight: 500 }}>{chk.text}</div>
                        {chk.evidence && (
                          <div className="font-mono" style={{ fontSize: 11.5, color: "var(--pine)", marginTop: 2 }}>
                            {chk.evidence}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Accept Modal */}
      <Modal
        open={activeModal === "accept"}
        onClose={onClose}
        title="确认验收并结案"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-pine"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await api.reviewQuest(quest.id, {
                    decision: "accept",
                    note: acceptNote.trim() || undefined,
                    version: quest.version,
                  });
                }, "委托已验收结案！")
              }
            >
              <CheckCircle2 size={14} />
              <span>{busy ? "结案中…" : "确认验收结案"}</span>
            </button>
          </>
        }
      >
        <div className="alert-bar alert-brass" style={{ marginBottom: 14 }}>
          <span>
            验收确认对方已按规格跑完并交付可核验产物，而非要求科研指标一定达到论文预期。
          </span>
        </div>

        <div className="field-label">核对验收清单</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
          {quest.spec.acceptance.map((item, idx) => (
            <label
              key={idx}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "7px 10px",
                background: "rgba(245, 236, 216, 0.72)",
                borderRadius: 3,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={acceptChecklist[idx] ?? true}
                onChange={(e) =>
                  setAcceptChecklist((prev) =>
                    prev.map((val, i) => (i === idx ? e.target.checked : val)),
                  )
                }
                style={{ marginTop: 3 }}
              />
              <div>
                <div>{item.text}</div>
                {quest.submission?.acceptanceChecks[idx]?.evidence && (
                  <div className="font-mono" style={{ fontSize: 11.5, color: "var(--pine)", marginTop: 2 }}>
                    观测值：{quest.submission.acceptanceChecks[idx].evidence}
                  </div>
                )}
              </div>
            </label>
          ))}
        </div>

        <div>
          <label className="field-label" htmlFor="accept-note">
            给冒险者的结案致谢（可选）
          </label>
          <input
            id="accept-note"
            className="input"
            placeholder="如：非常感谢帮忙跑完，结果很完整，下次请喝咖啡！"
            value={acceptNote}
            onChange={(e) => setAcceptNote(e.target.value)}
          />
        </div>
      </Modal>

      {/* Request Changes Modal */}
      <Modal
        open={activeModal === "changes"}
        onClose={onClose}
        title="要求补充交付"
        subtitle="请明确指出缺失的文件或未满足的验收条目，委托将回到整理交付阶段。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !changesReason.trim()}
              onClick={() =>
                void runAction(async () => {
                  await api.reviewQuest(quest.id, {
                    decision: "request_changes",
                    reason: changesReason.trim(),
                    version: quest.version,
                  });
                  setChangesReason("");
                }, "已通知冒险者补充交付")
              }
            >
              发送补充说明
            </button>
          </>
        }
      >
        <label className="field-label" htmlFor="chg-reason">
          具体缺漏项
        </label>
        <textarea
          id="chg-reason"
          className="textarea"
          rows={4}
          placeholder="如：PR 里缺少 outputs/eval_summary.md 文件，麻烦补传一下。"
          value={changesReason}
          onChange={(e) => setChangesReason(e.target.value)}
        />
      </Modal>

      {/* Release Modal (Zero Guilt) */}
      <Modal
        open={activeModal === "release"}
        onClose={onClose}
        title="释放委托回板"
        subtitle="熟人互助零违约罚则；集群被抢占或腾不出卡时尽早释放即可，让其他同门接力。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !releaseReason.trim()}
              onClick={() =>
                void runAction(async () => {
                  await api.releaseQuest(quest.id, {
                    reason: releaseReason.trim(),
                    version: quest.version,
                  });
                  setReleaseReason("");
                }, "委托已重新放回委托板")
              }
            >
              确认释放回板
            </button>
          </>
        }
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
          {[
            "集群临时被抢占，短期腾不出卡",
            "队列等待时间过长，先放回给有闲卡的同门",
            "临时有紧急任务，本周抽不出空",
          ].map((preset) => (
            <button
              key={preset}
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setReleaseReason(preset)}
            >
              {preset}
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="rel-reason">
          简短说明
        </label>
        <input
          id="rel-reason"
          className="input"
          placeholder="写一句情况即可…"
          value={releaseReason}
          onChange={(e) => setReleaseReason(e.target.value)}
        />
      </Modal>

      {/* Decline Directed Quest Modal */}
      <Modal
        open={activeModal === "decline"}
        onClose={onClose}
        title="婉拒此次指名"
        subtitle="将给委托人留下一条清晰说明，方便对方改挂开放委托或另寻同门。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !declineReason.trim()}
              onClick={() =>
                void runAction(async () => {
                  await api.commentQuest(quest.id, {
                    body: `【婉拒指名】${declineReason.trim()}`,
                  });
                  setDeclineReason("");
                }, "已留言告知委托人")
              }
            >
              发送婉拒说明
            </button>
          </>
        }
      >
        <input
          className="input"
          placeholder="如：最近集群满载，建议先改为开放委托给其他成员"
          value={declineReason}
          onChange={(e) => setDeclineReason(e.target.value)}
        />
      </Modal>

      {/* Cancel / Delete Draft Modal */}
      <Modal
        open={activeModal === "cancel"}
        onClose={onClose}
        title={quest.state === "draft" ? "删除此草稿" : "撤下该委托"}
        subtitle={
          quest.state === "draft"
            ? "删除后该草稿将被永久移除，无法恢复。"
            : "撤下后委托将停止流转，释放关联的同门算力。"
        }
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              返回
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                if (quest.state === "draft") {
                  setBusy(true);
                  try {
                    await api.deleteDraftQuest(quest.id);
                    onClose();
                    await refreshQuests();
                    pushToast("success", `草稿 ${quest.id} 已删除`);
                    navigate("/board");
                  } catch (err) {
                    const { message, next } = formatApiError(err);
                    pushToast("error", message, next);
                  } finally {
                    setBusy(false);
                  }
                  return;
                }
                await runAction(async () => {
                  await api.cancelQuest(quest.id, {
                    reason: cancelReason.trim() || undefined,
                    version: quest.version,
                  });
                  setCancelReason("");
                }, "委托已撤下");
              }}
            >
              确认{quest.state === "draft" ? "删除草稿" : "撤下"}
            </button>
          </>
        }
      >
        {quest.state !== "draft" && (
          <>
            <label className="field-label" htmlFor="cancel-reason">
              原因说明（可选）
            </label>
            <input
              id="cancel-reason"
              className="input"
              placeholder="如：实验方案有调整，暂不需要跑这组对照"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </>
        )}
      </Modal>
    </>
  );
}
