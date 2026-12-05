import { HardDrive, Layers } from "lucide-react";
import type { GpuProfile, Quest, User } from "../../shared";
import {
  CLAIM_PLAN_LABELS,
  evaluateViewerQuestMatch,
  formatDatasetLedgerSummary,
  formatDeadline,
  formatGpuHours,
  formatRelativeTime,
  getTurnInfo,
  PHASE_LABELS,
  RETURN_CATEGORY_LABELS,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";
import { BrassPin, WaxSeal } from "./GuildSvg";

export function NoticeCard({
  quest,
  viewer,
  users,
  myGpus,
  allGpus,
}: {
  quest: Quest;
  viewer: User;
  users: User[];
  myGpus: GpuProfile[];
  allGpus: GpuProfile[];
}) {
  const turn = getTurnInfo(quest, viewer.id);
  const match = evaluateViewerQuestMatch(quest, myGpus, allGpus);
  const deadline = formatDeadline(quest.spec.deadline);
  const datasetSummary = formatDatasetLedgerSummary(quest);

  const isDirected = quest.spec.mode === "directed";
  const targetUser = isDirected
    ? users.find((u) => u.id === quest.spec.targetUserId)
    : null;
  const reusesEnv = Boolean(quest.reusesEnvFrom || quest.parentQuestId);
  const cacheHitCount = match.bestMatch?.datasetCache.cachedHits.length ?? 0;
  const allPublicCached = Boolean(match.bestMatch?.datasetCache.allPublicCached);
  const hasPeerCache = cacheHitCount === 0 && match.peerCachedOwners.length > 0;

  const isReturned = quest.state === "claimed" && quest.flags.includes("returned");
  const isPaused = quest.state === "claimed" && quest.flags.includes("paused");
  const isNormalClaimed = quest.state === "claimed" && !isReturned && !isPaused;
  const viewerCanTakeOpen =
    quest.state === "open" &&
    quest.ownerId !== viewer.id &&
    Boolean(match.bestMatch?.hardwareFit) &&
    (!isDirected || quest.spec.targetUserId === viewer.id);

  // Compact human effort snippet without clutter
  const shortEffort = quest.spec.gpu.humanEffort
    ? quest.spec.gpu.humanEffort.replace(/（.*?）/g, "").replace(/\(.*?\)/g, "").trim()
    : "";

  return (
    <article
      className={`notice-card ${turn.isTurn ? "is-turn" : ""}`}
      role="link"
      tabIndex={0}
      onClick={() => navigate(questPath(quest.id))}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          navigate(questPath(quest.id));
        }
      }}
    >
      <BrassPin className="notice-card-pin" />

      {/* Zone 1: ID + High-Signal Badges + Turn Tag */}
      <div className="notice-zone-1">
        <div className="notice-meta-left">
          <span className="notice-id">{quest.id}</span>
          {isDirected && (
            <span
              className="pill pill-slate"
              title={targetUser ? `指名给 ${targetUser.displayName}` : "指名委托"}
            >
              指名
            </span>
          )}
          {reusesEnv && (
            <span
              className="pill pill-brass"
              title={`复用 ${quest.reusesEnvFrom ?? quest.parentQuestId} 环境`}
            >
              <Layers size={11} />
              <span>复用环境</span>
            </span>
          )}
          {cacheHitCount > 0 ? (
            <span className="pill pill-pine">
              <HardDrive size={11} />
              <span>{allPublicCached ? "数据免下载" : "本地已有数据"}</span>
            </span>
          ) : hasPeerCache ? (
            <span
              className="pill pill-muted"
              title={`${match.peerCachedOwners.join("、")} 本地已有缓存`}
            >
              圈内已有缓存
            </span>
          ) : null}
        </div>
        {turn.isTurn && <span className="pill pill-crimson-solid">轮到你</span>}
      </div>

      {/* Zone 2: Serif Title & 2-line Goal */}
      <h3 className="notice-title">{quest.spec.title}</h3>
      <p className="notice-goal">{quest.spec.goal}</p>

      {/* Zone 3: 2x2 Zero-Truncation Spec Ledger */}
      <div className="notice-ledger">
        <div className="notice-ledger-cell">
          <div className="ledger-label">算力需求</div>
          <div className="ledger-value">
            {quest.spec.gpu.type}{" "}
            <span className="nowrap">×{quest.spec.gpu.count}</span>
          </div>
        </div>

        <div className="notice-ledger-cell">
          <div className="ledger-label">预估卡时 / 续跑</div>
          <div className="ledger-value">
            <span className="nowrap">{formatGpuHours(quest)}</span>
            <span className={`ledger-inline-tag ${quest.spec.gpu.resumable ? "pine" : "muted"}`}>
              {quest.spec.gpu.resumable ? "可续跑" : "单次跑完"}
            </span>
          </div>
        </div>

        <div className="notice-ledger-cell">
          <div className="ledger-label">数据体量</div>
          <div className="ledger-value">
            <span>{datasetSummary.primary}</span>
            {datasetSummary.sizeText && (
              <>
                {" · "}
                <span className="nowrap">{datasetSummary.sizeText}</span>
              </>
            )}
            {cacheHitCount > 0 && (
              <span
                className="nowrap"
                style={{
                  color: "var(--pine)",
                  fontFamily: "var(--font-sans)",
                  fontSize: 11.5,
                  marginLeft: 5,
                }}
              >
                ● 已缓存
              </span>
            )}
          </div>
        </div>

        <div className="notice-ledger-cell">
          <div className="ledger-label">期限 / 人工投入</div>
          <div className="ledger-value">
            <span
              className="nowrap"
              style={
                deadline.urgent && quest.state !== "done" && quest.state !== "cancelled"
                  ? { color: "var(--crimson)" }
                  : undefined
              }
            >
              {deadline.label}
            </span>
            {shortEffort && (
              <span
                style={{
                  fontFamily: "var(--font-sans)",
                  fontWeight: 400,
                  fontSize: 12,
                  color: "var(--ink-secondary)",
                }}
              >
                {" · "}
                <span className="nowrap">{shortEffort}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Zone 4: Conditional 1-line Dynamic Strip */}
      {isNormalClaimed && (
        <div className="notice-zone-4">
          <div className="progress-strip">
            <div className="progress-track">
              <div
                className={`progress-fill ${quest.progress?.percent === undefined ? "indeterminate" : ""}`}
                style={
                  quest.progress?.percent !== undefined
                    ? { width: `${Math.max(4, Math.min(100, quest.progress.percent))}%` }
                    : undefined
                }
              />
            </div>
            <div style={{ fontSize: 11.5, color: "var(--teal-wax)", lineHeight: 1.35 }}>
              <strong>{quest.phase ? PHASE_LABELS[quest.phase] : "进行中"}</strong>
              {quest.progress?.percent !== undefined && (
                <span className="font-mono nowrap"> · {quest.progress.percent}%</span>
              )}
              {quest.progress?.step
                ? ` · ${quest.progress.step}`
                : quest.progress?.note
                  ? ` · ${quest.progress.note}`
                  : quest.claimPlan
                    ? ` · ${CLAIM_PLAN_LABELS[quest.claimPlan].label}`
                    : ""}
            </div>
          </div>
        </div>
      )}

      {isReturned && (
        <div className="notice-zone-4">
          <div
            style={{
              background: "var(--crimson-soft)",
              border: "1px solid var(--crimson-border)",
              borderRadius: 3,
              padding: "4px 8px",
              fontSize: 11.5,
              color: "var(--crimson)",
              lineHeight: 1.35,
            }}
          >
            已退回：{quest.returnInfo ? RETURN_CATEGORY_LABELS[quest.returnInfo.category] : "运行异常"}
            ，待委托人修复
          </div>
        </div>
      )}

      {isPaused && (
        <div className="notice-zone-4">
          <div
            style={{
              background: "var(--ochre-soft)",
              border: "1px solid var(--ochre-border)",
              borderRadius: 3,
              padding: "4px 8px",
              fontSize: 11.5,
              color: "var(--ochre)",
              lineHeight: 1.35,
            }}
          >
            已暂停运行，等待委托人决定继续或撤下
          </div>
        </div>
      )}

      {viewerCanTakeOpen && match.bestGpu && (
        <div className="notice-zone-4">
          <div style={{ fontSize: 11.5, color: "var(--pine)", fontWeight: 500, lineHeight: 1.35 }}>
            ✓ 你的{" "}
            <span className="font-mono nowrap">
              {match.bestGpu.gpuCount}×{match.bestGpu.gpuModel}
            </span>{" "}
            可直接接取
          </div>
        </div>
      )}

      {/* Zone 5: Publisher / Assignee + Organic Wax Seal */}
      <div className="notice-zone-5">
        <div className="notice-people">
          <div>
            委托人 <strong>{quest.ownerName || "同门"}</strong>
          </div>
          <div style={{ color: "var(--ink-muted)", fontSize: 12 }}>
            {quest.assigneeName ? (
              <>
                冒险者 <strong style={{ color: "var(--ink-secondary)" }}>{quest.assigneeName}</strong>
                {quest.claimPlan && quest.state === "claimed"
                  ? ` · ${CLAIM_PLAN_LABELS[quest.claimPlan].label}`
                  : ""}
              </>
            ) : isDirected ? (
              <>指名给 {targetUser?.displayName || quest.spec.targetUserId}</>
            ) : quest.state === "open" && match.matchedPeerCount > 0 ? (
              <>开放委托 · {match.matchedPeerCount} 位同门配置匹配</>
            ) : quest.state === "draft" ? (
              <>草稿 · {formatRelativeTime(quest.updatedAt)}保存</>
            ) : (
              <>{formatRelativeTime(quest.publishedAt || quest.createdAt)}发布</>
            )}
          </div>
        </div>
        <div className="notice-seal-wrap">
          <WaxSeal
            state={quest.state}
            flags={quest.flags}
            phase={quest.phase}
            size="sm"
          />
        </div>
      </div>
    </article>
  );
}
