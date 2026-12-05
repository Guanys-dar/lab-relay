import { useMemo, useState } from "react";
import {
  ArrowRight,
  Cpu,
  Eye,
  EyeOff,
  HardDrive,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  matchQuestToGpu,
  type GpuAvailabilityStatus,
  type GpuProfile,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { InkStamp, StatusGem, UserSealAvatar } from "../components/GuildSvg";
import {
  formatDiskGb,
  formatRelativeTime,
  GPU_STATUS_META,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";

const GPU_STATUSES: GpuAvailabilityStatus[] = [
  "idle_now",
  "idle_nights",
  "queued",
  "busy",
];

export function GpusPage() {
  const { user, gpus, myGpus, quests, refreshGpus, pushToast } = useApp();

  const [statusFilter, setStatusFilter] = useState<"all" | GpuAvailabilityStatus>("all");
  const [datasetQuery, setDatasetQuery] = useState("");
  const [busyGpuId, setBusyGpuId] = useState<string | null>(null);

  if (!user) return null;

  const openQuests = useMemo(
    () => quests.filter((q) => q.state === "open"),
    [quests],
  );

  const visibleCards = useMemo(() => {
    const q = datasetQuery.trim().toLowerCase();
    const statusRank: Record<GpuAvailabilityStatus, number> = {
      idle_now: 0,
      idle_nights: 1,
      queued: 2,
      busy: 3,
    };
    return gpus
      .filter((g) => g.visible || g.userId === user.id)
      .filter((g) => (statusFilter === "all" ? true : g.status === statusFilter))
      .filter((g) => {
        if (!q) return true;
        const hay = [
          g.ownerName || "",
          g.label || "",
          g.gpuModel,
          g.note || "",
          ...g.cachedDatasets,
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aMine = a.userId === user.id ? 0 : 1;
        const bMine = b.userId === user.id ? 0 : 1;
        if (aMine !== bMine) return aMine - bMine;
        return statusRank[a.status] - statusRank[b.status];
      });
  }, [gpus, user.id, statusFilter, datasetQuery]);

  const handlePatchMyGpu = async (
    gpu: GpuProfile,
    patch: { status?: GpuAvailabilityStatus; visible?: boolean },
    successMsg: string,
    detail?: string,
  ) => {
    setBusyGpuId(gpu.id);
    try {
      await api.patchGpu(gpu.id, patch);
      await refreshGpus();
      pushToast("success", successMsg, detail);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setBusyGpuId(null);
    }
  };

  return (
    <main className="page-shell">
      {/* Carved Wooden Gilded Header Plaque */}
      <div className="board-wood-plaque" style={{ marginBottom: 16 }}>
        <span className="plaque-stud tl" aria-hidden="true" />
        <span className="plaque-stud tr" aria-hidden="true" />
        <span className="plaque-stud bl" aria-hidden="true" />
        <span className="plaque-stud br" aria-hidden="true" />
        <div className="plaque-title-group">
          <h1 className="plaque-title">协会空闲算力看板</h1>
          <span className="plaque-sub">
            查看成员机器实时忙闲状态与本地缓存数据集；自己的机器可直接一键切换忙闲与公开范围
          </span>
        </div>

        <button
          type="button"
          className="btn btn-brass btn-sm"
          onClick={() => navigate("/agent")}
        >
          <Sparkles size={13} />
          <span>接入 Agent 上报显卡</span>
        </button>
      </div>

      {/* Compact Banner when Viewer Has No GPU Profile Yet */}
      {myGpus.length === 0 && (
        <div
          className="parchment-sheet"
          style={{
            padding: "13px 16px",
            marginBottom: 16,
            borderLeft: "4px solid var(--brass)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div style={{ fontSize: 13.5, color: "var(--ink-primary)", lineHeight: 1.55 }}>
            有空闲显卡？在有卡的机器上让 Agent 调用{" "}
            <code className="font-mono">relay_gpu</code>{" "}
            自动上报配置与本地数据集，无需手填表单。
          </div>
          <button
            type="button"
            className="btn btn-brass-outline btn-sm"
            onClick={() => navigate("/agent")}
          >
            <span>去接入 Agent</span>
            <ArrowRight size={13} />
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div
        className="parchment-sheet"
        style={{
          padding: "10px 14px",
          marginBottom: 18,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div className="filter-tabs" role="tablist" aria-label="按算力状态筛选">
          {(
            [
              ["all", "全部"],
              ["idle_now", "此刻空闲"],
              ["idle_nights", "夜间常空"],
              ["queued", "需排队"],
              ["busy", "暂忙"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={statusFilter === key}
              className={`filter-tab ${statusFilter === key ? "active" : ""}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="search-box gpus-search-box">
          <Search size={13} className="search-icon" />
          <input
            type="search"
            placeholder="搜数据集或显卡（如 ImageNet）"
            value={datasetQuery}
            onChange={(e) => setDatasetQuery(e.target.value)}
            aria-label="按数据集或显卡筛选算力"
          />
          {datasetQuery && (
            <button
              type="button"
              className="search-clear"
              onClick={() => setDatasetQuery("")}
              aria-label="清空筛选"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Full-Width Balanced GPU Cards Grid */}
      {visibleCards.length === 0 ? (
        <div
          className="parchment-sheet"
          style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-muted)" }}
        >
          <Cpu size={24} style={{ marginBottom: 8, opacity: 0.6 }} />
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-primary)" }}>
            暂无符合条件的算力档案
          </div>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            在有卡机器上让 Agent 调用 <code className="font-mono">relay_gpu</code> 即可自动出现在看板上。
          </p>
        </div>
      ) : (
        <section className="gpus-cards-grid" aria-label="成员算力列表">
          {visibleCards.map((gpu) => {
            const meta = GPU_STATUS_META[gpu.status];
            const ownerName = gpu.ownerName || "同门";
            const isMine = gpu.userId === user.id;
            const isBusy = busyGpuId === gpu.id;
            const matchedQuests = openQuests
              .filter((q) => q.ownerId !== gpu.userId)
              .map((q) => ({ quest: q, match: matchQuestToGpu(q, gpu) }))
              .filter(({ match }) => match.hardwareFit)
              .sort((a, b) => b.match.score - a.match.score);

            return (
              <article
                key={gpu.id}
                className="parchment-sheet gpu-card"
                style={isMine ? { borderTop: "3px solid var(--brass)" } : undefined}
              >
                {/* Card Head */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                    <UserSealAvatar displayName={ownerName} seed={gpu.userId} size={36} />
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 16, color: "var(--ink-primary)" }}>
                          {ownerName}
                        </strong>
                        {isMine && <span className="pill pill-brass">我的机器</span>}
                        {gpu.label && <span className="pill pill-muted">{gpu.label}</span>}
                        {!gpu.visible && <span className="pill pill-ochre">已隐藏</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                        {gpu.updatedVia === "agent"
                          ? `Agent 同步于 ${formatRelativeTime(gpu.updatedAt)}`
                          : `${formatRelativeTime(gpu.updatedAt)}更新`}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`pill pill-round pill-${meta.tone}`}
                    style={{ height: 27, padding: "0 11px", fontSize: 12.5, fontWeight: 600, gap: 6 }}
                  >
                    <StatusGem status={gpu.status} />
                    <span>{meta.label}</span>
                  </span>
                </div>

                {/* Inline 1-Click Controls for Viewer's Own GPU Card */}
                {isMine && (
                  <div className="gpu-own-controls">
                    <div className="gpu-status-pills" role="group" aria-label="一键切换算力忙闲">
                      {GPU_STATUSES.map((st) => {
                        const stMeta = GPU_STATUS_META[st];
                        const active = gpu.status === st;
                        return (
                          <button
                            key={st}
                            type="button"
                            disabled={isBusy}
                            aria-pressed={active}
                            className={`btn btn-xs ${active ? "btn-primary" : "btn-secondary"}`}
                            onClick={() => {
                              if (active) return;
                              void handlePatchMyGpu(
                                gpu,
                                { status: st },
                                `已切换为「${stMeta.label}」`,
                                st === "idle_now" ? "空闲状态已实时同步给协会成员" : undefined,
                              );
                            }}
                          >
                            {stMeta.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      className={`btn btn-xs ${gpu.visible ? "btn-brass-outline" : "btn-secondary"}`}
                      onClick={() =>
                        void handlePatchMyGpu(
                          gpu,
                          { visible: !gpu.visible },
                          gpu.visible ? "已设为仅自己可见（隐藏）" : "已设为对协会成员公开",
                        )
                      }
                      title="切换该机器是否在协会看板对其他成员可见"
                    >
                      {gpu.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                      <span>{gpu.visible ? "公开" : "隐藏"}</span>
                    </button>
                  </div>
                )}

                {/* 3-metric Hardware Strip */}
                <div className="gpu-spec-strip">
                  <div>
                    <div className="ledger-label">显卡配置</div>
                    <div className="metric-main">
                      {gpu.gpuModel} <span className="nowrap">×{gpu.gpuCount}</span>
                    </div>
                  </div>
                  <div>
                    <div className="ledger-label">单卡显存</div>
                    <div className="metric-main">
                      <span className="nowrap">{gpu.vramGb} GB</span>
                    </div>
                  </div>
                  <div>
                    <div className="ledger-label">空余磁盘</div>
                    <div className="metric-main">
                      <span className="nowrap">{formatDiskGb(gpu.freeDiskGb)}</span>
                    </div>
                  </div>
                </div>

                {/* Usage / Queue Note */}
                {gpu.note && (
                  <p
                    style={{
                      margin: "0 0 12px",
                      fontSize: 13,
                      color: "var(--ink-secondary)",
                      lineHeight: 1.55,
                      paddingLeft: 10,
                      borderLeft: "2px solid var(--brass-border)",
                    }}
                  >
                    {gpu.note}
                  </p>
                )}

                {/* Cached Public Datasets */}
                <div style={{ marginBottom: 12 }}>
                  <div
                    className="ledger-label"
                    style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 6 }}
                  >
                    <HardDrive size={12} color="var(--pine)" />
                    <span>本地已有数据集（免下载）</span>
                  </div>
                  {gpu.cachedDatasets.length > 0 ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {gpu.cachedDatasets.map((ds) => (
                        <button
                          key={ds}
                          type="button"
                          className="supply-tag supply-tag-btn"
                          title={`按 ${ds} 筛选`}
                          onClick={() => setDatasetQuery(ds)}
                        >
                          {ds}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      暂未上报本地缓存数据集
                    </div>
                  )}
                </div>

                {/* Matched Open Quests Footer */}
                <div
                  style={{
                    borderTop: "1px dashed var(--border-default)",
                    paddingTop: 11,
                  }}
                >
                  <div className="ledger-label" style={{ marginBottom: 6 }}>
                    可匹配的待接委托（{matchedQuests.length}）
                  </div>
                  {matchedQuests.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      当前暂无匹配的待接委托
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {matchedQuests.slice(0, 3).map(({ quest, match }) => (
                        <button
                          key={quest.id}
                          type="button"
                          onClick={() => navigate(questPath(quest.id))}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "7px 10px",
                            borderRadius: 3,
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-parchment-tint)",
                            textAlign: "left",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              {quest.id}
                            </span>
                            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                              {quest.spec.title}
                            </span>
                            {match.datasetCache.cachedHits.length > 0 && (
                              <InkStamp label={`${match.datasetCache.cachedHits[0]} 本地已有`} showIcon={false} />
                            )}
                          </div>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              fontSize: 12,
                              color: "var(--crimson)",
                              flexShrink: 0,
                            }}
                          >
                            <span>查看</span>
                            <ArrowRight size={12} />
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
