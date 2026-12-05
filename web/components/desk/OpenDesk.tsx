import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import {
  matchQuestToGpu,
  type ClaimPlan,
  type GpuProfile,
  type Quest,
  type User,
} from "../../../shared";
import { api } from "../../api";
import { CLAIM_PLAN_LABELS, formatRelativeTime } from "../../lib/format";
import { navigate } from "../../lib/router";
import { AgentHintPill } from "../AgentHintPill";
import type { DeskModalKind, RunDeskAction } from "./types";

export function OpenDesk({
  quest,
  isOwner,
  isDirected,
  isDirectedToViewer,
  targetUser,
  myGpus,
  allGpus,
  busy,
  runAction,
  onOpenModal,
}: {
  quest: Quest;
  isOwner: boolean;
  isDirected: boolean;
  isDirectedToViewer: boolean;
  targetUser: User | null;
  myGpus: GpuProfile[];
  allGpus: GpuProfile[];
  busy: boolean;
  runAction: RunDeskAction;
  onOpenModal: (m: DeskModalKind) => void;
}) {
  const [selectedGpuId, setSelectedGpuId] = useState<string>(myGpus[0]?.id ?? "");
  const [claimPlan, setClaimPlan] = useState<ClaimPlan>("immediate");
  const [claimNote, setClaimNote] = useState("");
  const [showPrecheckDetail, setShowPrecheckDetail] = useState(false);

  useEffect(() => {
    if (!selectedGpuId && myGpus[0]) {
      setSelectedGpuId(myGpus[0].id);
    }
  }, [myGpus, selectedGpuId]);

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

  if (isOwner) {
    return (
      <div className="parchment-sheet desk-card">
        <h2 className="desk-title">等待同门接取</h2>
        <p className="desk-sub">委托已张贴上榜，硬件匹配的同门会看到本地缓存与可接提示。</p>

        <div
          style={{
            background: "rgba(245, 236, 216, 0.72)",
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
            onClick={() => onOpenModal("cancel")}
          >
            撤下委托
          </button>
        </div>

        <AgentHintPill
          label="让 Agent 查询状态"
          prompt={`对你的 Agent 说：用 relay_status 查看委托 ${quest.id} 的最新接取与预检状态`}
        />
      </div>
    );
  }

  if (isDirected && !isDirectedToViewer) return null;

  return (
    <div className={`parchment-sheet desk-card ${isDirectedToViewer ? "turn-border" : ""}`}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h2 className="desk-title">{isDirectedToViewer ? "指名给你的委托" : "可以接取"}</h2>
        {isDirectedToViewer && <span className="pill pill-crimson-solid">轮到你</span>}
      </div>
      <p className="desk-sub">核对机器与数据集条件后，选个大致启动时机即可揭榜。</p>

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
          <div className={`match-cell ${gpuMatch.datasetCache.cachedHits.length > 0 ? "ok" : ""}`}>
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
              quest.latestPrecheck ? (quest.latestPrecheck.passed ? "ok" : "fail") : ""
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
                : "可先让 Agent 预检"}
            </div>
          </div>
        </div>
      ) : (
        <div className="alert-bar alert-brass" style={{ marginBottom: 12, fontSize: 12.5 }}>
          <span>
            尚未登记算力档案，仍可直接接取，或先{" "}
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
                background: "rgba(245, 236, 216, 0.72)",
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
              {CLAIM_PLAN_LABELS[planKey]}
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
          void runAction(async () => {
            await api.claimQuest(quest.id, {
              gpuProfileId: selectedGpu?.id,
              plan: claimPlan,
              note: claimNote.trim() || undefined,
              version: quest.version,
            });
          }, "已接取该委托，私有依赖与完整命令已解锁")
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
          onClick={() => onOpenModal("decline")}
        >
          机器暂忙，婉拒此次指名
        </button>
      )}

      <AgentHintPill
        label="让 Agent 先做只读自查"
        prompt={`对你的 Agent 说：用 relay_report(kind="precheck") 预检 ${quest.id}，核对显卡、磁盘与本地数据集缓存`}
      />
    </div>
  );
}
