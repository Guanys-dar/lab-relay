import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Send, Trash2, XCircle } from "lucide-react";
import { evaluateReadiness, type Quest } from "../../../shared";
import { api } from "../../api";
import { navigate } from "../../lib/router";
import { AgentHintPill } from "../AgentHintPill";
import type { DeskModalKind, RunDeskAction } from "./types";

export function DraftDesk({
  quest,
  busy,
  runAction,
  onOpenModal,
}: {
  quest: Quest;
  busy: boolean;
  runAction: RunDeskAction;
  onOpenModal: (m: DeskModalKind) => void;
}) {
  const [pledgeSmoke, setPledgeSmoke] = useState(quest.pledges.codeDebuggedAndSmokePassed);
  const [pledgeDeps, setPledgeDeps] = useState(quest.pledges.dependenciesAccessible);

  useEffect(() => {
    setPledgeSmoke(quest.pledges.codeDebuggedAndSmokePassed);
    setPledgeDeps(quest.pledges.dependenciesAccessible);
  }, [quest.id, quest.version]);

  const readiness = useMemo(
    () =>
      evaluateReadiness(quest.spec, {
        codeDebuggedAndSmokePassed: pledgeSmoke,
        dependenciesAccessible: pledgeDeps,
      }),
    [quest.spec, pledgeSmoke, pledgeDeps],
  );

  return (
    <div className="parchment-sheet desk-card turn-border">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h2 className="desk-title">发布前核对</h2>
        <span className={`pill ${readiness.ready ? "pill-pine" : "pill-ochre"}`}>
          {readiness.ready ? "全部就绪" : `待补 ${readiness.blockers.length} 项`}
        </span>
      </div>
      <p className="desk-sub">通过四项护栏检查并勾选两项承诺后，即可落印挂板。</p>

      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
        {readiness.checks
          .filter((c) => !c.id.startsWith("pledge_"))
          .map((chk) => (
            <div
              key={chk.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 7,
                fontSize: 12.5,
                color: chk.passed
                  ? "var(--ink-secondary)"
                  : chk.severity === "blocker"
                    ? "var(--crimson)"
                    : "var(--ochre)",
              }}
            >
              {chk.passed ? (
                <CheckCircle2 size={14} color="var(--pine)" style={{ flexShrink: 0, marginTop: 2 }} />
              ) : chk.severity === "blocker" ? (
                <XCircle size={14} color="var(--crimson)" style={{ flexShrink: 0, marginTop: 2 }} />
              ) : (
                <AlertTriangle size={14} color="var(--ochre)" style={{ flexShrink: 0, marginTop: 2 }} />
              )}
              <div>
                <div style={{ fontWeight: chk.passed ? 400 : 600 }}>{chk.label}</div>
                {!chk.passed && (
                  <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.92 }}>{chk.detail}</div>
                )}
              </div>
            </div>
          ))}
      </div>

      <div
        style={{
          background: "rgba(245, 236, 216, 0.72)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 3,
          padding: "10px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
          marginBottom: 14,
        }}
      >
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={pledgeSmoke}
            onChange={(e) => setPledgeSmoke(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span>代码已本地调通并完成小样本冒烟，代码与环境报错由我负责修复</span>
        </label>
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={pledgeDeps}
            onChange={(e) => setPledgeDeps(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span>所有数据依赖有效，私有权限将在同门接取后及时开放</span>
        </label>
      </div>

      <button
        type="button"
        className="btn btn-primary btn-block"
        disabled={!readiness.ready || busy}
        onClick={() =>
          void runAction(async () => {
            await api.publishQuest(quest.id, {
              pledges: {
                codeDebuggedAndSmokePassed: pledgeSmoke,
                dependenciesAccessible: pledgeDeps,
              },
              version: quest.version,
            });
          }, "委托已正式发布到委托板")
        }
      >
        <Send size={14} />
        <span>{busy ? "发布中…" : "正式发布到委托板"}</span>
      </button>

      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, gap: 8 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ flex: 1 }}
          onClick={() => navigate(`/new?edit=${encodeURIComponent(quest.id)}`)}
        >
          编辑规格
        </button>
        <button
          type="button"
          className="btn btn-danger-ghost btn-sm"
          onClick={() => onOpenModal("cancel")}
        >
          <Trash2 size={13} />
          <span>删除草稿</span>
        </button>
      </div>

      <AgentHintPill
        label="让 Agent 预检并更新草稿"
        prompt={`对你的 Agent 说：检查当前仓库的 relay.yaml 并运行小样本冒烟，然后调用 relay_draft 更新草稿 ${quest.id}`}
      />
    </div>
  );
}
