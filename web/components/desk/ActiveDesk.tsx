import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Send,
  Sparkles,
} from "lucide-react";
import type { Quest } from "../../../shared";
import { api } from "../../api";
import {
  CLAIM_PLAN_LABELS,
  formatRelativeTime,
  PHASE_LABELS,
  RETURN_CATEGORY_LABELS,
} from "../../lib/format";
import { AgentHintPill } from "../AgentHintPill";
import { CodeBlock } from "../CodeBlock";
import type { DeskModalKind, RunDeskAction } from "./types";

function LiveProgressCard({ quest }: { quest: Quest }) {
  return (
    <div
      style={{
        background: "rgba(245, 236, 216, 0.72)",
        border: "1px solid var(--border-subtle)",
        borderRadius: 3,
        padding: "11px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        fontSize: 13,
      }}
    >
      <div>
        当前阶段：<strong>{quest.phase ? PHASE_LABELS[quest.phase] : "准备中"}</strong>
        {quest.progress?.percent !== undefined && (
          <span className="font-mono"> · {quest.progress.percent}%</span>
        )}
      </div>
      {quest.progress?.percent !== undefined && (
        <div className="progress-track">
          <div
            className="progress-fill"
            style={{ width: `${Math.max(4, Math.min(100, quest.progress.percent))}%` }}
          />
        </div>
      )}
      {quest.progress?.step && <div>最新进度：{quest.progress.step}</div>}
      {quest.claimPlan && (
        <div style={{ color: "var(--ink-muted)", fontSize: 12 }}>
          启动计划：{CLAIM_PLAN_LABELS[quest.claimPlan]}
          {quest.claimNote ? `（${quest.claimNote}）` : ""}
        </div>
      )}
      <div style={{ color: "var(--ink-muted)", fontSize: 12 }}>
        更新于：{formatRelativeTime(quest.progress?.updatedAt || quest.updatedAt)}
      </div>
    </div>
  );
}

export function ActiveDesk({
  quest,
  isOwner,
  isAssignee,
  busy,
  runAction,
  onOpenSubmit,
  onOpenModal,
}: {
  quest: Quest;
  isOwner: boolean;
  isAssignee: boolean;
  busy: boolean;
  runAction: RunDeskAction;
  onOpenSubmit: () => void;
  onOpenModal: (m: DeskModalKind) => void;
}) {
  const isReturned = quest.flags.includes("returned");
  const [showLogTail, setShowLogTail] = useState(false);
  const [fixedCommit, setFixedCommit] = useState(quest.spec.commit);
  const [fixNote, setFixNote] = useState("");

  useEffect(() => {
    setFixedCommit(quest.spec.commit);
  }, [quest.id, quest.version, quest.spec.commit]);

  // 1. RETURNED — Owner's turn to inspect log and mark fixed
  if (isReturned && isOwner) {
    return (
      <div className="parchment-sheet desk-card turn-border">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2 className="desk-title">运行报错已退回</h2>
          <span className="pill pill-crimson-solid">轮到你</span>
        </div>
        <p className="desk-sub">由你定位修复后，填写新提交号通知对方从冒烟重跑。</p>

        {quest.returnInfo && (
          <div className="alert-bar alert-crimson" style={{ marginBottom: 12 }}>
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>
                {RETURN_CATEGORY_LABELS[quest.returnInfo.category]} · 发生于
                {PHASE_LABELS[quest.returnInfo.phase]}
              </div>
              <div style={{ marginTop: 3, fontSize: 12.5 }}>{quest.returnInfo.reason}</div>
            </div>
          </div>
        )}

        {quest.returnInfo?.logExcerpt && (
          <div style={{ marginBottom: 12 }}>
            <button
              type="button"
              className="btn btn-secondary btn-xs btn-block"
              style={{ justifyContent: "space-between", marginBottom: showLogTail ? 8 : 0 }}
              onClick={() => setShowLogTail((v) => !v)}
            >
              <span>{showLogTail ? "收起报错日志摘录" : "展开报错日志摘录"}</span>
              {showLogTail ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
            {showLogTail && (
              <CodeBlock
                title="报错日志尾段"
                code={quest.returnInfo.logExcerpt}
                maxHeight={220}
                wrap
              />
            )}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 9, marginBottom: 12 }}>
          <div>
            <label className="field-label" htmlFor="fix-commit">
              修复后的新 Commit SHA（7–40 位）
            </label>
            <input
              id="fix-commit"
              className="input input-sm font-mono"
              placeholder="如：8c41b9e2"
              value={fixedCommit}
              onChange={(e) => setFixedCommit(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="fix-note">
              修复说明
            </label>
            <input
              id="fix-note"
              className="input input-sm"
              placeholder="如：已修正数据预处理 dtype，本地冒烟通过"
              value={fixNote}
              onChange={(e) => setFixNote(e.target.value)}
            />
          </div>
        </div>

        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={busy || !fixNote.trim()}
          onClick={() =>
            void runAction(async () => {
              await api.fixQuest(quest.id, {
                fixedCommit: fixedCommit.trim() || undefined,
                fixNote: fixNote.trim(),
                version: quest.version,
              });
              setFixNote("");
            }, "已通知冒险者从冒烟重新开始")
          }
        >
          <Check size={14} />
          <span>{busy ? "提交中…" : "已修复，通知重跑"}</span>
        </button>

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-danger-ghost btn-xs"
            onClick={() => onOpenModal("cancel")}
          >
            撤下委托
          </button>
        </div>

        <AgentHintPill
          label="让 Agent 拉取退回日志协助定位"
          prompt={`对你的 Agent 说：用 relay_status 读取 ${quest.id} 的退回日志并帮我定位修复，本地跑通冒烟后推新 commit`}
        />
      </div>
    );
  }

  // 2. RETURNED — Assignee waiting for owner fix
  if (isReturned) {
    return (
      <div className="parchment-sheet desk-card">
        <h2 className="desk-title">已退回，等待委托人修复</h2>
        <p className="desk-sub">你无需自行排错，等委托人推送新提交后再决定是否继续。</p>

        {quest.returnInfo && (
          <div
            style={{
              background: "var(--crimson-soft)",
              border: "1px solid var(--crimson-border)",
              borderRadius: 3,
              padding: "10px 12px",
              fontSize: 12.5,
              color: "#7A1E19",
              marginBottom: 12,
            }}
          >
            <strong>{RETURN_CATEGORY_LABELS[quest.returnInfo.category]}</strong>：
            {quest.returnInfo.reason}
            <div style={{ fontSize: 11.5, marginTop: 4, opacity: 0.85 }}>
              退回于 {formatRelativeTime(quest.returnInfo.returnedAt)}
            </div>
          </div>
        )}

        {isAssignee && (
          <button
            type="button"
            className="btn btn-secondary btn-sm btn-block"
            onClick={() => onOpenModal("release")}
          >
            <RotateCcw size={13} />
            <span>释放回委托板</span>
          </button>
        )}
      </div>
    );
  }

  // 3. CLAIMED NORMAL — Assignee 1-click confirmation desk
  if (isAssignee) {
    const hasDraftSubmission = quest.submission?.status === "draft";
    return (
      <div className={`parchment-sheet desk-card ${hasDraftSubmission ? "turn-border" : ""}`}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2 className="desk-title">{quest.phase ? PHASE_LABELS[quest.phase] : "执行中"}</h2>
          <span className="pill pill-teal">你正在执行</span>
        </div>
        <p className="desk-sub">进度、报错止损退回与交付草稿均由 Agent 自动上报，你只需最后拍板。</p>

        <div style={{ marginBottom: 12 }}>
          <LiveProgressCard quest={quest} />
        </div>

        {hasDraftSubmission ? (
          <>
            <div className="alert-bar alert-pine" style={{ marginBottom: 12 }}>
              <Sparkles size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ fontSize: 12.5 }}>
                <strong>交付草稿已就绪</strong>：核对 Agent 上传的产物链接与自查结果后即可正式提交。
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={busy}
              onClick={onOpenSubmit}
            >
              <Send size={14} />
              <span>确认提交结果</span>
            </button>
          </>
        ) : (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 3,
              border: "1px dashed var(--brass-border)",
              background: "var(--bg-parchment-tint)",
              fontSize: 12.5,
              color: "var(--ink-secondary)",
              lineHeight: 1.55,
            }}
          >
            等待你的 Agent 跑完并调用{" "}
            <code className="font-mono">relay_report(kind="submit")</code> 上传交付草稿。
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => onOpenModal("release")}
          >
            <RotateCcw size={13} />
            <span>释放委托</span>
          </button>
        </div>

        <AgentHintPill
          label="让 Agent 守护运行并自动上报"
          prompt={`对你的 Agent 说：按 ${quest.id} 的 prepare→smoke→run→verify 顺序执行，用 relay_report 上报进度；若冒烟不符或报错立即止损并 return，完成后上传交付草稿`}
        />
      </div>
    );
  }

  // 4. CLAIMED NORMAL — Owner or observer read-only card
  return (
    <div className="parchment-sheet desk-card">
      <h2 className="desk-title">冒险者执行中</h2>
      <p className="desk-sub">
        由 <strong>{quest.assigneeName || "同门"}</strong> 接取，有进展或异常会自动同步。
      </p>

      <LiveProgressCard quest={quest} />

      {isOwner && (
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-danger-ghost btn-xs"
            onClick={() => onOpenModal("cancel")}
          >
            撤下委托
          </button>
        </div>
      )}
    </div>
  );
}
