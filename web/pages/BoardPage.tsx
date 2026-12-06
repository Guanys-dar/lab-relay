import { useMemo, useState } from "react";
import { ArrowRight, Check, Cpu, Feather, FileEdit, Search, Sparkles, X } from "lucide-react";
import { matchQuestToGpu } from "../../shared";
import { useApp } from "../context/AppContext";
import { Modal } from "../components/Modal";
import { NoticeCard } from "../components/NoticeCard";
import {
  BrassCornerBracket,
  BrassPin,
  StatusGem,
  UserSealAvatar,
} from "../components/GuildSvg";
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
  const [postModalOpen, setPostModalOpen] = useState(false);
  const [search, setSearch] = useState("");

  if (!user) return null;

  const myDrafts = useMemo(
    () =>
      quests
        .filter((q) => q.state === "draft" && q.ownerId === user.id)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [quests, user.id],
  );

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
      {/* Mobile / Tablet compact Steward's Memo Slip above the Oak Board */}
      {actionRequiredQuests.length > 0 && (
        <section className="mobile-turn-banner">
          <div className="parchment-sheet steward-slip">
            <BrassPin className="steward-slip-pin" size={22} variant="crimson" />
            <div className="counter-head">
              <div>
                <h2 className="counter-title">执事急件 · 轮到你处理</h2>
              </div>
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
                    <span
                      className="font-mono"
                      style={{ fontSize: 11.5, color: "var(--ink-muted)", marginRight: 6 }}
                    >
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
        {/* Left: Carved Walnut-Oak & Brass Adventurers' Notice Board */}
        <section className="guild-board-frame" aria-label="协会悬赏委托板">
          <BrassCornerBracket position="tl" />
          <BrassCornerBracket position="tr" />
          <BrassCornerBracket position="bl" />
          <BrassCornerBracket position="br" />

          <div className="guild-board-surface">
            {/* Carved Wooden Gilded Plaque */}
            <div className="board-wood-plaque">
              <span className="plaque-stud tl" aria-hidden="true" />
              <span className="plaque-stud tr" aria-hidden="true" />
              <span className="plaque-stud bl" aria-hidden="true" />
              <span className="plaque-stud br" aria-hidden="true" />

              <div className="plaque-title-group">
                <h1 className="plaque-title">协会悬赏委托板</h1>
                <span className="plaque-sub">
                  调通的实验贴榜悬赏，空闲算力即揭即跑
                </span>
              </div>

              <div className="plaque-counts">
                <button
                  type="button"
                  className="plaque-medallion"
                  onClick={() => setFilter("open")}
                >
                  <span>待接</span>
                  <span className="plaque-medallion-num">{counts.open}</span>
                </button>
                <button
                  type="button"
                  className="plaque-medallion"
                  onClick={() => setFilter("claimed")}
                >
                  <span>进行</span>
                  <span className="plaque-medallion-num">{counts.claimed}</span>
                </button>
                <button
                  type="button"
                  className="plaque-medallion"
                  onClick={() => setFilter("reviewing")}
                >
                  <span>待验</span>
                  <span className="plaque-medallion-num">{counts.reviewing}</span>
                </button>
                <button
                  type="button"
                  className="plaque-medallion"
                  onClick={() => setFilter("done")}
                >
                  <span>结案</span>
                  <span className="plaque-medallion-num">{counts.done}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-brass btn-sm"
                  onClick={() => setPostModalOpen(true)}
                >
                  <Feather size={13} />
                  <span>张贴委托</span>
                </button>
              </div>
            </div>

            {/* Sleek Agent-Pushed Drafts Strip at Top of Board */}
            {myDrafts.length > 0 && (
              <div className="parchment-sheet board-drafts-strip">
                <div className="board-drafts-head">
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <FileEdit size={14} color="var(--brass-dark)" />
                    <strong className="font-serif" style={{ fontSize: 14.5 }}>
                      你的待发草稿（{myDrafts.length}）
                    </strong>
                  </div>
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    由 Agent 推入 · 点进卷轴核验后一键发布
                  </span>
                </div>
                <div className="board-drafts-list">
                  {myDrafts.map((draft) => (
                    <button
                      key={draft.id}
                      type="button"
                      className="board-draft-chip"
                      onClick={() => navigate(questPath(draft.id))}
                    >
                      <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {draft.id}
                      </span>
                      <span className="board-draft-title">{draft.spec.title}</span>
                      <span className="board-draft-cta">
                        <span>核对并发布</span>
                        <ArrowRight size={11} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Cork-Mounted Parchment Index Tabs & Brass Search */}
            <div className="board-cork-controls">
              <div className="cork-tabs-rail" role="tablist" aria-label="按状态筛选委托">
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
                    className={`cork-tab ${filter === key ? "active" : ""}`}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="cork-right-controls">
                <div className="fit-toggle-wrap">
                  <button
                    type="button"
                    className={`fit-toggle ${fitMyGpu ? "active" : ""}`}
                    onClick={handleToggleFit}
                    aria-pressed={fitMyGpu}
                  >
                    {fitMyGpu ? <Check size={13} /> : <Cpu size={13} color="var(--brass-dark)" />}
                    <span>只看我机器能接的</span>
                    {myGpus.length > 0 && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: 11.5,
                          padding: "1px 6px",
                          borderRadius: 2,
                          background: fitMyGpu
                            ? "rgba(241, 211, 132, 0.24)"
                            : "rgba(166, 121, 46, 0.14)",
                          color: fitMyGpu ? "#F8DF95" : "var(--brass-dark)",
                        }}
                      >
                        可接 {eligibleQuestIds.size}
                      </span>
                    )}
                  </button>

                  {showNoGpuTip && myGpus.length === 0 && (
                    <div className="fit-popover">
                      <div style={{ marginBottom: 8, lineHeight: 1.5 }}>
                        在有卡机器上让 Agent 调用 <code className="font-mono">relay_gpu</code>{" "}
                        上报显卡与数据集后，即可自动筛出能直接跑的委托。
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
                          onClick={() => navigate("/agent")}
                        >
                          <span>去接入 Agent</span>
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

            {/* Pinned Parchment Notices Grid */}
            {dataLoading && quests.length === 0 ? (
              <div
                className="parchment-sheet"
                style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-muted)" }}
              >
                正在从协会账本展开悬赏委托…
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
                    ? "可以关闭「只看我机器能接的」查看全部委托，或同步你的最新显卡配置。"
                    : "在实验仓库里让 Agent 调用 relay_draft 跑冒烟并推草稿，草稿会直接出现在委托板顶部。"}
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
                    onClick={() => setPostModalOpen(true)}
                  >
                    <Feather size={13} />
                    <span>如何张贴委托</span>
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

        {/* Right Reception Counter: Steward Memo Slip + Leather-Spined Compute Ledger */}
        <aside className="board-sidebar">
          {/* 1. Pinned Crimson-Tack Steward's Memo Slip */}
          <div className="parchment-sheet steward-slip turn-counter-desktop">
            <BrassPin className="steward-slip-pin" size={23} variant="crimson" />
            <div className="counter-head">
              <div>
                <h2 className="counter-title">执事急件</h2>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                  轮到你处理
                </div>
              </div>
              {actionRequiredQuests.length > 0 && (
                <span className="pill pill-crimson-solid">{actionRequiredQuests.length}</span>
              )}
            </div>
            {actionRequiredQuests.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--ink-muted)", lineHeight: 1.55 }}>
                执事台清空 · 眼下没有待你落印的委托。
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

          {/* 2. Leather-Spined Guild Compute Ledger with Woven Bookmark Ribbon */}
          <div className="parchment-sheet guild-ledger-book">
            <span className="ledger-bookmark-ribbon" aria-hidden="true" />
            <span className="ledger-corner-clasp-tr" aria-hidden="true" />
            <span className="ledger-corner-clasp-br" aria-hidden="true" />

            <div className="counter-head" style={{ paddingRight: 24 }}>
              <div>
                <h2 className="counter-title">协会算力名录</h2>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                  空闲算力速览
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ color: "var(--brass-dark)", padding: "0 4px" }}
                onClick={() => navigate("/gpus")}
              >
                <span>全部名录</span>
                <ArrowRight size={12} />
              </button>
            </div>

            {visibleGpus.length === 0 ? (
              <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--ink-muted)" }}>
                名录中暂未公开空闲显卡档案。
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
                          <UserSealAvatar displayName={ownerLabel} seed={gpu.userId} size={23} />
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
                        <span
                          className={`pill pill-round pill-${meta.tone}`}
                          style={{ gap: 5 }}
                        >
                          <StatusGem status={gpu.status} />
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
                            <span key={ds} className="supply-tag">
                              {ds}
                            </span>
                          ))}
                          {gpu.cachedDatasets.length > 3 && (
                            <span
                              className="pill pill-muted font-mono"
                              style={{ height: 20, fontSize: 11, padding: "0 6px" }}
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
                onClick={() => navigate(myGpus.length > 0 ? "/gpus" : "/agent")}
              >
                <Cpu size={13} />
                <span>{myGpus.length > 0 ? "切换我的算力忙闲" : "接入 Agent 上报显卡"}</span>
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* Compact "+ 张贴委托" Guild Modal (No manual YAML form!) */}
      <Modal
        open={postModalOpen}
        onClose={() => setPostModalOpen(false)}
        title="张贴新委托"
        subtitle="无需在网页手填配置表——让 Agent 跑完冒烟并推送草稿，你只需点进卷轴拍板发布。"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setPostModalOpen(false)}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setPostModalOpen(false);
                navigate("/agent");
              }}
            >
              <Sparkles size={14} />
              <span>去接入 Agent</span>
              <ArrowRight size={13} />
            </button>
          </>
        }
      >
        <p
          style={{
            margin: "0 0 14px",
            fontSize: 13.5,
            lineHeight: 1.6,
            padding: "11px 13px",
            borderRadius: 3,
            background: "var(--bg-parchment-tint)",
            border: "1px solid var(--brass-border)",
          }}
        >
          在实验仓库里让 Agent 调用 <code className="font-mono">relay_draft</code>{" "}
          跑冒烟并推草稿，草稿会直接出现在委托板顶部。
        </p>

        {myDrafts.length > 0 ? (
          <div>
            <div className="field-label">你当前已有 {myDrafts.length} 份待发草稿</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {myDrafts.map((draft) => (
                <button
                  key={draft.id}
                  type="button"
                  className="turn-item"
                  onClick={() => {
                    setPostModalOpen(false);
                    navigate(questPath(draft.id));
                  }}
                >
                  <div className="turn-item-title">
                    <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginRight: 6 }}>
                      {draft.id}
                    </span>
                    {draft.spec.title}
                  </div>
                  <div className="turn-item-reason">点击核验 4+2 清单并正式发布 →</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            你目前还没有待发草稿；接入 Agent 后只需一句话即可自动生成并同步到委托板顶部。
          </div>
        )}
      </Modal>
    </main>
  );
}
