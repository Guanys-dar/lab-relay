import { useEffect, useState } from "react";
import { CheckCircle2, GitBranch } from "lucide-react";
import {
  getQuestGpuHours,
  type AcceptanceCheckResult,
  type DeliverKind,
  type GpuProfile,
  type Quest,
  type ReturnCategory,
} from "../../../shared";
import { api, formatApiError } from "../../api";
import { useApp } from "../../context/AppContext";
import { RETURN_CATEGORY_LABELS } from "../../lib/format";
import { navigate, questPath } from "../../lib/router";
import { Modal } from "../Modal";
import type { DeskModalKind, RunDeskAction } from "./types";

export function ActionModals({
  activeModal,
  onClose,
  quest,
  myGpus,
  busy,
  setBusy,
  runAction,
}: {
  activeModal: DeskModalKind;
  onClose: () => void;
  quest: Quest;
  myGpus: GpuProfile[];
  busy: boolean;
  setBusy: (b: boolean) => void;
  runAction: RunDeskAction;
}) {
  const { pushToast, refreshQuests } = useApp();

  // Return modal
  const [returnCategory, setReturnCategory] = useState<ReturnCategory>("smoke_mismatch");
  const [returnReason, setReturnReason] = useState("");
  const [returnLog, setReturnLog] = useState("");

  // Submit modal
  const [submitKind, setSubmitKind] = useState<DeliverKind>(quest.spec.deliver.kind);
  const [submitUrl, setSubmitUrl] = useState("");
  const [submitSummary, setSubmitSummary] = useState("");
  const [submitCommit, setSubmitCommit] = useState(quest.spec.commit);
  const [submitGpuUsed, setSubmitGpuUsed] = useState("");
  const [submitHours, setSubmitHours] = useState("");
  const [submitChecks, setSubmitChecks] = useState<AcceptanceCheckResult[]>([]);

  // Accept / Changes / Release / Cancel / Decline / Derive modals
  const [acceptNote, setAcceptNote] = useState("");
  const [acceptChecklist, setAcceptChecklist] = useState<boolean[]>([]);
  const [changesReason, setChangesReason] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [declineReason, setDeclineReason] = useState("");

  const [deriveTitle, setDeriveTitle] = useState("");
  const [deriveGoal, setDeriveGoal] = useState("");
  const [deriveCommit, setDeriveCommit] = useState("");
  const [deriveDeadline, setDeriveDeadline] = useState("");
  const [deriveReusesEnv, setDeriveReusesEnv] = useState(true);

  useEffect(() => {
    if (activeModal === "submit") {
      setSubmitKind(quest.submission?.deliverKind ?? quest.spec.deliver.kind);
      setSubmitUrl(quest.submission?.artifactUrl ?? "");
      setSubmitSummary(quest.submission?.summary ?? "");
      setSubmitCommit(quest.submission?.actualCommit ?? quest.spec.commit);
      setSubmitGpuUsed(
        quest.submission?.gpuUsed ??
          (myGpus[0]
            ? `${myGpus[0].gpuCount}×${myGpus[0].gpuModel}`
            : `${quest.spec.gpu.count}×${quest.spec.gpu.type}`),
      );
      setSubmitHours(
        quest.submission?.actualGpuHours !== undefined
          ? String(quest.submission.actualGpuHours)
          : String(getQuestGpuHours(quest.spec.gpu)),
      );
      setSubmitChecks(
        quest.submission?.acceptanceChecks?.length
          ? quest.submission.acceptanceChecks.map((c) => ({ ...c }))
          : quest.spec.acceptance.map((item, idx) => ({
              index: idx,
              text: item.text,
              passed: true,
              evidence: "",
            })),
      );
    } else if (activeModal === "accept") {
      setAcceptNote("");
      setAcceptChecklist(
        quest.spec.acceptance.map((_, idx) => {
          const subCheck = quest.submission?.acceptanceChecks.find((c) => c.index === idx);
          return subCheck ? subCheck.passed : true;
        }),
      );
    } else if (activeModal === "derive") {
      setDeriveTitle(`${quest.spec.title}（追加实验）`);
      setDeriveGoal(quest.spec.goal);
      setDeriveCommit(quest.spec.commit);
      setDeriveDeadline(quest.spec.deadline);
      setDeriveReusesEnv(true);
    }
  }, [activeModal, quest, myGpus]);

  return (
    <>
      {/* Return Modal */}
      <Modal
        open={activeModal === "return"}
        onClose={onClose}
        title="报错退回委托人"
        subtitle="遇到代码、环境、OOM 或冒烟偏离时直接带日志退回，不要求冒险者排错。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !returnReason.trim()}
              onClick={() =>
                void runAction(async () => {
                  await api.returnQuest(quest.id, {
                    category: returnCategory,
                    phase: quest.phase ?? "smoking",
                    reason: returnReason.trim(),
                    logExcerpt: returnLog.trim() || undefined,
                    version: quest.version,
                  });
                  setReturnReason("");
                  setReturnLog("");
                }, "已附日志退回给委托人")
              }
            >
              {busy ? "退回中…" : "附日志退回委托人"}
            </button>
          </>
        }
      >
        <div className="field-label">退回分类</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
          {(
            [
              "code_error",
              "env_error",
              "smoke_mismatch",
              "oom",
              "data_access",
              "estimate_exceeded",
              "other",
            ] as ReturnCategory[]
          ).map((cat) => (
            <button
              key={cat}
              type="button"
              className={`btn btn-xs ${returnCategory === cat ? "btn-primary" : "btn-secondary"}`}
              onClick={() => setReturnCategory(cat)}
            >
              {RETURN_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        <div style={{ marginBottom: 12 }}>
          <label className="field-label" htmlFor="ret-reason">
            简短原因说明
          </label>
          <input
            id="ret-reason"
            className="input"
            placeholder="如：50 step loss 为 8.9，超出参考区间 4.2–5.0"
            value={returnReason}
            onChange={(e) => setReturnReason(e.target.value)}
          />
        </div>

        <div>
          <label className="field-label" htmlFor="ret-log">
            报错日志摘录（可选，请勿粘贴含密钥的内容）
          </label>
          <textarea
            id="ret-log"
            className="textarea font-mono"
            rows={6}
            placeholder="粘贴最后 20–50 行报错日志或 traceback…"
            value={returnLog}
            onChange={(e) => setReturnLog(e.target.value)}
          />
        </div>
      </Modal>

      {/* Submit Modal */}
      <Modal
        open={activeModal === "submit"}
        onClose={onClose}
        wide
        title="提交实验结果"
        subtitle="填写交付链接并自查验收清单，正式提交后将通知委托人验收。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !submitUrl.trim() || !submitSummary.trim()}
              onClick={() =>
                void runAction(async () => {
                  const hrs = Number(submitHours);
                  await api.submitQuest(quest.id, {
                    submission: {
                      deliverKind: submitKind,
                      artifactUrl: submitUrl.trim(),
                      summary: submitSummary.trim(),
                      actualCommit: submitCommit.trim() || quest.spec.commit,
                      gpuUsed:
                        submitGpuUsed.trim() || `${quest.spec.gpu.count}×${quest.spec.gpu.type}`,
                      actualGpuHours: Number.isFinite(hrs) && hrs > 0 ? hrs : undefined,
                      acceptanceChecks: submitChecks,
                    },
                    version: quest.version,
                  });
                }, "结果已正式提交，等待委托人验收")
              }
            >
              {busy ? "提交中…" : "确认正式提交"}
            </button>
          </>
        }
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "140px minmax(0, 1fr)",
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div>
            <label className="field-label" htmlFor="sub-kind">
              交付方式
            </label>
            <select
              id="sub-kind"
              className="select"
              value={submitKind}
              onChange={(e) => setSubmitKind(e.target.value as DeliverKind)}
            >
              <option value="pr">GitHub PR</option>
              <option value="link">结果链接</option>
              <option value="other">其他约定</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="sub-url">
              交付链接 / PR 地址
            </label>
            <input
              id="sub-url"
              className="input font-mono"
              placeholder="https://github.com/.../pull/12"
              value={submitUrl}
              onChange={(e) => setSubmitUrl(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 110px", gap: 10, marginBottom: 12 }}>
          <div>
            <label className="field-label" htmlFor="sub-commit">
              实际运行 Commit
            </label>
            <input
              id="sub-commit"
              className="input font-mono"
              value={submitCommit}
              onChange={(e) => setSubmitCommit(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="sub-gpu">
              实际使用 GPU
            </label>
            <input
              id="sub-gpu"
              className="input font-mono"
              value={submitGpuUsed}
              onChange={(e) => setSubmitGpuUsed(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="sub-hrs">
              实际卡时
            </label>
            <input
              id="sub-hrs"
              type="number"
              step="0.5"
              min="0"
              className="input font-mono"
              value={submitHours}
              onChange={(e) => setSubmitHours(e.target.value)}
            />
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label className="field-label" htmlFor="sub-summary">
            结果与运行说明
          </label>
          <textarea
            id="sub-summary"
            className="textarea"
            rows={3}
            placeholder="简述关键输出指标、是否做过可调参数微调、续跑段数等…"
            value={submitSummary}
            onChange={(e) => setSubmitSummary(e.target.value)}
          />
        </div>

        <div className="field-label">逐条验收自查</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {submitChecks.map((chk, idx) => (
            <div
              key={chk.index}
              style={{
                padding: "9px 10px",
                background: "rgba(245, 236, 216, 0.72)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={chk.passed}
                  onChange={(e) =>
                    setSubmitChecks((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, passed: e.target.checked } : item,
                      ),
                    )
                  }
                  style={{ marginTop: 3 }}
                />
                <span style={{ fontSize: 13, fontWeight: 500 }}>{chk.text}</span>
              </label>
              <input
                className="input input-sm"
                style={{ marginTop: 6 }}
                placeholder="可选观测值或核验依据，如：Top-1 = 81.4%，epochs = 90"
                value={chk.evidence ?? ""}
                onChange={(e) =>
                  setSubmitChecks((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, evidence: e.target.value } : item,
                    ),
                  )
                }
              />
            </div>
          ))}
        </div>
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
            placeholder="如：非常感谢师兄帮忙跑完，结果很完整，回校请喝咖啡！"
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
        subtitle="熟人互助零违约罚则；公司集群被抢占或腾不出卡时尽早释放即可，让其他同门接力。"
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
            "公司集群临时被抢占，短期腾不出卡",
            "队列等待时间过长，先放回给有闲卡的同门",
            "临时有紧急业务任务，本周抽不出空",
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

      {/* Derive Follow-up Modal */}
      <Modal
        open={activeModal === "derive"}
        onClose={onClose}
        title="基于此单追加实验"
        subtitle={`自动继承 ${quest.id} 的仓库、环境、依赖与交付约定，创建一份新草稿。`}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-brass"
              disabled={busy || !deriveTitle.trim()}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await api.deriveQuest(quest.id, {
                    title: deriveTitle.trim(),
                    goal: deriveGoal.trim() || undefined,
                    commit: deriveCommit.trim() || undefined,
                    deadline: deriveDeadline.trim() || undefined,
                    reusesEnv: deriveReusesEnv,
                  });
                  onClose();
                  await refreshQuests();
                  pushToast("success", `已派生追加实验草稿 ${res.quest.id}`);
                  navigate(questPath(res.quest.id));
                } catch (err) {
                  const { message, next } = formatApiError(err);
                  pushToast("error", message, next);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <GitBranch size={14} />
              <span>{busy ? "创建中…" : "生成追加草稿并前往"}</span>
            </button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <label className="field-label" htmlFor="drv-title">
              新实验标题
            </label>
            <input
              id="drv-title"
              className="input"
              value={deriveTitle}
              onChange={(e) => setDeriveTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="drv-goal">
              实验目标
            </label>
            <textarea
              id="drv-goal"
              className="textarea"
              rows={2}
              value={deriveGoal}
              onChange={(e) => setDeriveGoal(e.target.value)}
            />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label className="field-label" htmlFor="drv-commit">
                新 Commit SHA
              </label>
              <input
                id="drv-commit"
                className="input font-mono"
                value={deriveCommit}
                onChange={(e) => setDeriveCommit(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="drv-deadline">
                截止日期
              </label>
              <input
                id="drv-deadline"
                type="date"
                className="input font-mono"
                value={deriveDeadline.slice(0, 10)}
                onChange={(e) => setDeriveDeadline(e.target.value)}
              />
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={deriveReusesEnv}
              onChange={(e) => setDeriveReusesEnv(e.target.checked)}
            />
            <span>标明「复用环境」丝带（沿用 {quest.reusesEnvFrom ?? quest.id} 的环境与本地数据）</span>
          </label>
        </div>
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
          placeholder="如：最近公司集群满载，建议先改为开放委托给其他师兄"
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
