import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitBranch,
  PauseCircle,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  evaluateReadiness,
  getQuestGpuHours,
  matchQuestToGpu,
  type AcceptanceCheckResult,
  type ClaimPlan,
  type DeliverKind,
  type GpuProfile,
  type Quest,
  type QuestPhase,
  type ReturnCategory,
  type User,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import {
  CLAIM_PLAN_LABELS,
  formatDateTime,
  formatRelativeTime,
  PHASE_LABELS,
  RETURN_CATEGORY_LABELS,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";
import { AgentHintPill } from "./AgentHintPill";
import { CodeBlock } from "./CodeBlock";
import { Modal } from "./Modal";

const STEPPER_ITEMS = [
  { key: "claim", label: "接取" },
  { key: "prepare", label: "准备" },
  { key: "smoke", label: "冒烟" },
  { key: "run", label: "运行" },
  { key: "review", label: "验收" },
] as const;

function getStepperIndex(quest: Quest): { activeIdx: number; allDone: boolean; isReturned: boolean } {
  const isReturned = quest.state === "claimed" && quest.flags.includes("returned");
  if (quest.state === "done") return { activeIdx: 5, allDone: true, isReturned: false };
  if (quest.state === "reviewing") return { activeIdx: 4, allDone: false, isReturned: false };
  if (quest.state === "claimed") {
    const map: Record<QuestPhase, number> = {
      preparing: 1,
      queued: 1,
      smoking: 2,
      running: 3,
      collecting: 3,
    };
    return {
      activeIdx: quest.phase ? map[quest.phase] : 1,
      allDone: false,
      isReturned,
    };
  }
  return { activeIdx: 0, allDone: false, isReturned: false };
}

export function QuestActionDesk({
  quest,
  viewer,
  myGpus,
  allGpus,
  allQuests,
  users,
  onMutated,
}: {
  quest: Quest;
  viewer: User;
  myGpus: GpuProfile[];
  allGpus: GpuProfile[];
  allQuests: Quest[];
  users: User[];
  onMutated: () => Promise<void>;
}) {
  const { pushToast, refreshQuests } = useApp();

  const isOwner = quest.ownerId === viewer.id;
  const isAssignee = quest.assigneeId === viewer.id;
  const isDirected = quest.spec.mode === "directed";
  const isDirectedToViewer = isDirected && quest.spec.targetUserId === viewer.id;
  const isReturned = quest.state === "claimed" && quest.flags.includes("returned");
  const isPaused = quest.state === "claimed" && quest.flags.includes("paused");

  // Draft pledges state
  const [pledgeSmoke, setPledgeSmoke] = useState(quest.pledges.codeDebuggedAndSmokePassed);
  const [pledgeDeps, setPledgeDeps] = useState(quest.pledges.dependenciesAccessible);

  // Open claim state
  const [selectedGpuId, setSelectedGpuId] = useState<string>(myGpus[0]?.id ?? "");
  const [claimPlan, setClaimPlan] = useState<ClaimPlan>("immediate");
  const [claimNote, setClaimNote] = useState("");
  const [showPrecheckDetail, setShowPrecheckDetail] = useState(false);

  // Claimed progress quick-update state
  const [phaseInput, setPhaseInput] = useState<QuestPhase>(quest.phase ?? "preparing");
  const [percentInput, setPercentInput] = useState<string>(
    quest.progress?.percent !== undefined ? String(quest.progress.percent) : "",
  );
  const [stepInput, setStepInput] = useState<string>(quest.progress?.step ?? "");

  // Returned fix state (owner)
  const [showLogTail, setShowLogTail] = useState(false);
  const [fixedCommit, setFixedCommit] = useState(quest.spec.commit);
  const [fixNote, setFixNote] = useState("");

  // Paused resume note
  const [resumeNote, setResumeNote] = useState("");

  // Active modals
  const [activeModal, setActiveModal] = useState<
    | null
    | "return"
    | "submit"
    | "accept"
    | "changes"
    | "release"
    | "pause"
    | "derive"
    | "decline"
    | "cancel"
  >(null);

  // Return modal fields
  const [returnCategory, setReturnCategory] = useState<ReturnCategory>("smoke_mismatch");
  const [returnReason, setReturnReason] = useState("");
  const [returnLog, setReturnLog] = useState("");

  // Submit modal fields
  const [submitKind, setSubmitKind] = useState<DeliverKind>(
    quest.submission?.deliverKind ?? quest.spec.deliver.kind,
  );
  const [submitUrl, setSubmitUrl] = useState(quest.submission?.artifactUrl ?? "");
  const [submitSummary, setSubmitSummary] = useState(quest.submission?.summary ?? "");
  const [submitCommit, setSubmitCommit] = useState(
    quest.submission?.actualCommit ?? quest.spec.commit,
  );
  const [submitGpuUsed, setSubmitGpuUsed] = useState(
    quest.submission?.gpuUsed ??
      (myGpus[0] ? `${myGpus[0].gpuCount}×${myGpus[0].gpuModel}` : `${quest.spec.gpu.count}×${quest.spec.gpu.type}`),
  );
  const [submitHours, setSubmitHours] = useState<string>(
    quest.submission?.actualGpuHours !== undefined
      ? String(quest.submission.actualGpuHours)
      : String(getQuestGpuHours(quest.spec.gpu)),
  );
  const [submitChecks, setSubmitChecks] = useState<AcceptanceCheckResult[]>(() =>
    quest.submission?.acceptanceChecks?.length
      ? quest.submission.acceptanceChecks
      : quest.spec.acceptance.map((item, idx) => ({
          index: idx,
          text: item.text,
          passed: true,
          evidence: "",
        })),
  );

  // Accept / Changes / Release / Pause / Cancel / Decline / Derive modal fields
  const [acceptNote, setAcceptNote] = useState("");
  const [acceptChecklist, setAcceptChecklist] = useState<boolean[]>(() =>
    quest.spec.acceptance.map(() => true),
  );
  const [changesReason, setChangesReason] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [pauseReason, setPauseReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [declineReason, setDeclineReason] = useState("");

  const [deriveTitle, setDeriveTitle] = useState(`${quest.spec.title}（追加实验）`);
  const [deriveGoal, setDeriveGoal] = useState(quest.spec.goal);
  const [deriveCommit, setDeriveCommit] = useState(quest.spec.commit);
  const [deriveDeadline, setDeriveDeadline] = useState(quest.spec.deadline);
  const [deriveReusesEnv, setDeriveReusesEnv] = useState(true);

  const [busy, setBusy] = useState(false);

  // Sync local state when quest prop updates via SSE or reload
  useEffect(() => {
    setPledgeSmoke(quest.pledges.codeDebuggedAndSmokePassed);
    setPledgeDeps(quest.pledges.dependenciesAccessible);
    setPhaseInput(quest.phase ?? "preparing");
    setPercentInput(
      quest.progress?.percent !== undefined ? String(quest.progress.percent) : "",
    );
    setStepInput(quest.progress?.step ?? "");
    setFixedCommit(quest.spec.commit);
  }, [quest.id, quest.version]);

  useEffect(() => {
    if (!selectedGpuId && myGpus[0]) {
      setSelectedGpuId(myGpus[0].id);
    }
  }, [myGpus, selectedGpuId]);

  const openSubmitModal = () => {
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
    setActiveModal("submit");
  };

  const openAcceptModal = () => {
    setAcceptNote("");
    setAcceptChecklist(
      quest.spec.acceptance.map((_, idx) => {
        const subCheck = quest.submission?.acceptanceChecks.find((c) => c.index === idx);
        return subCheck ? subCheck.passed : true;
      }),
    );
    setActiveModal("accept");
  };

  const openDeriveModal = () => {
    setDeriveTitle(`${quest.spec.title}（追加实验）`);
    setDeriveGoal(quest.spec.goal);
    setDeriveCommit(quest.spec.commit);
    setDeriveDeadline(quest.spec.deadline);
    setDeriveReusesEnv(true);
    setActiveModal("derive");
  };

  const liveReadiness = useMemo(
    () =>
      evaluateReadiness(quest.spec, {
        codeDebuggedAndSmokePassed: pledgeSmoke,
        dependenciesAccessible: pledgeDeps,
      }),
    [quest.spec, pledgeSmoke, pledgeDeps],
  );

  const selectedGpu = useMemo(
    () => myGpus.find((g) => g.id === selectedGpuId) ?? myGpus[0] ?? null,
    [myGpus, selectedGpuId],
  );

  const gpuMatch = useMemo(
    () => (selectedGpu ? matchQuestToGpu(quest, selectedGpu) : null),
    [quest, selectedGpu],
  );

  const openPeerSummary = useMemo(() => {
    let fitCount = 0;
    let cacheCount = 0;
    for (const g of allGpus) {
      if (!g.visible || g.userId === quest.ownerId) continue;
      const m = matchQuestToGpu(quest, g);
      if (m.hardwareFit) fitCount += 1;
      if (m.datasetCache.cachedHits.length > 0) cacheCount += 1;
    }
    return { fitCount, cacheCount };
  }, [allGpus, quest]);

  const lineageQuests = useMemo(() => {
    const parent = quest.parentQuestId
      ? allQuests.find((q) => q.id === quest.parentQuestId) ?? null
      : null;
    const children = allQuests.filter((q) => q.parentQuestId === quest.id);
    if (!parent && !quest.parentQuestId && !quest.reusesEnvFrom && children.length === 0) {
      return null;
    }
    return { parent, children };
  }, [allQuests, quest]);

  const runAction = async (fn: () => Promise<void>, successMsg: string) => {
    setBusy(true);
    try {
      await fn();
      pushToast("success", successMsg);
      setActiveModal(null);
      await Promise.all([onMutated(), refreshQuests()]);
    } catch (err) {
      const { message, next } = formatApiError(err);
      pushToast("error", message, next);
    } finally {
      setBusy(false);
    }
  };

  const stepper = getStepperIndex(quest);
  const targetUser = isDirected
    ? users.find((u) => u.id === quest.spec.targetUserId)
    : null;

  return (
    <>
      {/* 5-step Compass-Diamond Milestone Trail */}
      <div className="parchment-sheet phase-stepper" aria-label="委托流转阶段">
        {STEPPER_ITEMS.map((item, idx) => {
          const isDone = stepper.allDone || idx < stepper.activeIdx;
          const isCurrent = !stepper.allDone && idx === stepper.activeIdx;
          let stepClass = "phase-step";
          if (isDone) stepClass += " done";
          else if (isCurrent) {
            if (stepper.isReturned) stepClass += " returned";
            else if (quest.state === "open" || quest.state === "reviewing") {
              stepClass += " active-crimson";
            } else {
              stepClass += " active-teal";
            }
          }

          return (
            <div key={item.key} className={stepClass}>
              <span className="phase-diamond">
                <span>
                  {isDone ? (
                    <Check size={11} />
                  ) : isCurrent && stepper.isReturned ? (
                    "!"
                  ) : (
                    idx + 1
                  )}
                </span>
              </span>
              <span className="phase-label">{item.label}</span>
            </div>
          );
        })}
      </div>

      {/* Focused State × Role Action Card */}
      {/* 1. DRAFT (Owner) */}
      {quest.state === "draft" && isOwner && (
        <div className="parchment-sheet desk-card turn-border">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="desk-title">发布前核对</h2>
            <span className={`pill ${liveReadiness.ready ? "pill-pine" : "pill-ochre"}`}>
              {liveReadiness.ready
                ? "全部就绪"
                : `待补 ${liveReadiness.blockers.length} 项`}
            </span>
          </div>
          <p className="desk-sub">完成自动就绪检查与两项承诺后，即可挂上委托板。</p>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
            {liveReadiness.checks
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
                      <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.92 }}>
                        {chk.detail}
                      </div>
                    )}
                  </div>
                </div>
              ))}
          </div>

          <div
            style={{
              background: "var(--bg-parchment-tint)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
              padding: "10px 12px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              marginBottom: 14,
            }}
          >
            <label
              style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, cursor: "pointer" }}
            >
              <input
                type="checkbox"
                checked={pledgeSmoke}
                onChange={(e) => setPledgeSmoke(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>代码已本地调通并完成小样本冒烟，代码与环境报错由我负责修复</span>
            </label>
            <label
              style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, cursor: "pointer" }}
            >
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
            disabled={!liveReadiness.ready || busy}
            onClick={() =>
              void runAction(
                async () => {
                  await api.publishQuest(quest.id, {
                    pledges: {
                      codeDebuggedAndSmokePassed: pledgeSmoke,
                      dependenciesAccessible: pledgeDeps,
                    },
                    version: quest.version,
                  });
                },
                "委托已正式发布到委托板",
              )
            }
          >
            <Send size={14} />
            <span>{busy ? "发布中…" : "正式发布到委托板"}</span>
          </button>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginTop: 10,
              gap: 8,
            }}
          >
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
              onClick={() => setActiveModal("cancel")}
            >
              <Trash2 size={13} />
              <span>删除草稿</span>
            </button>
          </div>

          <AgentHintPill
            label="用 CLI 预检并更新草稿"
            command={`npm run cli -- draft --quest ${quest.id} --run-smoke`}
          />
        </div>
      )}

      {/* 2. OPEN (Potential Receiver) */}
      {quest.state === "open" && !isOwner && (!isDirected || isDirectedToViewer) && (
        <div className={`parchment-sheet desk-card ${isDirectedToViewer ? "turn-border" : ""}`}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="desk-title">
              {isDirectedToViewer ? "指名给你的委托" : "可以接取"}
            </h2>
            {isDirectedToViewer && <span className="pill pill-crimson-solid">轮到你</span>}
          </div>
          <p className="desk-sub">核对机器与数据集条件后，选个大致启动时机即可接下。</p>

          {myGpus.length > 1 && (
            <div style={{ marginBottom: 10 }}>
              <label className="field-label" htmlFor="claim-gpu-select">
                使用哪台机器接取
              </label>
              <select
                id="claim-gpu-select"
                className="select input-sm"
                value={selectedGpu?.id ?? ""}
                onChange={(e) => setSelectedGpuId(e.target.value)}
              >
                {myGpus.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label ? `${g.label} · ` : ""}
                    {g.gpuModel} ×{g.gpuCount} ({g.vramGb}G)
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 2x2 Compact Match Matrix */}
          {gpuMatch && selectedGpu ? (
            <div className="match-matrix">
              <div className={`match-cell ${gpuMatch.gpuCountOk && gpuMatch.vramOk ? "ok" : "fail"}`}>
                <div style={{ fontWeight: 600 }}>
                  {gpuMatch.gpuCountOk && gpuMatch.vramOk ? "✓ 显卡显存匹配" : "✕ 显卡不足"}
                </div>
                <div className="font-mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                  <span className="nowrap">{selectedGpu.gpuCount}×</span>
                  {selectedGpu.gpuModel}{" "}
                  <span className="nowrap">({selectedGpu.vramGb} GB)</span>
                </div>
              </div>
              <div className={`match-cell ${gpuMatch.diskOk ? "ok" : "fail"}`}>
                <div style={{ fontWeight: 600 }}>
                  {gpuMatch.diskOk ? "✓ 空余磁盘充足" : "✕ 磁盘不足"}
                </div>
                <div className="font-mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                  余 <span className="nowrap">{selectedGpu.freeDiskGb} GB</span> / 需{" "}
                  <span className="nowrap">{quest.spec.gpu.diskGb} GB</span>
                </div>
              </div>
              <div
                className={`match-cell ${
                  gpuMatch.datasetCache.cachedHits.length > 0 ? "ok" : ""
                }`}
              >
                <div style={{ fontWeight: 600 }}>
                  {gpuMatch.datasetCache.allPublicCached
                    ? "✓ 数据全部免下载"
                    : gpuMatch.datasetCache.cachedHits.length > 0
                      ? `✓ 命中 ${gpuMatch.datasetCache.cachedHits.length} 项缓存`
                      : "公共数据集"}
                </div>
                <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.9 }}>
                  {gpuMatch.datasetCache.cachedHits.length > 0
                    ? gpuMatch.datasetCache.cachedHits.join(", ")
                    : gpuMatch.datasetCache.publicTotal > 0
                      ? "本地暂未命中缓存"
                      : "无公共大数据集"}
                </div>
              </div>
              <div
                className={`match-cell ${
                  quest.latestPrecheck
                    ? quest.latestPrecheck.passed
                      ? "ok"
                      : "fail"
                    : ""
                }`}
              >
                <div style={{ fontWeight: 600 }}>
                  {quest.latestPrecheck
                    ? quest.latestPrecheck.passed
                      ? "✓ Agent 自查通过"
                      : "⚠ 自查有风险"
                    : "只读自查（可选）"}
                </div>
                <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.88 }}>
                  {quest.latestPrecheck
                    ? formatRelativeTime(quest.latestPrecheck.createdAt)
                    : "可用 CLI 预先核对"}
                </div>
              </div>
            </div>
          ) : (
            <div className="alert-bar alert-brass" style={{ marginBottom: 12, fontSize: 12.5 }}>
              <span>
                尚未登记你的算力档案，仍可直接接取，或先{" "}
                <button
                  type="button"
                  className="btn-ghost"
                  style={{
                    border: "none",
                    padding: 0,
                    color: "var(--crimson)",
                    textDecoration: "underline",
                    fontSize: 12.5,
                  }}
                  onClick={() => navigate("/gpus#my-gpu")}
                >
                  登记显卡与本地数据集
                </button>
                。
              </span>
            </div>
          )}

          {/* Latest Precheck Collapsible */}
          {quest.latestPrecheck && (
            <div style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="btn btn-secondary btn-xs btn-block"
                style={{ justifyContent: "space-between" }}
                onClick={() => setShowPrecheckDetail((v) => !v)}
              >
                <span>查看最新自查报告（{quest.latestPrecheck.items.length} 项）</span>
                {showPrecheckDetail ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {showPrecheckDetail && (
                <div
                  style={{
                    marginTop: 6,
                    padding: 10,
                    background: "var(--bg-parchment-tint)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                    fontSize: 12,
                  }}
                >
                  {quest.latestPrecheck.items.map((it, idx) => (
                    <div key={idx} style={{ display: "flex", gap: 6 }}>
                      <span
                        style={{
                          color:
                            it.status === "pass"
                              ? "var(--pine)"
                              : it.status === "warn"
                                ? "var(--ochre)"
                                : "var(--crimson)",
                          fontWeight: 700,
                        }}
                      >
                        {it.status === "pass" ? "✓" : it.status === "warn" ? "!" : "✕"}
                      </span>
                      <div>
                        <strong>{it.name}</strong>：{it.detail}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 4-option Claim Plan */}
          <div className="field-label">预计启动时机</div>
          <div className="plan-grid">
            {(["immediate", "queued", "tonight", "weekend"] as ClaimPlan[]).map((planKey) => (
              <button
                key={planKey}
                type="button"
                className={`plan-btn ${claimPlan === planKey ? "selected" : ""}`}
                onClick={() => setClaimPlan(planKey)}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>
                  {CLAIM_PLAN_LABELS[planKey].label}
                </div>
              </button>
            ))}
          </div>

          <input
            className="input input-sm"
            placeholder="可选备注，如：今晚 22 点集群空闲即起跑"
            value={claimNote}
            onChange={(e) => setClaimNote(e.target.value)}
            style={{ marginBottom: 12 }}
          />

          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={busy}
            onClick={() =>
              void runAction(
                async () => {
                  await api.claimQuest(quest.id, {
                    gpuProfileId: selectedGpu?.id,
                    plan: claimPlan,
                    note: claimNote.trim() || undefined,
                    version: quest.version,
                  });
                },
                "已接取该委托，私有依赖与完整命令已解锁",
              )
            }
          >
            <Check size={15} />
            <span>{busy ? "接取中…" : "确认接取委托"}</span>
          </button>

          {isDirectedToViewer && (
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-block"
              style={{ marginTop: 6, color: "var(--ink-muted)" }}
              onClick={() => setActiveModal("decline")}
            >
              机器暂忙，婉拒此次指名
            </button>
          )}

          <AgentHintPill
            label="让 Agent 先做只读自查"
            command={`npm run cli -- check ${quest.id}`}
          />
        </div>
      )}

      {/* 3. OPEN (Owner) */}
      {quest.state === "open" && isOwner && (
        <div className="parchment-sheet desk-card">
          <h2 className="desk-title">等待同门接取</h2>
          <p className="desk-sub">
            委托已挂在板上，硬件配置匹配的同门会看到本地缓存与可接提示。
          </p>

          <div
            style={{
              background: "var(--bg-parchment-tint)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 3,
              padding: "10px 12px",
              fontSize: 13,
              marginBottom: 14,
            }}
          >
            {isDirected ? (
              <div>
                已指名给 <strong>{targetUser?.displayName || quest.spec.targetUserId}</strong>
                ，仅双方可见。
              </div>
            ) : (
              <div>
                当前有 <strong>{openPeerSummary.fitCount}</strong> 位同门硬件匹配
                {openPeerSummary.cacheCount > 0 && (
                  <>
                    ，其中 <strong style={{ color: "var(--pine)" }}>{openPeerSummary.cacheCount}</strong>{" "}
                    位已有本地数据集缓存
                  </>
                )}
                。
              </div>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ flex: 1 }}
              onClick={() => navigate(`/new?from=${encodeURIComponent(quest.id)}`)}
            >
              复制为模板
            </button>
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              onClick={() => setActiveModal("cancel")}
            >
              撤下委托
            </button>
          </div>

          <AgentHintPill
            label="用 CLI 查看状态"
            command={`npm run cli -- show ${quest.id}`}
          />
        </div>
      )}

      {/* 4. CLAIMED NORMAL (Assignee) */}
      {quest.state === "claimed" && !isReturned && !isPaused && isAssignee && (
        <div className={`parchment-sheet desk-card ${quest.submission?.status === "draft" ? "turn-border" : ""}`}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="desk-title">
              {quest.phase ? PHASE_LABELS[quest.phase] : "执行中"}
            </h2>
            <span className="pill pill-teal">你正在执行</span>
          </div>
          <p className="desk-sub">按冒烟→正式命令推进即可；遇代码或冒烟异常直接退回，不替人排错。</p>

          {quest.submission?.status === "draft" && (
            <div className="alert-bar alert-pine" style={{ marginBottom: 12 }}>
              <Sparkles size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ fontSize: 12.5 }}>
                <strong>交付草稿已就绪</strong>：核对链接与验收自查后即可一键正式提交。
              </div>
            </div>
          )}

          {/* Compact phase & progress updater */}
          <div
            style={{
              background: "var(--bg-parchment-tint)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 3,
              padding: "10px 10px 12px",
              marginBottom: 14,
            }}
          >
            <div className="field-label" style={{ marginBottom: 6 }}>
              当前阶段
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 9 }}>
              {(
                ["preparing", "queued", "smoking", "running", "collecting"] as QuestPhase[]
              ).map((ph) => (
                <button
                  key={ph}
                  type="button"
                  className={`btn btn-xs ${phaseInput === ph ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setPhaseInput(ph)}
                >
                  {PHASE_LABELS[ph]}
                </button>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "74px minmax(0, 1fr) auto", gap: 6 }}>
              <input
                type="number"
                min={0}
                max={100}
                className="input input-sm font-mono"
                placeholder="进度%"
                value={percentInput}
                onChange={(e) => setPercentInput(e.target.value)}
              />
              <input
                className="input input-sm"
                placeholder="进展，如 Epoch 45/90"
                value={stepInput}
                onChange={(e) => setStepInput(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    async () => {
                      const pct =
                        percentInput.trim() === "" ? undefined : Number(percentInput.trim());
                      await api.updateProgress(quest.id, {
                        phase: phaseInput,
                        percent: pct !== undefined && Number.isFinite(pct) ? pct : undefined,
                        step: stepInput.trim() || undefined,
                        version: quest.version,
                      });
                    },
                    "执行进度已更新",
                  )
                }
              >
                更新
              </button>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={busy}
            onClick={openSubmitModal}
          >
            <Send size={14} />
            <span>
              {quest.submission?.status === "draft" ? "核对并提交结果" : "提交实验结果"}
            </span>
          </button>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              marginTop: 10,
            }}
          >
            <button
              type="button"
              className="btn btn-danger-ghost btn-xs"
              onClick={() => setActiveModal("return")}
            >
              <ShieldAlert size={13} />
              <span>报错退回</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setActiveModal("pause")}
            >
              <PauseCircle size={13} />
              <span>暂停</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setActiveModal("release")}
            >
              <RotateCcw size={13} />
              <span>释放回板</span>
            </button>
          </div>

          <AgentHintPill
            label="让 Agent 自动运行并上报"
            command={`npm run cli -- run ${quest.id}`}
          />
        </div>
      )}

      {/* 5. CLAIMED NORMAL (Owner or Observer) */}
      {quest.state === "claimed" && !isReturned && !isPaused && !isAssignee && (
        <div className="parchment-sheet desk-card">
          <h2 className="desk-title">冒险者执行中</h2>
          <p className="desk-sub">
            由 <strong>{quest.assigneeName || "同门"}</strong> 接取，有进展或异常会自动同步。
          </p>

          <div
            style={{
              background: "var(--bg-parchment-tint)",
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
                启动计划：{CLAIM_PLAN_LABELS[quest.claimPlan].label}
                {quest.claimNote ? `（${quest.claimNote}）` : ""}
              </div>
            )}
            <div style={{ color: "var(--ink-muted)", fontSize: 12 }}>
              更新于：{formatRelativeTime(quest.progress?.updatedAt || quest.updatedAt)}
            </div>
          </div>

          {isOwner && (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setActiveModal("pause")}
              >
                暂停
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost btn-xs"
                onClick={() => setActiveModal("cancel")}
              >
                撤下委托
              </button>
            </div>
          )}
        </div>
      )}

      {/* 6. CLAIMED + RETURNED (Owner — Turn!) */}
      {isReturned && isOwner && (
        <div className="parchment-sheet desk-card turn-border">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="desk-title">运行报错已退回</h2>
            <span className="pill pill-crimson-solid">轮到你</span>
          </div>
          <p className="desk-sub">按护栏由你定位修复后，填写新提交号通知同门从冒烟重跑。</p>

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
              void runAction(
                async () => {
                  await api.fixQuest(quest.id, {
                    fixedCommit: fixedCommit.trim() || undefined,
                    fixNote: fixNote.trim(),
                    version: quest.version,
                  });
                  setFixNote("");
                },
                "已通知冒险者从冒烟重新开始",
              )
            }
          >
            <Check size={14} />
            <span>{busy ? "提交中…" : "已修复，通知重跑"}</span>
          </button>

          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-danger-ghost btn-xs"
              onClick={() => setActiveModal("cancel")}
            >
              撤下委托
            </button>
          </div>

          <AgentHintPill
            label="让 Agent 拉取日志协助定位"
            command={`npm run cli -- show ${quest.id}`}
          />
        </div>
      )}

      {/* 7. CLAIMED + RETURNED (Assignee) */}
      {isReturned && !isOwner && (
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
              onClick={() => setActiveModal("release")}
            >
              <RotateCcw size={13} />
              <span>释放回委托板</span>
            </button>
          )}
        </div>
      )}

      {/* 8. CLAIMED + PAUSED */}
      {isPaused && !isReturned && (
        <div className={`parchment-sheet desk-card ${isOwner ? "turn-border" : ""}`}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h2 className="desk-title">委托已暂停</h2>
            {isOwner && <span className="pill pill-crimson-solid">轮到你</span>}
          </div>
          <p className="desk-sub">
            {isOwner
              ? "请决定是否继续运行该委托，或将其撤下释放算力。"
              : "等待委托人确认继续运行或撤下。"}
          </p>

          {isOwner && (
            <>
              <input
                className="input input-sm"
                placeholder="可选恢复说明…"
                value={resumeNote}
                onChange={(e) => setResumeNote(e.target.value)}
                style={{ marginBottom: 10 }}
              />
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    async () => {
                      await api.resumeQuest(quest.id, {
                        note: resumeNote.trim() || undefined,
                        version: quest.version,
                      });
                    },
                    "已恢复委托运行",
                  )
                }
              >
                <Play size={14} />
                <span>继续运行</span>
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm btn-block"
                style={{ marginTop: 6 }}
                onClick={() => setActiveModal("cancel")}
              >
                撤下委托
              </button>
            </>
          )}

          {isAssignee && (
            <button
              type="button"
              className="btn btn-secondary btn-sm btn-block"
              onClick={() => setActiveModal("release")}
            >
              <RotateCcw size={13} />
              <span>释放回委托板</span>
            </button>
          )}
        </div>
      )}

      {/* 9. REVIEWING (Owner — Turn!) */}
      {quest.state === "reviewing" && isOwner && (
        <div className="parchment-sheet desk-card turn-border">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="desk-title">结果待你验收</h2>
            <span className="pill pill-crimson-solid">轮到你</span>
          </div>
          <p className="desk-sub">验收以是否按规格跑完并交付可核验产物为准，不要求指标达预期。</p>

          {quest.submission && (
            <div
              style={{
                background: "var(--bg-parchment-tint)",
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
            onClick={openAcceptModal}
          >
            <CheckCircle2 size={15} />
            <span>确认验收并结案</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm btn-block"
            style={{ marginTop: 8 }}
            disabled={busy}
            onClick={() => setActiveModal("changes")}
          >
            要求补充交付
          </button>
        </div>
      )}

      {/* 10. REVIEWING (Assignee / Others) */}
      {quest.state === "reviewing" && !isOwner && (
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
      )}

      {/* 11. DONE (Owner or Member — Derive follow-up!) */}
      {quest.state === "done" && (
        <div className="parchment-sheet desk-card">
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <CheckCircle2 size={18} color="var(--pine)" />
            <h2 className="desk-title">委托已结案</h2>
          </div>
          <p className="desk-sub">本次实验已归档，后续做消融或换超参可直接复用本单环境。</p>

          <div
            style={{
              background: "var(--bg-parchment-tint)",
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
                <strong className="font-mono nowrap">
                  {quest.submission.actualGpuHours} 卡时
                </strong>{" "}
                <span style={{ color: "var(--ink-muted)" }}>
                  （预估 {getQuestGpuHours(quest.spec.gpu)} 卡时）
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn btn-brass btn-block"
            disabled={busy}
            onClick={openDeriveModal}
          >
            <GitBranch size={14} />
            <span>基于此单追加实验</span>
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm btn-block"
            style={{ marginTop: 6 }}
            onClick={() => navigate(`/new?from=${encodeURIComponent(quest.id)}`)}
          >
            复制为普通模板
          </button>

          <AgentHintPill
            label="用 CLI 派生追加实验"
            command={`npm run cli -- derive ${quest.id}`}
          />
        </div>
      )}

      {/* 12. CANCELLED */}
      {quest.state === "cancelled" && (
        <div className="parchment-sheet desk-card">
          <h2 className="desk-title">委托已撤下</h2>
          <p className="desk-sub">该委托已归档关闭，不再占用同门算力。</p>
          <button
            type="button"
            className="btn btn-secondary btn-sm btn-block"
            onClick={() => navigate(`/new?from=${encodeURIComponent(quest.id)}`)}
          >
            以此为模板重新起草
          </button>
        </div>
      )}

      {/* Optional Slim Experiment Lineage Card */}
      {lineageQuests && (
        <div className="parchment-sheet" style={{ padding: "12px 14px" }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--brass-dark)",
              display: "flex",
              alignItems: "center",
              gap: 5,
              marginBottom: 8,
            }}
          >
            <GitBranch size={13} />
            <span>关联实验链</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {quest.parentQuestId && (
              <button
                type="button"
                className="lineage-link"
                style={{ color: "var(--ink-secondary)" }}
                onClick={() => navigate(questPath(quest.parentQuestId!))}
              >
                <span>
                  父单 <strong className="font-mono">{quest.parentQuestId}</strong>
                  {lineageQuests.parent ? ` · ${lineageQuests.parent.spec.title}` : ""}
                </span>
              </button>
            )}
            <div className="lineage-current">
              ↳ <span className="font-mono">{quest.id}</span>（当前）
            </div>
            {lineageQuests.children.map((child) => (
              <button
                key={child.id}
                type="button"
                className="lineage-link"
                style={{ paddingLeft: 12, color: "var(--crimson)" }}
                onClick={() => navigate(questPath(child.id))}
              >
                <span style={{ minWidth: 0 }}>
                  ↳ <strong className="font-mono">{child.id}</strong> · {child.spec.title}
                </span>
                <ArrowRight size={12} style={{ flexShrink: 0, marginTop: 3 }} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* === Modals === */}

      {/* Return Modal */}
      <Modal
        open={activeModal === "return"}
        onClose={() => setActiveModal(null)}
        title="报错退回委托人"
        subtitle="遇到代码、环境、OOM 或冒烟偏离时直接带日志退回，不要求冒险者排错。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !returnReason.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.returnQuest(quest.id, {
                      category: returnCategory,
                      phase: quest.phase ?? "smoking",
                      reason: returnReason.trim(),
                      logExcerpt: returnLog.trim() || undefined,
                      version: quest.version,
                    });
                    setReturnReason("");
                    setReturnLog("");
                  },
                  "已附日志退回给委托人",
                )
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
        onClose={() => setActiveModal(null)}
        wide
        title="提交实验结果"
        subtitle="填写交付链接并自查验收清单，正式提交后将通知委托人验收。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !submitUrl.trim() || !submitSummary.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    const hrs = Number(submitHours);
                    await api.submitQuest(quest.id, {
                      submission: {
                        deliverKind: submitKind,
                        artifactUrl: submitUrl.trim(),
                        summary: submitSummary.trim(),
                        actualCommit: submitCommit.trim() || quest.spec.commit,
                        gpuUsed: submitGpuUsed.trim() || `${quest.spec.gpu.count}×${quest.spec.gpu.type}`,
                        actualGpuHours: Number.isFinite(hrs) && hrs > 0 ? hrs : undefined,
                        acceptanceChecks: submitChecks,
                      },
                      version: quest.version,
                    });
                  },
                  "结果已正式提交，等待委托人验收",
                )
              }
            >
              {busy ? "提交中…" : "确认正式提交"}
            </button>
          </>
        }
      >
        <div style={{ display: "grid", gridTemplateColumns: "140px minmax(0, 1fr)", gap: 10, marginBottom: 12 }}>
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
                background: "var(--bg-parchment-tint)",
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
        onClose={() => setActiveModal(null)}
        title="确认验收并结案"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-pine"
              disabled={busy}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.reviewQuest(quest.id, {
                      decision: "accept",
                      note: acceptNote.trim() || undefined,
                      version: quest.version,
                    });
                  },
                  "委托已验收结案！",
                )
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
                background: "var(--bg-parchment-tint)",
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
        onClose={() => setActiveModal(null)}
        title="要求补充交付"
        subtitle="请明确指出缺失的文件或未满足的验收条目，委托将回到整理交付阶段。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !changesReason.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.reviewQuest(quest.id, {
                      decision: "request_changes",
                      reason: changesReason.trim(),
                      version: quest.version,
                    });
                    setChangesReason("");
                  },
                  "已通知冒险者补充交付",
                )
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

      {/* Release Modal (Zero Guilt!) */}
      <Modal
        open={activeModal === "release"}
        onClose={() => setActiveModal(null)}
        title="释放委托回板"
        subtitle="熟人互助零违约罚则；公司集群被抢占或腾不出卡时尽早释放即可，让其他同门接力。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !releaseReason.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.releaseQuest(quest.id, {
                      reason: releaseReason.trim(),
                      version: quest.version,
                    });
                    setReleaseReason("");
                  },
                  "委托已重新放回委托板",
                )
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

      {/* Pause Modal */}
      <Modal
        open={activeModal === "pause"}
        onClose={() => setActiveModal(null)}
        title="暂停当前委托"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !pauseReason.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.pauseQuest(quest.id, {
                      reason: pauseReason.trim(),
                      version: quest.version,
                    });
                    setPauseReason("");
                  },
                  "委托已标记暂停",
                )
              }
            >
              确认暂停
            </button>
          </>
        }
      >
        <label className="field-label" htmlFor="pause-reason">
          暂停原因
        </label>
        <input
          id="pause-reason"
          className="input"
          placeholder="如：中途发现指标趋势异常，先停卡等委托人确认"
          value={pauseReason}
          onChange={(e) => setPauseReason(e.target.value)}
        />
      </Modal>

      {/* Derive Follow-up Modal */}
      <Modal
        open={activeModal === "derive"}
        onClose={() => setActiveModal(null)}
        title="基于此单追加实验"
        subtitle={`自动继承 ${quest.id} 的仓库、环境、依赖与交付约定，创建一份新草稿。`}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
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
                  setActiveModal(null);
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
        onClose={() => setActiveModal(null)}
        title="婉拒此次指名"
        subtitle="将给委托人留下一条清晰说明，方便对方改挂开放委托或另寻同门。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !declineReason.trim()}
              onClick={() =>
                void runAction(
                  async () => {
                    await api.commentQuest(quest.id, {
                      body: `【婉拒指名】${declineReason.trim()}`,
                    });
                    setDeclineReason("");
                  },
                  "已留言告知委托人",
                )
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
        onClose={() => setActiveModal(null)}
        title={quest.state === "draft" ? "删除此草稿" : "撤下该委托"}
        subtitle={
          quest.state === "draft"
            ? "删除后该草稿将被永久移除，无法恢复。"
            : "撤下后委托将停止流转，释放关联的同门算力。"
        }
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setActiveModal(null)}>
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
                    setActiveModal(null);
                    await refreshQuests();
                    pushToast("success", `草稿 ${quest.id} 已删除`);
                    navigate("/");
                  } catch (err) {
                    const { message, next } = formatApiError(err);
                    pushToast("error", message, next);
                  } finally {
                    setBusy(false);
                  }
                  return;
                }
                await runAction(
                  async () => {
                    await api.cancelQuest(quest.id, {
                      reason: cancelReason.trim() || undefined,
                      version: quest.version,
                    });
                    setCancelReason("");
                  },
                  "委托已撤下",
                );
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
