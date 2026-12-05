import { useMemo, useState } from "react";
import { ArrowRight, Check, Cpu, Plus, Search, X } from "lucide-react";
import { matchQuestToGpu } from "../../shared";
import { useApp } from "../context/AppContext";
import { NoticeCard } from "../components/NoticeCard";
import { UserSealAvatar } from "../components/GuildSvg";
import { formatDiskGb, GPU_STATUS_META } from "../lib/format";
import { navigate, questPath } from "../lib/router";

type BoardFilter =
  | "all"
  | "open"
  | "claimed"
  | "reviewing"
  | "done"
  | "owned"
  | "assigned";

export function BoardPage() {
  const { user, users, quests, gpus, myGpus, actionRequiredQuests, dataLoading } = useApp();
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [fitMyGpu, setFitMyGpu] = useState(false);
  const [showNoGpuTip, setShowNoGpuTip] = useState(false);
  const [search, setSearch] = useState("");

  if (!user) return null;

  const counts = useMemo(() => {
    let open = 0;
    let claimed = 0;
    let reviewing = 0;
    let done = 0;
    for (const q of quests) {
      if (q.state === "open") open += 1;
      else if (q.state === "claimed") claimed += 1;
      else if (q.state === "reviewing") reviewing += 1;
      else if (q.state === "done") done += 1;
    }
    return { open, claimed, reviewing, done };
  }, [quests]);

  const eligibleQuestIds = useMemo(() => {
    const ids = new Set<string>();
    if (myGpus.length === 0) return ids;
    for (const q of quests) {
      if (q.state !== "open" || q.ownerId === user.id) continue;
      if (q.spec.mode === "directed" && q.spec.targetUserId && q.spec.targetUserId !== user.id) {
        continue;
      }
      const fits = myGpus.some((gpu) => matchQuestToGpu(q, gpu).compatible);
      if (fits) ids.add(q.id);
    }
    return ids;
  }, [quests, myGpus, user.id]);

  const filteredQuests = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    return quests
      .filter((quest) => {
        if (fitMyGpu && !eligibleQuestIds.has(quest.id)) {
          return false;
        }
        if (filter === "open" && quest.state !== "open") return false;
        if (filter === "claimed" && quest.state !== "claimed") return false;
        if (filter === "reviewing" && quest.state !== "reviewing") return false;
        if (filter === "done" && quest.state !== "done") return false;
        if (filter === "owned" && quest.ownerId !== user.id) return false;
        if (filter === "assigned" && quest.assigneeId !== user.id) return false;

        if (qLower) {
          const hay = [
            quest.id,
            quest.spec.title,
            quest.spec.goal,
            quest.spec.gpu.type,
            quest.ownerName || "",
            quest.assigneeName || "",
            ...quest.spec.inputs.map((d) => `${d.id} ${d.name || ""}`),
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        // Prioritize active/actionable states subtly, then newest update
        const order: Record<string, number> = {
          reviewing: 1,
          claimed: 2,
          open: 3,
          draft: 4,
          done: 5,
          cancelled: 6,
        };
        const diff = (order[a.state] ?? 9) - (order[b.state] ?? 9);
        if (diff !== 0) return diff;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [quests, filter, fitMyGpu, eligibleQuestIds, search, user.id]);

  const visibleGpus = useMemo(() => {
    const statusRank = { idle_now: 0, idle_nights: 1, queued: 2, busy: 3 };
    return gpus
      .filter((g) => g.visible)
      .sort((a, b) => statusRank[a.status] - statusRank[b.status])
      .slice(0, 4);
  }, [gpus]);

  const handleToggleFit = () => {
    if (myGpus.length === 0) {
      setShowNoGpuTip((v) => !v);
      return;
    }
    setFitMyGpu((v) => !v);
    setShowNoGpuTip(false);
  };

  return (
    <main className="page-shell">
      {/* Mobile / Tablet compact Turn Banner above the Oak Board */}
      {actionRequiredQuests.length > 0 && (
        <section className="mobile-turn-banner">
          <div className="parchment-sheet counter-card accent-crimson">
            <div className="counter-head">
              <h2 className="counter-title">轮到你处理</h2>
              <span className="pill pill-crimson-solid">{actionRequiredQuests.length}</span>
            </div>
            <div className="turn-list">
              {actionRequiredQuests.slice(0, 3).map(({ quest, reason }) => (
                <button
                  key={quest.id}
                  type="button"
                  className="turn-item"
                  onClick={() => navigate(questPath(quest.id))}
                >
                  <div className="turn-item-title">
                    <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginRight: 6 }}>
                      {quest.id}
                    </span>
                    {quest.spec.title}
                  </div>
                  <div className="turn-item-reason">{reason}</div>
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      <div className="board-layout">
        {/* Left: Framed Natural Oak Quest Board */}
        <section className="guild-board-frame" aria-label="委托板">
          <div className="guild-board-surface">
            {/* Compact 2-row Header */}
            <div className="board-header-row">
              <div className="board-title-group">
                <h1 className="board-title">委托板</h1>
                <span className="board-subtitle">
                  调通的实验贴在这里，有闲卡的同门接走跑完。
                </span>
              </div>
              <div className="board-counts">
                <button
                  type="button"
                  className="board-count-btn"
                  onClick={() => setFilter("open")}
                >
                  <span>待接</span>
                  <span className="board-count-num">{counts.open}</span>
                </button>
                <span style={{ color: "rgba(92, 62, 32, 0.35)" }}>·</span>
                <button
                  type="button"
                  className="board-count-btn"
                  onClick={() => setFilter("claimed")}
                >
                  <span>进行</span>
                  <span className="board-count-num">{counts.claimed}</span>
                </button>
                <span style={{ color: "rgba(92, 62, 32, 0.35)" }}>·</span>
                <button
                  type="button"
                  className="board-count-btn"
                  onClick={() => setFilter("reviewing")}
                >
                  <span>待验</span>
                  <span className="board-count-num">{counts.reviewing}</span>
                </button>
                <span style={{ color: "rgba(92, 62, 32, 0.35)" }}>·</span>
                <button
                  type="button"
                  className="board-count-btn"
                  onClick={() => setFilter("done")}
                >
                  <span>结案</span>
                  <span className="board-count-num">{counts.done}</span>
                </button>
              </div>
            </div>

            {/* Parchment Filter Bar */}
            <div className="board-filter-bar">
              <div className="filter-tabs" role="tablist" aria-label="按状态筛选委托">
                {(
                  [
                    ["all", "全部"],
                    ["open", "待接取"],
                    ["claimed", "进行中"],
                    ["reviewing", "待验收"],
                    ["done", "已结案"],
                    ["owned", "我发布的"],
                    ["assigned", "我接取的"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={filter === key}
                    className={`filter-tab ${filter === key ? "active" : ""}`}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="filter-controls">
                <div className="fit-toggle-wrap">
                  <button
                    type="button"
                    className={`fit-toggle ${fitMyGpu ? "active" : ""}`}
                    onClick={handleToggleFit}
                    aria-pressed={fitMyGpu}
                  >
                    {fitMyGpu ? <Check size={13} /> : <Cpu size={13} />}
                    <span>只看我机器能接的</span>
                    {myGpus.length > 0 && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: 11.5,
                          padding: "0 5px",
                          borderRadius: 99,
                          background: fitMyGpu ? "rgba(36,102,75,0.14)" : "var(--bg-parchment-tint)",
                        }}
                      >
                        可接 {eligibleQuestIds.size}
                      </span>
                    )}
                  </button>

                  {showNoGpuTip && myGpus.length === 0 && (
                    <div className="fit-popover">
                      <div style={{ marginBottom: 8, lineHeight: 1.5 }}>
                        先登记你的空闲显卡与本地数据集，即可自动筛出能直接跑的委托。
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => setShowNoGpuTip(false)}
                        >
                          稍后
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          onClick={() => navigate("/gpus#my-gpu")}
                        >
                          <span>去登记显卡</span>
                          <ArrowRight size={12} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="search-box">
                  <Search size={13} className="search-icon" />
                  <input
                    type="search"
                    placeholder="搜标题、数据集、单号…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="搜索委托"
                  />
                  {search && (
                    <button
                      type="button"
                      className="search-clear"
                      onClick={() => setSearch("")}
                      aria-label="清空搜索"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Notice Cards Grid */}
            {dataLoading && quests.length === 0 ? (
              <div
                className="parchment-sheet"
                style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-muted)" }}
              >
                正在从协会账本加载委托…
              </div>
            ) : filteredQuests.length === 0 ? (
              <div
                className="parchment-sheet"
                style={{ padding: "44px 24px", textAlign: "center" }}
              >
                <div
                  className="font-serif"
                  style={{ fontSize: 17, fontWeight: 700, color: "var(--ink-primary)" }}
                >
                  {quests.length === 0
                    ? "委托板上还没有张贴任何实验"
                    : "当前筛选条件下暂无匹配的委托"}
                </div>
                <p style={{ margin: "8px 0 16px", fontSize: 13, color: "var(--ink-muted)" }}>
                  {fitMyGpu
                    ? "可以关闭「只看我机器能接的」查看全部委托，或更新你的空余磁盘与显卡配置。"
                    : "把已经本地调通并过冒烟的实验贴上板子，让有闲卡的同门帮你跑完。"}
                </p>
                <div style={{ display: "inline-flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
                  {(filter !== "all" || fitMyGpu || search) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setFilter("all");
                        setFitMyGpu(false);
                        setSearch("");
                      }}
                    >
                      重置筛选
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => navigate("/new")}
                  >
                    <Plus size={14} />
                    <span>发布新委托</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="notice-grid">
                {filteredQuests.map((quest) => (
                  <NoticeCard
                    key={quest.id}
                    quest={quest}
                    viewer={user}
                    users={users}
                    myGpus={myGpus}
                    allGpus={gpus}
                  />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right: Quiet Sticky Counter */}
        <aside className="board-sidebar">
          {/* Card 1: Your Turn */}
          <div className="parchment-sheet counter-card accent-crimson turn-counter-desktop">
            <div className="counter-head">
              <h2 className="counter-title">轮到你处理</h2>
              {actionRequiredQuests.length > 0 && (
                <span className="pill pill-crimson-solid">{actionRequiredQuests.length}</span>
              )}
            </div>
            {actionRequiredQuests.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--ink-muted)", lineHeight: 1.55 }}>
                当前没有需要你立刻处理的委托。
              </p>
            ) : (
              <div className="turn-list">
                {actionRequiredQuests.map(({ quest, reason }) => (
                  <button
                    key={quest.id}
                    type="button"
                    className="turn-item"
                    onClick={() => navigate(questPath(quest.id))}
                  >
                    <div className="turn-item-title">
                      <span
                        className="font-mono"
                        style={{ fontSize: 11, color: "var(--ink-muted)", marginRight: 6 }}
                      >
                        {quest.id}
                      </span>
                      {quest.spec.title}
                    </div>
                    <div className="turn-item-reason">{reason}</div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Card 2: Idle GPU Glance */}
          <div className="parchment-sheet counter-card accent-brass">
            <div className="counter-head">
              <h2 className="counter-title">空闲算力速览</h2>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ color: "var(--brass-dark)", padding: "0 4px" }}
                onClick={() => navigate("/gpus")}
              >
                <span>全部算力</span>
                <ArrowRight size={12} />
              </button>
            </div>

            {visibleGpus.length === 0 ? (
              <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--ink-muted)" }}>
                圈内暂未公开空闲显卡档案。
              </p>
            ) : (
              <div>
                {visibleGpus.map((gpu) => {
                  const meta = GPU_STATUS_META[gpu.status];
                  const ownerLabel = gpu.ownerName || "同门";
                  return (
                    <div key={gpu.id} className="gpu-mini-row">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <UserSealAvatar displayName={ownerLabel} seed={gpu.userId} size={22} />
                          <strong
                            style={{
                              fontSize: 13,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {ownerLabel}
                          </strong>
                        </div>
                        <span className={`pill pill-round pill-${meta.tone}`}>
                          <span>{meta.icon}</span>
                          <span>{meta.short}</span>
                        </span>
                      </div>
                      <div
                        className="font-mono"
                        style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 5 }}
                      >
                        <span>{gpu.gpuModel}</span>{" "}
                        <span className="nowrap">×{gpu.gpuCount}</span>
                        {" · 空余 "}
                        <span className="nowrap">{formatDiskGb(gpu.freeDiskGb)}</span>
                      </div>
                      {gpu.cachedDatasets.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 4,
                            marginTop: 6,
                          }}
                        >
                          {gpu.cachedDatasets.slice(0, 3).map((ds) => (
                            <span
                              key={ds}
                              className="pill pill-pine font-mono"
                              style={{ height: 19, fontSize: 11, padding: "0 6px" }}
                            >
                              {ds}
                            </span>
                          ))}
                          {gpu.cachedDatasets.length > 3 && (
                            <span
                              className="pill pill-muted font-mono"
                              style={{ height: 19, fontSize: 11, padding: "0 6px" }}
                            >
                              +{gpu.cachedDatasets.length - 3}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }}>
              <button
                type="button"
                className="btn btn-brass-outline btn-sm btn-block"
                onClick={() => navigate("/gpus#my-gpu")}
              >
                <Cpu size={13} />
                <span>{myGpus.length > 0 ? "更新我的空闲状态" : "登记我的显卡与缓存"}</span>
              </button>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
