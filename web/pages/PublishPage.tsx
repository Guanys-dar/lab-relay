import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Plus,
  Send,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  evaluateReadiness,
  parseRelayYaml,
  scanForSecretsAndPaths,
  serializeRelayYaml,
  type Quest,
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
import { createSampleYaml } from "../lib/templates";

const AGENT_DRAFT_PROMPT =
  "帮我检查代码并跑完小样本冒烟，生成不含密钥与本机路径的 relay.yaml，然后调用 relay_draft 推送草稿并把网页链接发我。";

export function PublishPage({ query }: { query: URLSearchParams }) {
  const { user, quests, refreshQuests, pushToast } = useApp();

  const editId = query.get("edit");
  const fromId = query.get("from");

  const [topTab, setTopTab] = useState<"drafts" | "yaml">(
    editId || fromId ? "yaml" : "drafts",
  );
  const [editingQuest, setEditingQuest] = useState<Quest | null>(null);
  const [yamlText, setYamlText] = useState<string>(() => createSampleYaml());

  const [pledgeSmoke, setPledgeSmoke] = useState(false);
  const [pledgeDeps, setPledgeDeps] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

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
        setYamlText(serializeRelayYaml(cleanManifest));
        setTopTab("yaml");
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

  // Live YAML parse + 4-guardrail & 2-pledge readiness + raw comment leak scan
  const parsedState = useMemo(() => {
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

    const base = evaluateReadiness(parsed.manifest, {
      codeDebuggedAndSmokePassed: pledgeSmoke,
      dependenciesAccessible: pledgeDeps,
    });
    const rawSecrets = rawFindings.filter((f) => f.kind === "secret");
    const rawPaths = rawFindings.filter((f) => f.kind === "local_path");

    const mergedChecks = base.checks.map((chk) => {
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

    const blockers = mergedChecks.filter((c) => c.severity === "blocker" && !c.passed);
    const warnings = mergedChecks.filter((c) => c.severity === "warning" && !c.passed);

    return {
      valid: true as const,
      errors: [] as string[],
      manifest: parsed.manifest,
      readiness: {
        ready: blockers.length === 0,
        checks: mergedChecks,
        blockers,
        warnings,
        findings: rawFindings.length > 0 ? rawFindings : base.findings,
      },
      rawFindings,
    };
  }, [yamlText, pledgeSmoke, pledgeDeps]);

  if (!user) return null;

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
    if (!parsedState.valid || !parsedState.manifest) {
      pushToast("error", "请先修正 YAML 解析错误");
      return;
    }
    if (publishImmediately && !parsedState.readiness?.ready) {
      pushToast("error", "尚有未通过的发布护栏检查或未勾选两项承诺");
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
          yaml: yamlText,
          pledges,
          version: editingQuest.version,
        });
        savedQuest = res.quest;
      } else {
        const res = await api.createQuest({ yaml: yamlText, pledges });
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
        pushToast(
          "success",
          editingQuest ? `已保存对 ${savedQuest.id} 的修改` : `草稿 ${savedQuest.id} 已保存`,
        );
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
            推荐让随行 Agent 通过远程 MCP 调用 relay_draft 推草稿，再在网页落印发布；也可直接粘贴 relay.yaml 创建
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
          aria-selected={topTab === "yaml"}
          className={`scroll-tab ${topTab === "yaml" ? "active" : ""}`}
          onClick={() => setTopTab("yaml")}
        >
          粘贴 relay.yaml 快速创建草稿
        </button>
      </div>

      {topTab === "drafts" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {/* Compact 3-Step Roman-Numeral Guide (Remote MCP First) */}
          <section className="parchment-sheet" style={{ padding: "20px 22px" }}>
            <div className="steps-3-grid">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="roman-medallion">
                    <span>I</span>
                  </span>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    接入远程 MCP（15 秒免安装）
                  </strong>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  无需克隆本仓库或安装 CLI，在 Claude Code / Cursor / Antigravity 中直接接入远程{" "}
                  <code className="font-mono">/mcp</code> 端点即可。
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => navigate("/agent")}
                >
                  <span>前往配置远程 MCP</span>
                  <ArrowRight size={12} />
                </button>
              </div>

              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="roman-medallion">
                    <span>II</span>
                  </span>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    让 Agent 冒烟并推草稿
                  </strong>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  在实验仓库对你的 Coding Agent 说一句，自动跑冒烟并调用{" "}
                  <code className="font-mono">relay_draft</code>：
                </p>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    background: "var(--bg-ledger)",
                    border: "1px solid var(--border-default)",
                    borderRadius: 3,
                    padding: "5px 8px",
                  }}
                >
                  <span style={{ fontSize: 12, color: "var(--ink-primary)", lineHeight: 1.4 }}>
                    「跑完冒烟后用 relay_draft 推送草稿」
                  </span>
                  <button
                    type="button"
                    className={`btn btn-xs ${copiedPrompt ? "btn-pine" : "btn-secondary"}`}
                    style={{ height: 22, padding: "0 6px", flexShrink: 0 }}
                    aria-label={copiedPrompt ? "已复制给 Agent 的指令" : "复制给 Agent 的起草指令"}
                    title="复制给 Agent 的起草指令"
                    onClick={async () => {
                      if (await copyToClipboard(AGENT_DRAFT_PROMPT)) {
                        setCopiedPrompt(true);
                        window.setTimeout(() => setCopiedPrompt(false), 1800);
                      }
                    }}
                  >
                    {copiedPrompt ? <Check size={11} /> : <Copy size={11} />}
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
                  在下方草稿箱打开预览，勾选两项承诺，点「正式发布」即可挂榜。也可先下载示例模板：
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
                  setTopTab("yaml");
                }}
              >
                <Plus size={14} />
                <span>粘贴 relay.yaml 起草</span>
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
                  可让随行 Agent 通过远程 MCP 调用 <code className="font-mono">relay_draft</code>{" "}
                  推送草稿，或直接粘贴 <code className="font-mono">relay.yaml</code> 创建。
                </p>
                <div
                  style={{
                    display: "inline-flex",
                    gap: 10,
                    flexWrap: "wrap",
                    justifyContent: "center",
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => navigate("/agent")}
                  >
                    15 秒接入远程 MCP
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setTopTab("yaml")}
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
                              <span className="pill pill-pine">✓ 4 项护栏全部就绪</span>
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
        /* Tab B: Paste relay.yaml Creator + Live 4-Guardrail & 2-Pledge Readiness Panel */
        <div className="publish-editor-layout">
          <section className="parchment-sheet" style={{ padding: 20 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 10,
                paddingBottom: 12,
                marginBottom: 14,
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <FileCode2 size={16} color="var(--brass-dark)" />
                <strong className="font-serif" style={{ fontSize: 15.5 }}>
                  relay.yaml 规格正文
                </strong>
              </div>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => setYamlText(createSampleYaml())}
                >
                  填入标准模板
                </button>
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
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => downloadTextFile("relay.yaml", yamlText)}
                >
                  <Download size={12} />
                  <span>下载</span>
                </button>
              </div>
            </div>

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
          </section>

          {/* Right Sticky Steward Readiness & Leak Scanner */}
          <aside style={{ position: "sticky", top: 84 }}>
            <div className="parchment-sheet desk-card turn-border">
              <div className="counter-head">
                <h2 className="counter-title">执事核验账单</h2>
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

              {parsedState.readiness && (
                <div style={{ display: "flex", flexDirection: "column", gap: 7, marginBottom: 14 }}>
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
                          <CheckCircle2
                            size={14}
                            color="var(--pine)"
                            style={{ flexShrink: 0, marginTop: 2 }}
                          />
                        ) : chk.severity === "blocker" ? (
                          <XCircle
                            size={14}
                            color="var(--crimson)"
                            style={{ flexShrink: 0, marginTop: 2 }}
                          />
                        ) : (
                          <AlertTriangle
                            size={14}
                            color="var(--ochre)"
                            style={{ flexShrink: 0, marginTop: 2 }}
                          />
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
                  {saving ? "保存中…" : editingQuest ? "保存草稿修改" : "存为草稿"}
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}
