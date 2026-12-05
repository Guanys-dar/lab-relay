import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Lock,
  MessageSquare,
  Send,
} from "lucide-react";
import {
  getQuestGpuHours,
  normalizeDatasetId,
  serializeRelayYaml,
  type QuestDetailResponse,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { CodeBlock } from "../components/CodeBlock";
import {
  BrassPin,
  InkStamp,
  QuestRankCrest,
  ReuseRibbon,
  WaxSeal,
} from "../components/GuildSvg";
import { QuestActionDesk } from "../components/QuestActionDesk";
import {
  copyToClipboard,
  DELIVER_KIND_LABELS,
  downloadTextFile,
  evaluateViewerQuestMatch,
  EVENT_TYPE_LABELS,
  formatDateTime,
  formatDeadline,
  formatDiskGb,
  formatRelativeTime,
  formatVersionTag,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";

export function QuestDetailPage({ questId }: { questId: string }) {
  const { user, users, gpus, myGpus, quests, pushToast, subscribeQuestUpdate } = useApp();
  const [detail, setDetail] = useState<QuestDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<"spec" | "timeline">("spec");
  const [showYaml, setShowYaml] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedYaml, setCopiedYaml] = useState(false);

  const [expandedEvents, setExpandedEvents] = useState<Record<string, boolean>>({});
  const [commentBody, setCommentBody] = useState("");
  const [commenting, setCommenting] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const res = await api.getQuest(questId);
      setDetail(res);
      setError(null);
    } catch (err) {
      setError(formatApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [questId]);

  useEffect(() => {
    setLoading(true);
    setDetail(null);
    void loadDetail();
  }, [loadDetail]);

  // Live SSE / polling auto-refresh for this quest
  useEffect(() => {
    return subscribeQuestUpdate((ev) => {
      if (ev.questId === questId || ev.questId === "*") {
        void loadDetail();
      }
    });
  }, [questId, loadDetail, subscribeQuestUpdate]);

  const yamlText = useMemo(() => {
    if (!detail) return "";
    return serializeRelayYaml(detail.quest.spec);
  }, [detail]);

  if (!user) return null;

  if (loading) {
    return (
      <main className="page-shell">
        <div className="parchment-sheet" style={{ padding: "56px 24px", textAlign: "center", color: "var(--ink-muted)" }}>
          正在展开委托卷轴 {questId}…
        </div>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="page-shell">
        <div className="parchment-sheet" style={{ padding: "44px 24px", textAlign: "center" }}>
          <h2 className="font-serif" style={{ margin: "0 0 8px" }}>
            无法读取该委托卷轴
          </h2>
          <p style={{ margin: "0 0 18px", color: "var(--ink-muted)" }}>
            {error || "未找到对应委托，或当前账号无查看权限。"}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => navigate("/board")}>
            <ArrowLeft size={14} />
            <span>返回委托板</span>
          </button>
        </div>
      </main>
    );
  }

  const { quest, events } = detail;
  const match = evaluateViewerQuestMatch(quest, myGpus, gpus);
  const deadline = formatDeadline(quest.spec.deadline);
  const isDirected = quest.spec.mode === "directed";
  const targetUser = isDirected ? users.find((u) => u.id === quest.spec.targetUserId) : null;
  const reusesEnvId = quest.reusesEnvFrom || quest.parentQuestId;

  const myCachedSet = new Set(
    myGpus.flatMap((g) => g.cachedDatasets.map((d) => normalizeDatasetId(d))),
  );

  const findPeerCacheOwnersForDataset = (datasetId: string): string[] => {
    const norm = normalizeDatasetId(datasetId);
    const owners: string[] = [];
    for (const g of gpus) {
      if (!g.visible || g.userId === user.id) continue;
      if (g.cachedDatasets.some((d) => normalizeDatasetId(d) === norm)) {
        if (g.ownerName && !owners.includes(g.ownerName)) owners.push(g.ownerName);
      }
    }
    return owners;
  };

  const publicDeps = quest.spec.inputs.filter((d) => d.kind === "public_dataset");
  const privateDeps = quest.spec.inputs.filter((d) => d.kind === "private_data");

  const handleCopyId = async () => {
    if (await copyToClipboard(quest.id)) {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    }
  };

  const handleCopyYaml = async () => {
    if (await copyToClipboard(yamlText)) {
      setCopiedYaml(true);
      window.setTimeout(() => setCopiedYaml(false), 1800);
    }
  };

  const handleCommentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim()) return;
    setCommenting(true);
    try {
      await api.commentQuest(quest.id, { body: commentBody.trim() });
      setCommentBody("");
      await loadDetail();
      pushToast("success", "留言已记录到流转日志");
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setCommenting(false);
    }
  };

  const subAllPassed =
    quest.submission &&
    quest.submission.acceptanceChecks.every((c) => c.passed);

  return (
    <main className="page-shell">
      {/* Top Return Bar */}
      <div className="detail-topbar">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ paddingLeft: 4 }}
          onClick={() => navigate("/board")}
        >
          <ArrowLeft size={15} />
          <span>返回委托板</span>
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button type="button" className="btn btn-secondary btn-xs" onClick={handleCopyId}>
            {copiedId ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedId ? "已复制单号" : `复制单号 ${quest.id}`}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => downloadTextFile(`${quest.id}.relay.yaml`, yamlText)}
          >
            <Download size={12} />
            <span>下载 relay.yaml</span>
          </button>
        </div>
      </div>

      {/* Main Responsive Grid: Desktop 2-col unified scroll; Mobile (<1024px) Head -> Action Desk -> Body */}
      <div className="detail-layout">
        {/* Slot 1: Turned-Oak Top Rod + Scroll Header + 4-Column Metric Ledger */}
        <section className="detail-head-slot">
          <div className="scroll-rod" aria-hidden="true" />
          <div className="scroll-top-sheet">
            <BrassPin className="scroll-pin-left" size={20} />
            <BrassPin className="scroll-pin-right" size={20} />

            <div className="scroll-header">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
                  <QuestRankCrest gpuHours={getQuestGpuHours(quest.spec.gpu)} size="lg" />
                  <span
                    className="font-mono"
                    style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-muted)" }}
                  >
                    {quest.id}
                  </span>
                  <span className="pill pill-muted">
                    {isDirected
                      ? `仅委托人与 ${targetUser?.displayName || "指定冒险者"} 可见`
                      : "仅协会内部可见"}
                  </span>
                  {isDirected && <span className="pill pill-slate">指名</span>}
                  {reusesEnvId && (
                    <ReuseRibbon
                      label={`沿用 ${reusesEnvId} 环境 ↗`}
                      title={`跳转至父单 ${reusesEnvId}`}
                      onClick={() => navigate(questPath(reusesEnvId))}
                    />
                  )}
                  {(match.bestMatch?.datasetCache.cachedHits.length ?? 0) > 0 && (
                    <InkStamp
                      label={
                        match.bestMatch?.datasetCache.allPublicCached
                          ? "数据免下载"
                          : "本地已备"
                      }
                    />
                  )}
                </div>

                <h1 className="scroll-title">{quest.spec.title}</h1>
                <p className="scroll-goal">{quest.spec.goal}</p>

                <div className="scroll-meta-people">
                  <span>
                    委托人 <strong style={{ color: "var(--ink-primary)" }}>{quest.ownerName || "同门"}</strong>
                  </span>
                  <span>
                    {quest.publishedAt
                      ? `${formatDateTime(quest.publishedAt)} 张贴`
                      : `草稿 · ${formatDateTime(quest.updatedAt)} 保存`}
                  </span>
                  {quest.assigneeName && (
                    <span>
                      冒险者{" "}
                      <strong style={{ color: "var(--ink-primary)" }}>{quest.assigneeName}</strong>
                    </span>
                  )}
                  {quest.spec.revision > 1 && (
                    <span className="font-mono">修订版 r{quest.spec.revision}</span>
                  )}
                </div>
              </div>

              <WaxSeal
                state={quest.state}
                flags={quest.flags}
                phase={quest.phase}
                size="lg"
              />
            </div>

            {/* 4-Column Metric Ledger */}
            <div className="metric-ledger-4">
              <div className="metric-ledger-col">
                <div className="ledger-label">算力需求</div>
                <div className="metric-main">
                  {quest.spec.gpu.type}{" "}
                  <span className="nowrap">×{quest.spec.gpu.count}</span>
                </div>
                <div className="metric-sub">
                  每卡 <span className="font-mono nowrap">≥{quest.spec.gpu.vramGb} GB</span> · 磁盘{" "}
                  <span className="font-mono nowrap">{formatDiskGb(quest.spec.gpu.diskGb)}</span>
                </div>
              </div>

              <div className="metric-ledger-col">
                <div className="ledger-label">预估卡时</div>
                <div className="metric-main">
                  <span className="nowrap">{getQuestGpuHours(quest.spec.gpu)} 卡时</span>
                </div>
                <div className="metric-sub">
                  <span className="nowrap">
                    约 <span className="font-mono">{quest.spec.gpu.estHours}h</span>（上限{" "}
                    <span className="font-mono">{quest.spec.gpu.maxHours}h</span>）
                  </span>{" "}
                  ·{" "}
                  <span
                    className="nowrap"
                    style={{
                      display: "inline-block",
                      color: quest.spec.gpu.resumable ? "var(--pine)" : "var(--ink-secondary)",
                    }}
                  >
                    {quest.spec.gpu.resumable ? "可断点续跑" : "需连续运行"}
                  </span>
                </div>
              </div>

              <div className="metric-ledger-col">
                <div className="ledger-label">期限与人工投入</div>
                <div
                  className="metric-main"
                  style={
                    deadline.urgent && quest.state !== "done" && quest.state !== "cancelled"
                      ? { color: "var(--crimson)" }
                      : undefined
                  }
                >
                  <span className="nowrap">{deadline.label}</span>
                </div>
                <div className="metric-sub">
                  {quest.spec.gpu.humanEffort || "按命令启动并提交结果"}
                </div>
              </div>

              <div className="metric-ledger-col">
                <div className="ledger-label">交付与谢礼</div>
                <div className="metric-main">
                  {DELIVER_KIND_LABELS[quest.spec.deliver.kind]}
                </div>
                <div className="metric-sub">
                  {quest.spec.thanks || "同门互助，结案留念"}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Slot 2: Action Desk (Desktop right sticky; Mobile right after header & ledger!) */}
        <aside className="detail-desk-slot">
          <QuestActionDesk
            quest={quest}
            events={events}
            viewer={user}
            myGpus={myGpus}
            allGpus={gpus}
            allQuests={quests}
            users={users}
            onMutated={loadDetail}
          />
        </aside>

        {/* Slot 3: Delivery Receipt + 6-Section Scroll Body + Timeline + Turned-Oak Bottom Rod */}
        <section className="detail-scroll-body">
          <div className="scroll-body-sheet">
          {/* Delivery Receipt (when submitted or drafted) */}
          {quest.submission && (
            <div className={`receipt-card ${subAllPassed ? "" : "partial"}`}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 9 }}>
                  <h2 className="font-serif" style={{ margin: 0, fontSize: 15.5, fontWeight: 700 }}>
                    {quest.submission.status === "draft" ? "交付草稿回执（待正式提交）" : "交付核验证书"}
                  </h2>
                  <InkStamp
                    label={`${quest.submission.acceptanceChecks.filter((c) => c.passed).length}/${quest.submission.acceptanceChecks.length} 项自查通过`}
                    tone={subAllPassed ? "pine" : "ochre"}
                    showIcon={false}
                  />
                </div>
                <a
                  href={quest.submission.artifactUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary btn-sm"
                  style={{ textDecoration: "none" }}
                >
                  <span>打开交付物</span>
                  <ExternalLink size={13} />
                </a>
              </div>

              <div className="receipt-grid">
                <div>
                  <div className="ledger-label" style={{ marginBottom: 6 }}>
                    验收自查明细
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 13 }}>
                    {quest.submission.acceptanceChecks.map((chk) => (
                      <div key={chk.index} style={{ display: "flex", gap: 7, alignItems: "flex-start" }}>
                        <span
                          style={{
                            color: chk.passed ? "var(--pine)" : "var(--crimson)",
                            fontWeight: 700,
                            flexShrink: 0,
                          }}
                        >
                          {chk.passed ? "✓" : "✗"}
                        </span>
                        <div>
                          <div>{chk.text}</div>
                          {chk.evidence && (
                            <div className="font-mono" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                              {chk.evidence}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="ledger-label" style={{ marginBottom: 6 }}>
                    实际运行账单
                  </div>
                  <div
                    className="font-mono"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                      fontSize: 12.5,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <div>
                      提交号：<strong style={{ color: "var(--ink-primary)" }}>{quest.submission.actualCommit.slice(0, 12)}</strong>
                    </div>
                    <div>
                      使用显卡：<strong style={{ color: "var(--ink-primary)" }}>{quest.submission.gpuUsed}</strong>
                    </div>
                    {quest.submission.actualGpuHours !== undefined && (
                      <div>
                        实际卡时：
                        <strong style={{ color: "var(--ink-primary)" }}>
                          {quest.submission.actualGpuHours} 卡时
                        </strong>{" "}
                        / 预估 {getQuestGpuHours(quest.spec.gpu)} 卡时
                      </div>
                    )}
                    {quest.submission.submittedAt && (
                      <div>提交时间：{formatDateTime(quest.submission.submittedAt)}</div>
                    )}
                  </div>
                </div>
              </div>

              {quest.submission.summary && (
                <p
                  style={{
                    margin: "12px 0 0",
                    paddingTop: 10,
                    borderTop: "1px solid var(--border-subtle)",
                    fontSize: 13.5,
                    color: "var(--ink-primary)",
                    lineHeight: 1.6,
                  }}
                >
                  {quest.submission.summary}
                </p>
              )}
            </div>
          )}

          {/* Scroll Tabs */}
          <div className="scroll-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "spec"}
              className={`scroll-tab ${tab === "spec" ? "active" : ""}`}
              onClick={() => setTab("spec")}
            >
              委托正文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "timeline"}
              className={`scroll-tab ${tab === "timeline" ? "active" : ""}`}
              onClick={() => setTab("timeline")}
            >
              流转日志 ({events.length})
            </button>
          </div>

          {tab === "spec" ? (
            <div>
              {/* Section 1: 目标与预期 */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>目标与预期</span>
                  </h2>
                </div>
                <p className="prose-limit" style={{ margin: 0, lineHeight: 1.7, color: "var(--ink-primary)", whiteSpace: "pre-wrap" }}>
                  {quest.spec.context}
                </p>

                <div className="smoke-ref-box">
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: "var(--brass-dark)",
                      marginBottom: 4,
                    }}
                  >
                    冒烟参考区间与预期结果
                    {quest.spec.smokeRef.maxMinutes !== undefined && (
                      <span className="font-mono nowrap" style={{ marginLeft: 8, fontWeight: 500 }}>
                        建议耗时 ≤ {quest.spec.smokeRef.maxMinutes} 分钟
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13.5, color: "var(--ink-primary)", lineHeight: 1.6 }}>
                    {quest.spec.smokeRef.summary}
                  </div>
                  {quest.spec.smokeRef.metrics &&
                    Object.keys(quest.spec.smokeRef.metrics).length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                        {Object.entries(quest.spec.smokeRef.metrics).map(([k, v]) => (
                          <span key={k} className="pill pill-brass font-mono">
                            {k}: {Array.isArray(v) ? `${v[0]}–${v[1]}` : v}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              </section>

              {/* Section 2: 验收清单 */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>验收清单</span>
                  </h2>
                </div>
                <div>
                  {quest.spec.acceptance.map((item, idx) => (
                    <div key={idx} className="acceptance-row">
                      <span className="acceptance-num">
                        <span>{idx + 1}</span>
                      </span>
                      <div>
                        <div style={{ fontWeight: 600, color: "var(--ink-primary)" }}>
                          {item.text}
                        </div>
                        {item.check && (
                          <div
                            className="font-mono"
                            style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 3 }}
                          >
                            核验：{item.check}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Section 3: 资源与预估依据 */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>资源与预估依据</span>
                  </h2>
                </div>
                <p className="prose-limit" style={{ margin: "0 0 10px", lineHeight: 1.65 }}>
                  {quest.spec.gpu.basis}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <span className={`pill ${quest.spec.gpu.resumable ? "pill-pine" : "pill-muted"}`}>
                    {quest.spec.gpu.resumable
                      ? "支持断点续跑（适配夜间空闲与排队中断）"
                      : "单次跑完（不强制续跑）"}
                  </span>
                </div>
                {((quest.spec.adjustable && quest.spec.adjustable.length > 0) ||
                  (quest.spec.fixed && quest.spec.fixed.length > 0)) && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 10,
                      marginTop: 12,
                    }}
                  >
                    {quest.spec.adjustable && quest.spec.adjustable.length > 0 && (
                      <div
                        style={{
                          padding: "9px 11px",
                          background: "var(--bg-parchment-tint)",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: 3,
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ fontWeight: 600, color: "var(--pine)", marginBottom: 4 }}>
                          允许微调项
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 16 }}>
                          {quest.spec.adjustable.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {quest.spec.fixed && quest.spec.fixed.length > 0 && (
                      <div
                        style={{
                          padding: "9px 11px",
                          background: "var(--bg-parchment-tint)",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: 3,
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ fontWeight: 600, color: "var(--ink-secondary)", marginBottom: 4 }}>
                          固定不可变项
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 16 }}>
                          {quest.spec.fixed.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Section 4: 数据与依赖 (Public Standard Datasets w/ Cache Hit vs Redacted Private Data) */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>数据与依赖</span>
                  </h2>
                </div>

                {/* Code & Env Card */}
                <div
                  style={{
                    background: "var(--bg-parchment-tint)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                    padding: "11px 13px",
                    marginBottom: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    fontSize: 13,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <span style={{ color: "var(--ink-muted)" }}>代码仓库：</span>
                    <a
                      href={quest.spec.repoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono"
                      style={{ wordBreak: "break-all" }}
                    >
                      {quest.spec.repoUrl}
                    </a>
                    <span className="pill pill-brass font-mono">
                      commit {quest.spec.commit.slice(0, 10)}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: "var(--ink-muted)" }}>运行环境：</span>
                    <span className="font-mono" style={{ fontSize: 12.5 }}>
                      {quest.spec.env}
                    </span>
                  </div>
                </div>

                {/* Public Standard Datasets */}
                {publicDeps.length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div className="field-label">公共标准数据集</div>
                    <div className="dep-table">
                      {publicDeps.map((dep, idx) => {
                        const viewerHit = myCachedSet.has(normalizeDatasetId(dep.id));
                        const peerOwners = viewerHit ? [] : findPeerCacheOwnersForDataset(dep.id);
                        return (
                          <div key={`${dep.id}-${idx}`} className="dep-row">
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                <strong className="font-mono">{dep.name || dep.id}</strong>
                                <span className="pill pill-muted font-mono">{dep.id}</span>
                                <span className="font-mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                  <span className="nowrap">{formatVersionTag(dep.version)}</span> ·{" "}
                                  <span className="nowrap">{dep.sizeLabel}</span>
                                </span>
                              </div>
                              {dep.envVar && (
                                <div className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>
                                  环境变量：${dep.envVar}
                                </div>
                              )}
                            </div>

                            {viewerHit ? (
                              <InkStamp label="你的机器本地已有（免下载）" />
                            ) : peerOwners.length > 0 ? (
                              <span className="pill pill-slate">
                                {peerOwners.slice(0, 2).join("、")} 机器已缓存
                              </span>
                            ) : (
                              <span className="pill pill-muted">需自行挂载或下载</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Private Data & Checkpoints */}
                {privateDeps.length > 0 && (
                  <div>
                    <div className="field-label">私有数据与权重依赖</div>
                    <div className="dep-table">
                      {privateDeps.map((dep, idx) => (
                        <div
                          key={`${dep.id}-${idx}`}
                          style={{
                            padding: "10px 12px",
                            background: "var(--bg-parchment-tint)",
                            border: "1px solid var(--border-subtle)",
                            borderRadius: 3,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong className="font-mono">{dep.name || dep.id}</strong>
                            <span className="font-mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                              <span className="nowrap">{formatVersionTag(dep.version)}</span> ·{" "}
                              <span className="nowrap">{dep.sizeLabel}</span>
                            </span>
                            <span className="pill pill-ochre">私有依赖</span>
                          </div>
                          {dep.redacted ? (
                            <div className="redacted-lock-bar">
                              <Lock size={13} />
                              <span>私有获取地址与授权说明已脱敏，确认接取该委托后自动展开</span>
                            </div>
                          ) : (
                            <div style={{ marginTop: 6, fontSize: 12.5, display: "flex", flexDirection: "column", gap: 3 }}>
                              {dep.uri && (
                                <div>
                                  <span style={{ color: "var(--ink-muted)" }}>地址：</span>
                                  <code className="font-mono" style={{ wordBreak: "break-all" }}>
                                    {dep.uri}
                                  </code>
                                </div>
                              )}
                              {dep.access && (
                                <div>
                                  <span style={{ color: "var(--ink-muted)" }}>获取说明：</span>
                                  <span>{dep.access}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {publicDeps.length === 0 && privateDeps.length === 0 && (
                  <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                    无额外外部数据依赖（仅需拉取上方代码仓库）。
                  </div>
                )}
              </section>

              {/* Section 5: 运行契约 (relay.yaml) */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>运行契约（relay.yaml）</span>
                  </h2>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => setShowYaml((v) => !v)}
                    >
                      <span>{showYaml ? "收起 YAML" : "展开完整 relay.yaml"}</span>
                    </button>
                    <button
                      type="button"
                      className={`btn btn-xs ${copiedYaml ? "btn-pine" : "btn-secondary"}`}
                      onClick={handleCopyYaml}
                    >
                      {copiedYaml ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedYaml ? "已复制" : "复制 YAML"}</span>
                    </button>
                  </div>
                </div>

                {quest.spec.commandsRedacted ? (
                  <div className="redacted-lock-bar" style={{ marginBottom: showYaml ? 12 : 0 }}>
                    <Lock size={14} />
                    <span>完整运行命令已对未接取成员脱敏，确认接取该委托后自动显示。</span>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: showYaml ? 12 : 0 }}>
                    {(
                      [
                        ["prepare", "准备环境", quest.spec.commands.prepare],
                        ["smoke", "冒烟命令（必跑）", quest.spec.commands.smoke],
                        ["run", "正式运行命令", quest.spec.commands.run],
                        ["verify", "结果核验命令", quest.spec.commands.verify],
                      ] as const
                    )
                      .filter(([, , cmd]) => Boolean(cmd))
                      .map(([key, label, cmd]) => (
                        <CodeBlock key={key} title={`${key} · ${label}`} code={cmd!} wrap />
                      ))}
                  </div>
                )}

                {showYaml && <CodeBlock title={`${quest.id}.relay.yaml`} code={yamlText} />}
              </section>

              {/* Section 6: 交付与约定 */}
              <section className="scroll-section">
                <div className="scroll-section-head">
                  <h2 className="scroll-section-title">
                    <span className="diamond-mark">◆</span>
                    <span>交付与约定</span>
                  </h2>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13.5 }}>
                  <div>
                    <span style={{ color: "var(--ink-muted)" }}>交付方式：</span>
                    <strong>{DELIVER_KIND_LABELS[quest.spec.deliver.kind]}</strong> →{" "}
                    <code className="font-mono" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                      {quest.spec.deliver.target}
                    </code>
                    {quest.spec.deliver.branch && (
                      <span className="pill pill-muted font-mono" style={{ marginLeft: 8 }}>
                        branch: {quest.spec.deliver.branch}
                      </span>
                    )}
                  </div>
                  {quest.spec.deliver.note && (
                    <div>
                      <span style={{ color: "var(--ink-muted)" }}>交付说明：</span>
                      <span>{quest.spec.deliver.note}</span>
                    </div>
                  )}
                  {quest.spec.thanks && (
                    <div>
                      <span style={{ color: "var(--ink-muted)" }}>委托致谢：</span>
                      <span>{quest.spec.thanks}</span>
                    </div>
                  )}
                </div>

                <div
                  style={{
                    marginTop: 14,
                    paddingTop: 10,
                    borderTop: "1px dashed var(--border-default)",
                    fontSize: 12.5,
                    color: "var(--ink-muted)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <span>运行遇代码、环境或冒烟异常，请直接附日志退回委托人，不要求冒险者排错。</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ color: "var(--crimson)", padding: "0 4px" }}
                    onClick={() => navigate("/rules")}
                  >
                    查看六条护栏 →
                  </button>
                </div>
              </section>
            </div>
          ) : (
            /* Tab 2: Timeline & Lightweight Comment Composer */
            <div>
              {events.length === 0 ? (
                <div style={{ padding: "20px 0", color: "var(--ink-muted)", fontSize: 13 }}>
                  暂无流转事件。
                </div>
              ) : (
                <div className="timeline-list">
                  {events.map((ev) => {
                    const hasPayload = Boolean(
                      ev.payload && Object.keys(ev.payload).length > 0,
                    );
                    const isOpen = Boolean(expandedEvents[ev.id]);
                    const dotClass =
                      ev.type === "returned"
                        ? "timeline-dot returned"
                        : ev.type === "accepted"
                          ? "timeline-dot accepted"
                          : "timeline-dot";

                    return (
                      <div key={ev.id} className="timeline-item">
                        <span className={dotClass} />
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 6,
                            fontSize: 12.5,
                          }}
                        >
                          <strong style={{ color: "var(--ink-primary)" }}>
                            {ev.actorName || "系统"}
                          </strong>
                          <span className={`pill ${ev.via === "agent" ? "pill-brass" : "pill-muted"}`}>
                            {ev.via === "agent" ? "Agent" : "人类"}
                          </span>
                          <span
                            className={`pill ${
                              ev.type === "returned"
                                ? "pill-crimson"
                                : ev.type === "accepted" || ev.type === "submitted"
                                  ? "pill-pine"
                                  : "pill-slate"
                            }`}
                          >
                            {EVENT_TYPE_LABELS[ev.type]}
                          </span>
                          <span style={{ color: "var(--ink-muted)", fontSize: 12 }}>
                            {formatDateTime(ev.createdAt)}（{formatRelativeTime(ev.createdAt)}）
                          </span>
                        </div>

                        <div
                          style={{
                            marginTop: 5,
                            fontSize: 13.5,
                            color: "var(--ink-primary)",
                            lineHeight: 1.55,
                            whiteSpace: "pre-wrap",
                          }}
                        >
                          {ev.summary}
                        </div>

                        {hasPayload && (
                          <div style={{ marginTop: 6 }}>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              style={{ padding: "0 4px", color: "var(--ink-muted)" }}
                              onClick={() =>
                                setExpandedEvents((prev) => ({
                                  ...prev,
                                  [ev.id]: !prev[ev.id],
                                }))
                              }
                            >
                              <span>{isOpen ? "收起详情" : "展开结构化详情"}</span>
                              {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                            {isOpen && (
                              <div style={{ marginTop: 6 }}>
                                <CodeBlock
                                  title={`${ev.type} 载荷`}
                                  code={JSON.stringify(ev.payload, null, 2)}
                                  maxHeight={200}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Lightweight Comment Box */}
              <form
                onSubmit={handleCommentSubmit}
                style={{
                  marginTop: 24,
                  paddingTop: 18,
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <label
                  className="field-label"
                  htmlFor="quest-comment-input"
                  style={{ display: "flex", alignItems: "center", gap: 6 }}
                >
                  <MessageSquare size={14} />
                  <span>给同门留句话</span>
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="quest-comment-input"
                    className="input"
                    placeholder="补充数据路径、排队情况或简单同步…"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={commenting || !commentBody.trim()}
                  >
                    <Send size={14} />
                    <span>{commenting ? "发送中…" : "发送留言"}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
          </div>
          <div className="scroll-rod" aria-hidden="true" />
        </section>
      </div>
    </main>
  );
}
