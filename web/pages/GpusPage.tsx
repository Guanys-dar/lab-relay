import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  Check,
  Copy,
  Cpu,
  HardDrive,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  matchQuestToGpu,
  normalizeDatasetId,
  type GpuAvailabilityStatus,
  type GpuProfile,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { InkStamp, StatusGem, UserSealAvatar } from "../components/GuildSvg";
import {
  copyToClipboard,
  formatDiskGb,
  formatRelativeTime,
  GPU_STATUS_META,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";

const GPU_MODEL_PRESETS = ["RTX 4090", "A100 80G", "H100 80G", "L40S"];
const DATASET_SUGGESTIONS = [
  "imagenet-1k",
  "nuscenes-v1.0",
  "coco-2017",
  "meta-llama/Llama-3-8B",
  "whisper-large-v3",
  "cifar-100",
];

interface GpuFormState {
  label: string;
  gpuModel: string;
  gpuCount: number;
  vramGb: number;
  freeDiskGb: number;
  status: GpuAvailabilityStatus;
  note: string;
  cachedDatasets: string[];
  visible: boolean;
}

function profileToForm(p?: GpuProfile | null): GpuFormState {
  if (!p) {
    return {
      label: "",
      gpuModel: "RTX 4090",
      gpuCount: 1,
      vramGb: 24,
      freeDiskGb: 500,
      status: "idle_nights",
      note: "",
      cachedDatasets: [],
      visible: true,
    };
  }
  return {
    label: p.label ?? "",
    gpuModel: p.gpuModel,
    gpuCount: p.gpuCount,
    vramGb: p.vramGb,
    freeDiskGb: p.freeDiskGb,
    status: p.status,
    note: p.note ?? "",
    cachedDatasets: [...p.cachedDatasets],
    visible: p.visible,
  };
}

export function GpusPage() {
  const { user, gpus, myGpus, quests, refreshGpus, pushToast } = useApp();

  const [statusFilter, setStatusFilter] = useState<"all" | GpuAvailabilityStatus>("all");
  const [datasetQuery, setDatasetQuery] = useState("");

  // Selected machine in "My GPU" editor ("new" means creating a new profile)
  const [editingId, setEditingId] = useState<string>(() => myGpus[0]?.id ?? "new");
  const editingProfile = useMemo(
    () => (editingId === "new" ? null : myGpus.find((g) => g.id === editingId) ?? null),
    [editingId, myGpus],
  );

  const [form, setForm] = useState<GpuFormState>(() => profileToForm(myGpus[0]));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [datasetInput, setDatasetInput] = useState("");
  const [copiedSync, setCopiedSync] = useState(false);

  useEffect(() => {
    if (editingId === "new" && myGpus.length > 0 && !dirty) {
      setEditingId(myGpus[0].id);
      setForm(profileToForm(myGpus[0]));
      return;
    }
    if (editingProfile && !dirty) {
      setForm(profileToForm(editingProfile));
    }
  }, [editingId, editingProfile, myGpus, dirty]);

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
      .sort((a, b) => statusRank[a.status] - statusRank[b.status]);
  }, [gpus, user.id, statusFilter, datasetQuery]);

  const updateField = <K extends keyof GpuFormState>(key: K, value: GpuFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  };

  const handleQuickStatus = async (nextStatus: GpuAvailabilityStatus) => {
    setForm((prev) => ({ ...prev, status: nextStatus }));
    if (!editingProfile) {
      setDirty(true);
      return;
    }
    setSaving(true);
    try {
      await api.patchGpu(editingProfile.id, { status: nextStatus });
      await refreshGpus();
      pushToast(
        "success",
        `已切换为「${GPU_STATUS_META[nextStatus].label}」`,
        nextStatus === "idle_now" ? "若已配置空闲提醒 Webhook，将自动通知同门" : undefined,
      );
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.gpuModel.trim()) {
      pushToast("warn", "请填写显卡型号");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        label: form.label.trim() || undefined,
        gpuModel: form.gpuModel.trim(),
        gpuCount: Math.max(1, Math.round(Number(form.gpuCount) || 1)),
        vramGb: Math.max(1, Math.round(Number(form.vramGb) || 24)),
        freeDiskGb: Math.max(0, Math.round(Number(form.freeDiskGb) || 0)),
        status: form.status,
        note: form.note.trim() || undefined,
        cachedDatasets: form.cachedDatasets,
        visible: form.visible,
      };
      if (editingProfile) {
        await api.patchGpu(editingProfile.id, payload);
        pushToast("success", "算力配置已更新");
      } else {
        const res = await api.createGpu(payload);
        setEditingId(res.gpu.id);
        pushToast("success", "已登记新的算力档案");
      }
      setDirty(false);
      await refreshGpus();
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async () => {
    if (!editingProfile) return;
    if (!window.confirm(`确定删除算力档案「${editingProfile.label || editingProfile.gpuModel}」吗？`)) {
      return;
    }
    setSaving(true);
    try {
      await api.deleteGpu(editingProfile.id);
      await refreshGpus();
      const remaining = myGpus.filter((g) => g.id !== editingProfile.id);
      if (remaining[0]) {
        setEditingId(remaining[0].id);
        setForm(profileToForm(remaining[0]));
      } else {
        setEditingId("new");
        setForm(profileToForm(null));
      }
      setDirty(false);
      pushToast("success", "算力档案已删除");
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const addDatasetTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const norm = normalizeDatasetId(clean);
    if (form.cachedDatasets.some((d) => normalizeDatasetId(d) === norm)) {
      setDatasetInput("");
      return;
    }
    updateField("cachedDatasets", [...form.cachedDatasets, clean]);
    setDatasetInput("");
  };

  const removeDatasetTag = (id: string) => {
    updateField(
      "cachedDatasets",
      form.cachedDatasets.filter((d) => d !== id),
    );
  };

  return (
    <main className="page-shell">
      {/* Carved Wooden Gilded Page Header Plaque */}
      <div className="board-wood-plaque" style={{ marginBottom: 16 }}>
        <span className="plaque-stud tl" aria-hidden="true" />
        <span className="plaque-stud tr" aria-hidden="true" />
        <span className="plaque-stud bl" aria-hidden="true" />
        <span className="plaque-stud br" aria-hidden="true" />
        <div className="plaque-title-group">
          <h1 className="plaque-title">协会算力与补给名录</h1>
          <span className="plaque-sub">
            查看同门机器的实时忙闲状态与本地已缓存公共数据集，减少无谓下载与反复沟通
          </span>
        </div>

        <button
          type="button"
          className="btn btn-brass btn-sm"
          onClick={() => {
            const el = document.getElementById("my-gpu");
            if (el) el.scrollIntoView({ behavior: "smooth" });
          }}
        >
          <ArrowDown size={13} />
          <span>更新我的算力</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div
        className="parchment-sheet"
        style={{
          padding: "10px 14px",
          marginBottom: 20,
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

      <div className="gpus-layout">
        {/* Left Column: Member GPU Status Cards */}
        <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {visibleCards.length === 0 ? (
            <div
              className="parchment-sheet"
              style={{ padding: "44px 24px", textAlign: "center", color: "var(--ink-muted)" }}
            >
              <Cpu size={24} style={{ marginBottom: 8, opacity: 0.6 }} />
              <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-primary)" }}>
                暂无符合条件的空闲算力档案
              </div>
              <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                可以在右侧面板登记你的显卡配置与本地公共数据集缓存。
              </p>
            </div>
          ) : (
            visibleCards.map((gpu) => {
              const meta = GPU_STATUS_META[gpu.status];
              const ownerName = gpu.ownerName || "同门";
              const matchedQuests = openQuests
                .filter((q) => q.ownerId !== gpu.userId)
                .map((q) => ({ quest: q, match: matchQuestToGpu(q, gpu) }))
                .filter(({ match }) => match.hardwareFit)
                .sort((a, b) => b.match.score - a.match.score);

              return (
                <article key={gpu.id} className="parchment-sheet gpu-card">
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
                          {gpu.label && (
                            <span className="pill pill-muted">{gpu.label}</span>
                          )}
                          {!gpu.visible && (
                            <span className="pill pill-ochre">仅自己可见</span>
                          )}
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
                        暂未登记本地缓存数据集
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
            })
          )}
        </section>

        {/* Right Column: Leather-Spined Personal Compute Registry */}
        <aside id="my-gpu" style={{ position: "sticky", top: 84 }}>
          <div className="parchment-sheet guild-ledger-book" style={{ padding: "18px 18px 18px 26px" }}>
            <span className="ledger-corner-clasp-tr" aria-hidden="true" />
            <span className="ledger-corner-clasp-br" aria-hidden="true" />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 12,
              }}
            >
              <h2 className="counter-title" style={{ fontSize: 16 }}>
                我的算力
              </h2>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => {
                  setEditingId("new");
                  setForm(profileToForm(null));
                  setDirty(true);
                }}
              >
                <Plus size={12} />
                <span>新增机器</span>
              </button>
            </div>

            {/* Machine switcher if user has >= 1 GPU */}
            {myGpus.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 12 }}>
                {myGpus.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={`btn btn-xs ${editingId === g.id ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => {
                      setEditingId(g.id);
                      setForm(profileToForm(g));
                      setDirty(false);
                    }}
                  >
                    {g.label || `${g.gpuCount}×${g.gpuModel}`}
                  </button>
                ))}
                {editingId === "new" && (
                  <span className="pill pill-brass" style={{ height: 26 }}>
                    正在新增机器…
                  </span>
                )}
              </div>
            )}

            {/* 1-Click 2x2 Status Switcher */}
            <div className="field-label">
              实时忙闲状态{editingProfile ? "（点击即保存）" : ""}
            </div>
            <div className="gpu-status-2x2" style={{ marginBottom: 14 }}>
              {(["idle_now", "idle_nights", "queued", "busy"] as GpuAvailabilityStatus[]).map(
                (st) => {
                  const meta = GPU_STATUS_META[st];
                  const active = form.status === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={saving}
                      className={`gpu-status-btn ${active ? `active-${meta.tone}` : ""}`}
                      onClick={() => void handleQuickStatus(st)}
                    >
                      <StatusGem status={st} />
                      <span>{meta.label}</span>
                    </button>
                  );
                },
              )}
            </div>

            <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
              <div>
                <label className="field-label" htmlFor="gpu-label">
                  机器备注名（可选）
                </label>
                <input
                  id="gpu-label"
                  className="input input-sm"
                  placeholder="如：公司 A100 节点 / 实验室工作站"
                  value={form.label}
                  onChange={(e) => updateField("label", e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="gpu-model">
                  显卡型号
                </label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
                  {GPU_MODEL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`btn btn-xs ${form.gpuModel === preset ? "btn-brass" : "btn-secondary"}`}
                      onClick={() => {
                        updateField("gpuModel", preset);
                        if (preset.includes("80G")) updateField("vramGb", 80);
                        else if (preset.includes("4090")) updateField("vramGb", 24);
                        else if (preset === "L40S") updateField("vramGb", 48);
                      }}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  id="gpu-model"
                  className="input input-sm font-mono"
                  required
                  value={form.gpuModel}
                  onChange={(e) => updateField("gpuModel", e.target.value)}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <div>
                  <label className="field-label" htmlFor="gpu-count">
                    卡数 (×)
                  </label>
                  <input
                    id="gpu-count"
                    type="number"
                    min={1}
                    max={128}
                    className="input input-sm font-mono"
                    value={form.gpuCount}
                    onChange={(e) => updateField("gpuCount", Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="gpu-vram">
                    单卡显存 (GB)
                  </label>
                  <input
                    id="gpu-vram"
                    type="number"
                    min={4}
                    max={512}
                    className="input input-sm font-mono"
                    value={form.vramGb}
                    onChange={(e) => updateField("vramGb", Number(e.target.value))}
                  />
                </div>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <label className="field-label" htmlFor="gpu-disk">
                    当前空余磁盘 (GB)
                  </label>
                  <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    ≈ {formatDiskGb(form.freeDiskGb)}
                  </span>
                </div>
                <input
                  id="gpu-disk"
                  type="number"
                  min={0}
                  step={50}
                  className="input input-sm font-mono"
                  value={form.freeDiskGb}
                  onChange={(e) => updateField("freeDiskGb", Number(e.target.value))}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="gpu-note">
                  排队 / 空闲习惯说明
                </label>
                <input
                  id="gpu-note"
                  className="input input-sm"
                  maxLength={100}
                  placeholder="如：工作日 22 点后常空，白天可排低优队列"
                  value={form.note}
                  onChange={(e) => updateField("note", e.target.value)}
                />
              </div>

              {/* Cached Datasets Tagger */}
              <div>
                <label className="field-label" htmlFor="gpu-ds-input">
                  本地已缓存公共数据集
                </label>
                {form.cachedDatasets.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 6 }}>
                    {form.cachedDatasets.map((ds) => (
                      <span key={ds} className="supply-tag">
                        <span>{ds}</span>
                        <button
                          type="button"
                          onClick={() => removeDatasetTag(ds)}
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            display: "inline-flex",
                            color: "inherit",
                          }}
                          aria-label={`移除 ${ds}`}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    id="gpu-ds-input"
                    className="input input-sm font-mono"
                    placeholder="输入标准 ID 回车添加…"
                    value={datasetInput}
                    onChange={(e) => setDatasetInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addDatasetTag(datasetInput);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => addDatasetTag(datasetInput)}
                  >
                    添加
                  </button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                  {DATASET_SUGGESTIONS.filter(
                    (s) =>
                      !form.cachedDatasets.some(
                        (c) => normalizeDatasetId(c) === normalizeDatasetId(s),
                      ),
                  ).map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="btn btn-ghost btn-xs font-mono"
                      style={{
                        fontSize: 11,
                        height: 22,
                        padding: "0 6px",
                        border: "1px dashed var(--border-default)",
                      }}
                      onClick={() => addDatasetTag(s)}
                    >
                      + {s}
                    </button>
                  ))}
                </div>
              </div>

              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12.5,
                  cursor: "pointer",
                  marginTop: 2,
                }}
              >
                <input
                  type="checkbox"
                  checked={form.visible}
                  onChange={(e) => updateField("visible", e.target.checked)}
                />
                <span>向圈内同门公开此算力卡（关闭后仍支持个人筛选匹配）</span>
              </label>

              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <button
                  type="submit"
                  className={`btn ${dirty || !editingProfile ? "btn-primary" : "btn-secondary"}`}
                  style={{ flex: 1 }}
                  disabled={saving}
                >
                  {saving
                    ? "保存中…"
                    : editingProfile
                      ? "保存算力配置"
                      : "登记我的算力"}
                </button>
                {editingProfile && (
                  <button
                    type="button"
                    className="btn btn-danger-ghost"
                    style={{ padding: "0 10px" }}
                    onClick={() => void handleDeleteProfile()}
                    title="删除该算力档案"
                    aria-label="删除该算力档案"
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            </form>

            {/* Compact CLI Sync Strip */}
            <div
              style={{
                marginTop: 14,
                padding: "10px 11px",
                background: "var(--brass-soft)",
                border: "1px solid var(--brass-border)",
                borderRadius: 3,
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: "var(--brass-dark)",
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  marginBottom: 6,
                }}
              >
                <Terminal size={12} />
                <span>让集群节点自动汇报空余磁盘与本地数据集：</span>
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  background: "#FFFDF8",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                  padding: "5px 8px",
                }}
              >
                <code className="font-mono" style={{ fontSize: 11.5, overflowX: "auto" }}>
                  npm run cli -- gpu sync
                </code>
                <button
                  type="button"
                  className={`btn btn-xs ${copiedSync ? "btn-pine" : "btn-secondary"}`}
                  aria-label={copiedSync ? "已复制算力同步命令" : "复制算力同步命令"}
                  title="复制命令"
                  onClick={async () => {
                    if (await copyToClipboard("npm run cli -- gpu sync")) {
                      setCopiedSync(true);
                      window.setTimeout(() => setCopiedSync(false), 1800);
                    }
                  }}
                >
                  {copiedSync ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
