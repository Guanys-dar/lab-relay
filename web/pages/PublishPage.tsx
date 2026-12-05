import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Layers,
  Plus,
  Send,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  evaluateReadiness,
  parseRelayYaml,
  scanForSecretsAndPaths,
  serializeRelayYaml,
  type DeliverKind,
  type Dependency,
  type DependencyKind,
  type Quest,
  type QuestMode,
  type RelayManifest,
} from "../../shared";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { ReuseRibbon, WaxSeal } from "../components/GuildSvg";
import {
  copyToClipboard,
  downloadTextFile,
  formatRelativeTime,
} from "../lib/format";
import { navigate, questPath } from "../lib/router";
import { createEmptyManifest, createSampleManifest, createSampleYaml } from "../lib/templates";

export function PublishPage({ query }: { query: URLSearchParams }) {
  const { user, users, quests, refreshQuests, pushToast } = useApp();

  const editId = query.get("edit");
  const fromId = query.get("from");

  const [topTab, setTopTab] = useState<"drafts" | "manual">(
    editId || fromId ? "manual" : "drafts",
  );
  const [editorMode, setEditorMode] = useState<"yaml" | "form">("yaml");

  const [editingQuest, setEditingQuest] = useState<Quest | null>(null);
  const [yamlText, setYamlText] = useState<string>(() => createSampleYaml());
  const [manifest, setManifest] = useState<RelayManifest>(() => createSampleManifest());

  const [pledgeSmoke, setPledgeSmoke] = useState(false);
  const [pledgeDeps, setPledgeDeps] = useState(false);

  const [saving, setSaving] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  // Load quest when `?edit=<id>` or `?from=<id>` is present
  useEffect(() => {
    const targetId = editId || fromId;
    if (!targetId) {
      setEditingQuest(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.getQuest(targetId);
        if (cancelled) return;
        const { revision: _r, commandsRedacted: _c, ...cleanManifest } = res.quest.spec;
        if (editId) {
          setEditingQuest(res.quest);
          setPledgeSmoke(res.quest.pledges.codeDebuggedAndSmokePassed);
          setPledgeDeps(res.quest.pledges.dependenciesAccessible);
        } else {
          setEditingQuest(null);
          cleanManifest.title = `${cleanManifest.title}（副本）`;
        }
        setManifest(cleanManifest);
        setYamlText(serializeRelayYaml(cleanManifest));
        setTopTab("manual");
      } catch (err) {
        if (!cancelled) {
          pushToast("error", formatApiError(err).message);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [editId, fromId, pushToast]);

  const myDrafts = useMemo(
    () =>
      user
        ? quests
            .filter((q) => q.state === "draft" && q.ownerId === user.id)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        : [],
    [quests, user],
  );

  // Live YAML parsing & readiness evaluation
  const parsedState = useMemo(() => {
    if (editorMode === "yaml") {
      const parsed = parseRelayYaml(yamlText);
      const rawFindings = scanForSecretsAndPaths(yamlText);
      if (!parsed.ok) {
        return {
          valid: false as const,
          errors: parsed.errors,
          manifest: null,
          readiness: null,
          rawFindings,
        };
      }
      const baseReadiness = evaluateReadiness(parsed.manifest, {
        codeDebuggedAndSmokePassed: pledgeSmoke,
        dependenciesAccessible: pledgeDeps,
      });

      // Also enforce raw YAML findings (e.g., secrets or local paths written inside YAML # comments)
      const rawSecrets = rawFindings.filter((f) => f.kind === "secret");
      const rawPaths = rawFindings.filter((f) => f.kind === "local_path");
      const mergedChecks = baseReadiness.checks.map((chk) => {
        if (chk.id === "no_secret_leaks" && rawSecrets.length > 0 && chk.passed) {
          return {
            ...chk,
            passed: false,
            detail: `在 YAML 原文（含注释）检测到 ${rawSecrets.length} 处疑似密钥泄露：${rawSecrets
              .map((f) => `${f.rule}(${f.match})`)
              .join("、")}`,
          };
        }
        if (chk.id === "no_hardcoded_local_paths" && rawPaths.length > 0 && chk.passed) {
          return {
            ...chk,
            passed: false,
            detail: `在 YAML 原文（含注释）检测到 ${rawPaths.length} 处本机路径：${rawPaths
              .map((f) => f.match)
              .join("、")}`,
          };
        }
        return chk;
      });
      const mergedBlockers = mergedChecks.filter((c) => c.severity === "blocker" && !c.passed);
      const mergedWarnings = mergedChecks.filter((c) => c.severity === "warning" && !c.passed);
      const readiness = {
        ready: mergedBlockers.length === 0,
        checks: mergedChecks,
        blockers: mergedBlockers,
        warnings: mergedWarnings,
        findings: rawFindings.length > 0 ? rawFindings : baseReadiness.findings,
      };

      return {
        valid: true as const,
        errors: [] as string[],
        manifest: parsed.manifest,
        readiness,
        rawFindings,
      };
    }

    const readiness = evaluateReadiness(manifest, {
      codeDebuggedAndSmokePassed: pledgeSmoke,
      dependenciesAccessible: pledgeDeps,
    });
    return {
      valid: true as const,
      errors: [] as string[],
      manifest,
      readiness,
      rawFindings: readiness.findings,
    };
  }, [editorMode, yamlText, manifest, pledgeSmoke, pledgeDeps]);

  if (!user) return null;

  const switchEditorMode = (next: "yaml" | "form") => {
    if (next === editorMode) return;
    if (next === "form") {
      const parsed = parseRelayYaml(yamlText);
      if (parsed.ok) {
        setManifest(parsed.manifest);
      } else {
        pushToast("warn", "当前 YAML 存在语法或必填项错误，已保留最近一次有效表单内容");
      }
    } else {
      setYamlText(serializeRelayYaml(manifest));
    }
    setEditorMode(next);
  };

  const handleDeleteDraft = async (draft: Quest) => {
    if (!window.confirm(`确定删除草稿「${draft.spec.title}」吗？`)) return;
    try {
      await api.deleteDraftQuest(draft.id);
      await refreshQuests();
      pushToast("success", `已删除草稿 ${draft.id}`);
    } catch (err) {
      pushToast("error", formatApiError(err).message);
    }
  };

  const handleSave = async (publishImmediately: boolean) => {
    const activeManifest = parsedState.manifest;
    if (!activeManifest) {
      pushToast("error", "请先修正 YAML 解析错误");
      return;
    }
    if (publishImmediately && !parsedState.readiness?.ready) {
      pushToast("error", "尚有未通过的发布检查项或未勾选承诺");
      return;
    }

    setSaving(true);
    try {
      const pledges = {
        codeDebuggedAndSmokePassed: pledgeSmoke,
        dependenciesAccessible: pledgeDeps,
      };
      let savedQuest: Quest;
      if (editingQuest) {
        const res = await api.updateQuest(editingQuest.id, {
          ...(editorMode === "yaml" ? { yaml: yamlText } : { manifest: activeManifest }),
          pledges,
          version: editingQuest.version,
        });
        savedQuest = res.quest;
      } else {
        const res = await api.createQuest({
          ...(editorMode === "yaml" ? { yaml: yamlText } : { manifest: activeManifest }),
          pledges,
        });
        savedQuest = res.quest;
      }

      if (publishImmediately && savedQuest.state === "draft") {
        const pubRes = await api.publishQuest(savedQuest.id, {
          pledges,
          version: savedQuest.version,
        });
        savedQuest = pubRes.quest;
        pushToast("success", `委托 ${savedQuest.id} 已正式挂上委托板！`);
      } else {
        pushToast("success", editingQuest ? `已保存对 ${savedQuest.id} 的修改` : `草稿 ${savedQuest.id} 已保存`);
      }

      await refreshQuests();
      navigate(questPath(savedQuest.id));
    } catch (err) {
      const { message, next } = formatApiError(err);
      pushToast("error", message, next);
    } finally {
      setSaving(false);
    }
  };

  const updateDep = (idx: number, patch: Partial<Dependency>) => {
    setManifest((prev) => ({
      ...prev,
      inputs: prev.inputs.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const peerUsers = users.filter((u) => u.id !== user.id);

  return (
    <main className="page-shell">
      {/* Carved Wooden Header Plaque */}
      <div className="board-wood-plaque" style={{ marginBottom: 16 }}>
        <span className="plaque-stud tl" aria-hidden="true" />
        <span className="plaque-stud tr" aria-hidden="true" />
        <span className="plaque-stud bl" aria-hidden="true" />
        <span className="plaque-stud br" aria-hidden="true" />
        <div className="plaque-title-group">
          <h1 className="plaque-title">
            {editingQuest ? `修订委托卷轴 ${editingQuest.id}` : "拟定悬赏委托卷轴"}
          </h1>
          <span className="plaque-sub">
            推荐由本地 Agent 扫描仓库推草稿，再在网页落印发布；也可直接填写或粘贴 relay.yaml
          </span>
        </div>
      </div>

      {/* Top Tabs */}
      <div className="scroll-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={topTab === "drafts"}
          className={`scroll-tab ${topTab === "drafts" ? "active" : ""}`}
          onClick={() => setTopTab("drafts")}
        >
          Agent 起草与草稿箱 ({myDrafts.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={topTab === "manual"}
          className={`scroll-tab ${topTab === "manual" ? "active" : ""}`}
          onClick={() => setTopTab("manual")}
        >
          手动填写 / 粘贴 relay.yaml 创建
        </button>
      </div>

      {topTab === "drafts" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {/* Compact 3-Step Roman-Numeral Horizontal Guide */}
          <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
            <div className="steps-3-grid">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="roman-medallion">
                    <span>I</span>
                  </span>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    准备轻量 relay.yaml
                  </strong>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  在实验仓库根目录执行 <code className="font-mono">npm run cli -- init</code>{" "}
                  或下载示例模板，写清目标、数据集 ID、冒烟命令与验收点。
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => downloadTextFile("relay.yaml", createSampleYaml())}
                >
                  <Download size={12} />
                  <span>下载示例 relay.yaml</span>
                </button>
              </div>

              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="roman-medallion">
                    <span>II</span>
                  </span>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    本地预检并推送草稿
                  </strong>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  终端或 Coding Agent 一键跑本地冒烟、扫描密钥与绝对路径并推送草稿到平台：
                </p>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    background: "var(--bg-ledger)",
                    border: "1px solid var(--border-default)",
                    borderRadius: 3,
                    padding: "4px 8px",
                    maxWidth: "100%",
                  }}
                >
                  <code className="font-mono" style={{ fontSize: 11.5, overflowX: "auto" }}>
                    npm run cli -- draft --run-smoke
                  </code>
                  <button
                    type="button"
                    className={`btn btn-xs ${copiedCmd ? "btn-pine" : "btn-secondary"}`}
                    style={{ height: 22, padding: "0 6px" }}
                    aria-label={copiedCmd ? "已复制预检推送命令" : "复制预检推送命令"}
                    title="复制命令"
                    onClick={async () => {
                      if (await copyToClipboard("npm run cli -- draft --run-smoke")) {
                        setCopiedCmd(true);
                        window.setTimeout(() => setCopiedCmd(false), 1800);
                      }
                    }}
                  >
                    {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                  </button>
                </div>
              </div>

              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="roman-medallion">
                    <span>III</span>
                  </span>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    网页核对就绪后落印
                  </strong>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  在下方草稿箱打开预览，确认两项人类承诺，点击「正式发布」即可挂上委托板。
                </p>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  style={{ color: "var(--crimson)", padding: "0 2px" }}
                  onClick={() => navigate("/agent")}
                >
                  <span>尚未配置 CLI / MCP？前往「接入 Agent」</span>
                  <ArrowRight size={12} />
                </button>
              </div>
            </div>
          </section>

          {/* My Drafts List */}
          <section>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 12,
              }}
            >
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                我的草稿
              </h2>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setEditingQuest(null);
                  setTopTab("manual");
                }}
              >
                <Plus size={14} />
                <span>手动起草新委托</span>
              </button>
            </div>

            {myDrafts.length === 0 ? (
              <div
                className="parchment-sheet"
                style={{ padding: "40px 24px", textAlign: "center" }}
              >
                <div className="font-serif" style={{ fontSize: 16, fontWeight: 700 }}>
                  草稿箱为空
                </div>
                <p style={{ margin: "6px 0 16px", fontSize: 13, color: "var(--ink-muted)" }}>
                  可以通过本地 CLI/MCP 推送一份新草稿，或者直接在线填写 / 粘贴 relay.yaml 创建。
                </p>
                <div style={{ display: "inline-flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => navigate("/agent")}
                  >
                    查看接入 Agent 指南
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setTopTab("manual")}
                  >
                    直接粘贴 relay.yaml 创建
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {myDrafts.map((draft) => {
                  const rep = evaluateReadiness(draft.spec, draft.pledges);
                  const nonPledgeBlockers = rep.blockers.filter(
                    (b) => !b.id.startsWith("pledge_"),
                  );
                  const hasLeak = rep.findings.length > 0;
                  return (
                    <div
                      key={draft.id}
                      className="parchment-sheet"
                      style={{
                        padding: "14px 18px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: 12,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                        <WaxSeal state="draft" size="mini" />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
                            <span className="font-mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                              {draft.id}
                            </span>
                            {(draft.reusesEnvFrom || draft.parentQuestId) && (
                              <ReuseRibbon label="复用环境" />
                            )}
                            {hasLeak ? (
                              <span className="pill pill-crimson">⚠ 检测到密钥或本机路径风险</span>
                            ) : nonPledgeBlockers.length === 0 ? (
                              <span className="pill pill-pine">✓ 规格检查全部就绪</span>
                            ) : (
                              <span className="pill pill-ochre">
                                缺 {nonPledgeBlockers.length} 项必填规格
                              </span>
                            )}
                          </div>
                          <div
                            className="font-serif"
                            style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}
                          >
                            {draft.spec.title || "未命名草稿"}
                          </div>
                          <div style={{ fontSize: 12.5, color: "var(--ink-muted)", marginTop: 3 }}>
                            更新于 {formatRelativeTime(draft.updatedAt)} ·{" "}
                            <span className="font-mono">
                              {draft.spec.gpu.type} ×{draft.spec.gpu.count}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => navigate(questPath(draft.id))}
                        >
                          <span>打开核对并发布</span>
                          <ArrowRight size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => navigate(`/new?edit=${encodeURIComponent(draft.id)}`)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-ghost btn-sm"
                          onClick={() => void handleDeleteDraft(draft)}
                          title="删除草稿"
                          aria-label={`删除草稿 ${draft.id}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Tab B: Manual Form / Paste relay.yaml Creator with Live Validation & Secret Scan */
        <div className="publish-editor-layout">
          {/* Left Editor */}
          <section className="parchment-sheet" style={{ padding: 20 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 10,
                paddingBottom: 14,
                marginBottom: 16,
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${editorMode === "yaml" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => switchEditorMode("yaml")}
                >
                  <FileCode2 size={14} />
                  <span>粘贴 relay.yaml</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${editorMode === "form" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => switchEditorMode("form")}
                >
                  <Sparkles size={14} />
                  <span>表单引导填写</span>
                </button>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => {
                    const sample = createSampleManifest();
                    setManifest(sample);
                    setYamlText(serializeRelayYaml(sample));
                  }}
                >
                  填入标准模板
                </button>
                {editorMode === "yaml" && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      const p = parseRelayYaml(yamlText);
                      if (p.ok) {
                        setYamlText(serializeRelayYaml(p.manifest));
                        pushToast("success", "YAML 已规范化整理");
                      } else {
                        pushToast("error", p.errors[0]);
                      }
                    }}
                  >
                    格式化 YAML
                  </button>
                )}
                {editorMode === "form" && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setManifest(createEmptyManifest())}
                  >
                    清空表单
                  </button>
                )}
              </div>
            </div>

            {editorMode === "yaml" ? (
              <div>
                <textarea
                  className="yaml-editor-textarea"
                  spellCheck={false}
                  value={yamlText}
                  onChange={(e) => setYamlText(e.target.value)}
                  aria-label="relay.yaml 编辑器"
                />
                {!parsedState.valid && (
                  <div className="alert-bar alert-crimson" style={{ marginTop: 12 }}>
                    <XCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                    <div>
                      <strong>YAML 解析或字段校验未通过：</strong>
                      <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                        {parsedState.errors.map((e, i) => (
                          <li key={i}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Guided 5-Section Form */
              <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                {/* 1. 基本目标与指名 */}
                <div>
                  <h3 className="font-serif" style={{ margin: "0 0 10px", fontSize: 15 }}>
                    ① 基本目标与可见范围
                  </h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div>
                      <label className="field-label">委托标题</label>
                      <input
                        className="input"
                        placeholder="如：ViT-B LoRA rank=8 消融实验"
                        value={manifest.title}
                        onChange={(e) => setManifest({ ...manifest, title: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="field-label">一句话实验目标</label>
                      <input
                        className="input"
                        placeholder="简明说明要验证的假设或要补齐的论文表格"
                        value={manifest.goal}
                        onChange={(e) => setManifest({ ...manifest, goal: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="field-label">背景上下文</label>
                      <textarea
                        className="textarea"
                        rows={2}
                        placeholder="说明本地已验证的部分及本次为何需要更大算力"
                        value={manifest.context}
                        onChange={(e) => setManifest({ ...manifest, context: e.target.value })}
                      />
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
                      <div>
                        <label className="field-label">截止日期</label>
                        <input
                          type="date"
                          className="input font-mono"
                          value={manifest.deadline.slice(0, 10)}
                          onChange={(e) => setManifest({ ...manifest, deadline: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">委托方式</label>
                        <select
                          className="select"
                          value={manifest.mode}
                          onChange={(e) =>
                            setManifest({
                              ...manifest,
                              mode: e.target.value as QuestMode,
                              targetUserId:
                                e.target.value === "directed"
                                  ? manifest.targetUserId || peerUsers[0]?.id
                                  : undefined,
                            })
                          }
                        >
                          <option value="open">开放委托（全员可见）</option>
                          <option value="directed">指名委托（仅双方可见）</option>
                        </select>
                      </div>
                      {manifest.mode === "directed" ? (
                        <div>
                          <label className="field-label">指名给哪位同门</label>
                          <select
                            className="select"
                            value={manifest.targetUserId ?? ""}
                            onChange={(e) =>
                              setManifest({ ...manifest, targetUserId: e.target.value })
                            }
                          >
                            <option value="">请选择同门</option>
                            {peerUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.displayName} ({u.username})
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div>
                          <label className="field-label">致谢说明（可选）</label>
                          <input
                            className="input"
                            placeholder="如：论文致谢，回校请喝咖啡"
                            value={manifest.thanks ?? ""}
                            onChange={(e) => setManifest({ ...manifest, thanks: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* 2. 算力与预估依据 */}
                <div style={{ paddingTop: 14, borderTop: "1px solid var(--border-subtle)" }}>
                  <h3 className="font-serif" style={{ margin: "0 0 10px", fontSize: 15 }}>
                    ② 算力需求与实测预估依据
                  </h3>
                  <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.7fr 0.8fr 0.8fr", gap: 8, marginBottom: 10 }}>
                    <div>
                      <label className="field-label">期望显卡型号</label>
                      <input
                        className="input font-mono"
                        value={manifest.gpu.type}
                        onChange={(e) =>
                          setManifest({ ...manifest, gpu: { ...manifest.gpu, type: e.target.value } })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">卡数</label>
                      <input
                        type="number"
                        min={1}
                        className="input font-mono"
                        value={manifest.gpu.count}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, count: Number(e.target.value) || 1 },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">单卡显存 GB</label>
                      <input
                        type="number"
                        min={1}
                        className="input font-mono"
                        value={manifest.gpu.vramGb}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, vramGb: Number(e.target.value) || 24 },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">需要磁盘 GB</label>
                      <input
                        type="number"
                        min={1}
                        className="input font-mono"
                        value={manifest.gpu.diskGb}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, diskGb: Number(e.target.value) || 50 },
                          })
                        }
                      />
                    </div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.4fr", gap: 8, marginBottom: 10 }}>
                    <div>
                      <label className="field-label">预计运行时长 (h)</label>
                      <input
                        type="number"
                        min={0.5}
                        step={0.5}
                        className="input font-mono"
                        value={manifest.gpu.estHours}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, estHours: Number(e.target.value) || 1 },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">上限时长 (h)</label>
                      <input
                        type="number"
                        min={0.5}
                        step={0.5}
                        className="input font-mono"
                        value={manifest.gpu.maxHours}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, maxHours: Number(e.target.value) || 2 },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">预计人工投入</label>
                      <input
                        className="input"
                        placeholder="如：约 15 分钟"
                        value={manifest.gpu.humanEffort}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            gpu: { ...manifest.gpu, humanEffort: e.target.value },
                          })
                        }
                      />
                    </div>
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <label className="field-label">实测预估依据（至少 12 字）</label>
                    <input
                      className="input"
                      placeholder="如：单卡 4090 实测 0.64s/step，4×A100 折算约 12 小时"
                      value={manifest.gpu.basis}
                      onChange={(e) =>
                        setManifest({ ...manifest, gpu: { ...manifest.gpu, basis: e.target.value } })
                      }
                    />
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={manifest.gpu.resumable}
                      onChange={(e) =>
                        setManifest({
                          ...manifest,
                          gpu: { ...manifest.gpu, resumable: e.target.checked },
                        })
                      }
                    />
                    <span>支持断点续跑（预计超过 8 小时的任务必填）</span>
                  </label>
                </div>

                {/* 3. 数据依赖 */}
                <div style={{ paddingTop: 14, borderTop: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <h3 className="font-serif" style={{ margin: 0, fontSize: 15 }}>
                      ③ 公共标准数据集 / 私有依赖
                    </h3>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() =>
                        setManifest({
                          ...manifest,
                          inputs: [
                            ...manifest.inputs,
                            {
                              kind: "public_dataset",
                              id: "imagenet-1k",
                              version: "2024",
                              sizeGb: 150,
                              sizeLabel: "150 GB",
                            },
                          ],
                        })
                      }
                    >
                      <Plus size={12} />
                      <span>添加依赖</span>
                    </button>
                  </div>
                  {manifest.inputs.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      暂无外部数据依赖，可点击右上角添加公共数据集（命中同门本地缓存）或私有数据。
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {manifest.inputs.map((dep, idx) => (
                        <div
                          key={idx}
                          style={{
                            padding: 10,
                            background: "var(--bg-parchment-tint)",
                            border: "1px solid var(--border-subtle)",
                            borderRadius: 3,
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "grid", gridTemplateColumns: "130px 1fr 90px 90px auto", gap: 6 }}>
                            <select
                              className="select input-sm"
                              value={dep.kind}
                              onChange={(e) =>
                                updateDep(idx, { kind: e.target.value as DependencyKind })
                              }
                            >
                              <option value="public_dataset">公共数据集</option>
                              <option value="private_data">私有数据</option>
                            </select>
                            <input
                              className="input input-sm font-mono"
                              placeholder="标准 ID，如 imagenet-1k"
                              value={dep.id}
                              onChange={(e) => updateDep(idx, { id: e.target.value })}
                            />
                            <input
                              className="input input-sm font-mono"
                              placeholder="版本"
                              value={dep.version}
                              onChange={(e) => updateDep(idx, { version: e.target.value })}
                            />
                            <input
                              className="input input-sm font-mono"
                              placeholder="如 150 GB"
                              value={dep.sizeLabel}
                              onChange={(e) => updateDep(idx, { sizeLabel: e.target.value })}
                            />
                            <button
                              type="button"
                              className="btn btn-danger-ghost btn-xs"
                              title="删除依赖"
                              aria-label="删除此条数据依赖"
                              onClick={() =>
                                setManifest({
                                  ...manifest,
                                  inputs: manifest.inputs.filter((_, i) => i !== idx),
                                })
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                          {dep.kind === "private_data" && (
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                              <input
                                className="input input-sm font-mono"
                                placeholder="私有地址 URI（接取前自动脱敏）"
                                value={dep.uri ?? ""}
                                onChange={(e) => updateDep(idx, { uri: e.target.value })}
                              />
                              <input
                                className="input input-sm"
                                placeholder="获取/授权说明（接取前自动脱敏）"
                                value={dep.access ?? ""}
                                onChange={(e) => updateDep(idx, { access: e.target.value })}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 4. 仓库、命令与冒烟参考 */}
                <div style={{ paddingTop: 14, borderTop: "1px solid var(--border-subtle)" }}>
                  <h3 className="font-serif" style={{ margin: "0 0 10px", fontSize: 15 }}>
                    ④ 仓库、环境、命令与冒烟参考
                  </h3>
                  <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 8, marginBottom: 10 }}>
                    <div>
                      <label className="field-label">代码仓库地址</label>
                      <input
                        className="input font-mono"
                        placeholder="https://github.com/..."
                        value={manifest.repoUrl}
                        onChange={(e) => setManifest({ ...manifest, repoUrl: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="field-label">固定 Commit SHA（7–40 位）</label>
                      <input
                        className="input font-mono"
                        placeholder="3f2a9c1b4d8e"
                        value={manifest.commit}
                        onChange={(e) => setManifest({ ...manifest, commit: e.target.value })}
                      />
                    </div>
                  </div>
                  <div style={{ marginBottom: 10 }}>
                    <label className="field-label">运行环境说明</label>
                    <input
                      className="input font-mono"
                      value={manifest.env}
                      onChange={(e) => setManifest({ ...manifest, env: e.target.value })}
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div>
                      <label className="field-label">冒烟命令（commands.smoke）</label>
                      <input
                        className="input font-mono"
                        value={manifest.commands.smoke}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            commands: { ...manifest.commands, smoke: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">正式运行命令（commands.run）</label>
                      <input
                        className="input font-mono"
                        value={manifest.commands.run}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            commands: { ...manifest.commands, run: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">冒烟参考区间（smokeRef.summary）</label>
                      <input
                        className="input"
                        placeholder="如：50 step loss 在 4.2–5.0，单步 0.6s 左右"
                        value={manifest.smokeRef.summary}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            smokeRef: { ...manifest.smokeRef, summary: e.target.value },
                          })
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* 5. 验收与交付 */}
                <div style={{ paddingTop: 14, borderTop: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <h3 className="font-serif" style={{ margin: 0, fontSize: 15 }}>
                      ⑤ 验收清单与交付约定
                    </h3>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() =>
                        setManifest({
                          ...manifest,
                          acceptance: [...manifest.acceptance, { text: "", check: "" }],
                        })
                      }
                    >
                      <Plus size={12} />
                      <span>添加验收点</span>
                    </button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                    {manifest.acceptance.map((item, idx) => (
                      <div key={idx} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}>
                        <input
                          className="input input-sm"
                          placeholder="验收项描述"
                          value={item.text}
                          onChange={(e) =>
                            setManifest({
                              ...manifest,
                              acceptance: manifest.acceptance.map((a, i) =>
                                i === idx ? { ...a, text: e.target.value } : a,
                              ),
                            })
                          }
                        />
                        <input
                          className="input input-sm font-mono"
                          placeholder="可核验 check 条件"
                          value={item.check ?? ""}
                          onChange={(e) =>
                            setManifest({
                              ...manifest,
                              acceptance: manifest.acceptance.map((a, i) =>
                                i === idx ? { ...a, check: e.target.value } : a,
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-danger-ghost btn-xs"
                          disabled={manifest.acceptance.length <= 1}
                          title="删除验收项"
                          aria-label="删除此条验收项"
                          onClick={() =>
                            setManifest({
                              ...manifest,
                              acceptance: manifest.acceptance.filter((_, i) => i !== idx),
                            })
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "130px 1fr 1fr", gap: 8 }}>
                    <div>
                      <label className="field-label">交付方式</label>
                      <select
                        className="select input-sm"
                        value={manifest.deliver.kind}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            deliver: { ...manifest.deliver, kind: e.target.value as DeliverKind },
                          })
                        }
                      >
                        <option value="pr">GitHub PR</option>
                        <option value="link">结果链接</option>
                        <option value="other">其他约定</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label">交付去处（目标仓库或链接）</label>
                      <input
                        className="input input-sm font-mono"
                        value={manifest.deliver.target}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            deliver: { ...manifest.deliver, target: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">建议分支（可选）</label>
                      <input
                        className="input input-sm font-mono"
                        placeholder="results/exp-01"
                        value={manifest.deliver.branch ?? ""}
                        onChange={(e) =>
                          setManifest({
                            ...manifest,
                            deliver: { ...manifest.deliver, branch: e.target.value },
                          })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Right Sticky Live Readiness & Secret Leak Scanner */}
          <aside style={{ position: "sticky", top: 80 }}>
            <div className="parchment-sheet counter-card accent-crimson" style={{ padding: 18 }}>
              <div className="counter-head">
                <h2 className="counter-title">实时就绪与安全扫描</h2>
                {parsedState.readiness ? (
                  <span
                    className={`pill ${parsedState.readiness.ready ? "pill-pine" : "pill-ochre"}`}
                  >
                    {parsedState.readiness.ready
                      ? "可发布"
                      : `待补 ${parsedState.readiness.blockers.length} 项`}
                  </span>
                ) : (
                  <span className="pill pill-crimson">语法待修</span>
                )}
              </div>

              {/* Secret / Local Path Leak Detection Alert */}
              {parsedState.rawFindings.length > 0 && (
                <div className="alert-bar alert-crimson" style={{ marginBottom: 12 }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ fontSize: 12.5 }}>
                    <strong>拦截：检测到敏感密钥或本机绝对路径</strong>
                    <ul style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                      {parsedState.rawFindings.map((f, idx) => (
                        <li key={idx}>
                          <code className="font-mono">{f.field || f.rule}</code>：
                          <code className="font-mono">{f.match}</code> — {f.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* Checklist */}
              {parsedState.readiness && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
                  {parsedState.readiness.checks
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
                            <div style={{ fontSize: 11.5, marginTop: 2 }}>{chk.detail}</div>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {/* 2 Manual Pledges */}
              <div
                style={{
                  background: "var(--bg-parchment-tint)",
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
                  <span>代码已调通并过小样本冒烟，运行报错由我修复</span>
                </label>
                <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={pledgeDeps}
                    onChange={(e) => setPledgeDeps(e.target.checked)}
                    style={{ marginTop: 3 }}
                  />
                  <span>所有数据依赖有效，私有权限在接取后及时开放</span>
                </label>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {(!editingQuest || editingQuest.state === "draft") && (
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={saving || !parsedState.readiness?.ready}
                    onClick={() => void handleSave(true)}
                  >
                    <Send size={14} />
                    <span>{saving ? "发布中…" : "直接发布到委托板"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  disabled={saving || !parsedState.valid}
                  onClick={() => void handleSave(false)}
                >
                  {saving ? "保存中…" : editingQuest ? "保存修改" : "存为草稿"}
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}
