"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, CheckCircle2, ChevronDown, CircleHelp, Clock3, Code2, Copy, Cpu, FileText, Layers3, Loader2, LogOut, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Terminal, Users, X } from "lucide-react";

type User = { userId: string; displayName: string };
type Status = "open" | "claimed" | "running" | "submitted" | "completed" | "failed" | "cancelled";
type Task = { id: string; title: string; summary: string; codeUrl: string; codeRevision: string; datasetUrl: string; datasetRevision: string; environment: string; command: string; gpuType: string; gpuCount: number; vramGb: number; estimatedHours: number; maxHours: number; deadline?: string | null; resultRequirement: string; ownerId: string; ownerName: string; assigneeId: string | null; assigneeName: string | null; status: Status; createdAt: string; updatedAt: string; resultUrl: string | null; resultNote: string | null };
type TaskEvent = { id: string; taskId: string; actorName: string; type: string; body: string; createdAt: string };
type Action = "claim" | "start" | "release" | "submit" | "approve" | "request_changes" | "fail" | "reopen" | "cancel";
const statuses: Record<Status, string> = { open: "待接单", claimed: "已接单", running: "运行中", submitted: "待验收", completed: "已完成", failed: "运行失败", cancelled: "已取消" };
const actionNames: Record<Action, string> = { claim: "接下这个实验", start: "开始运行", release: "释放任务", submit: "提交实验结果", approve: "验收通过", request_changes: "请求补充", fail: "记录运行失败", reopen: "重新开放", cancel: "取消任务" };
const eventNames: Record<string, string> = { create: "发布了实验", created: "发布了实验", claim: "接下了实验", start: "开始运行", release: "释放了任务", submit: "提交了结果", approve: "完成验收", request_changes: "请求补充结果", fail: "记录了运行失败", reopen: "重新开放任务", cancel: "取消了任务" };

function dateLabel(value: string) { const d = new Date(value); return Number.isNaN(d.valueOf()) ? value : d.toLocaleDateString("zh-CN", { month: "short", day: "numeric" }); }
function dateTime(value: string) { const d = new Date(value); return Number.isNaN(d.valueOf()) ? value : d.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
function initials(name: string) { return name.slice(0, 1).toUpperCase(); }
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...options?.headers } });
  const body = await response.json().catch(() => ({})) as { error?: string | { message?: string }; message?: string };
  if (!response.ok) { const error = new Error(typeof body.error === "string" ? body.error : body.error?.message || body.message || "暂时无法完成操作，请重试。"); Object.assign(error, { status: response.status }); throw error; }
  return body as T;
}
function Badge({ status }: { status: Status }) { return <span className={`badge badge-${status}`}><i />{statuses[status]}</span>; }
function Dialog({ children, title, subtitle, onClose, wide = false, closeDisabled = false }: { children: ReactNode; title: string; subtitle?: string; onClose: () => void; wide?: boolean; closeDisabled?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); const prev = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = prev; dialog?.close(); }; }, []);
  return <dialog ref={ref} className={`modal ${wide ? "modal-wide" : ""}`} onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }} aria-labelledby="dialog-title"><div className="modal-header"><div><h2 id="dialog-title">{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" onClick={onClose} disabled={closeDisabled} aria-label="关闭弹窗"><X size={20} /></button></div>{children}</dialog>;
}
function Field({ label, hint, children, full = false }: { label: string; hint?: string; children: ReactNode; full?: boolean }) { return <label className={`field ${full ? "field-full" : ""}`}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
const defaultTemplate = { title: "", summary: "", gpuCount: 1, vramGb: 24, estimatedHours: 4, maxHours: 8, resultRequirement: "运行日志、各项评估指标、实际配置及 checkpoint 链接" };
const templates = {
  finetune: { ...defaultTemplate, title: "模型微调实验", summary: "在指定数据集上完成模型微调，记录训练损失和评估指标。", gpuCount: 1, vramGb: 24, estimatedHours: 8, maxHours: 12 },
  evaluation: { ...defaultTemplate, title: "模型评估实验", summary: "按指定配置运行评估脚本，汇总各项指标和原始输出。", estimatedHours: 2, maxHours: 4, resultRequirement: "评估日志、指标汇总、实际配置及原始输出链接" },
};

export default function Home() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [scope, setScope] = useState<"all" | "mine" | "accepted">("all");
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [vram, setVram] = useState("all");
  const [publishing, setPublishing] = useState(false);
  const [template, setTemplate] = useState(defaultTemplate);
  const [help, setHelp] = useState(false);
  const [selected, setSelected] = useState<Task | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequest = useRef(0);
  const [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const [toast, setToast] = useState("");
  const [identityOpen, setIdentityOpen] = useState(false);
  const [identityTab, setIdentityTab] = useState<"create" | "restore">("create");
  const [identityBusy, setIdentityBusy] = useState(false);
  const [identityError, setIdentityError] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryCopied, setRecoveryCopied] = useState(false);
  const [createdIdentity, setCreatedIdentity] = useState<User | null>(null);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [identityNext, setIdentityNext] = useState<{ kind: "publish"; template: typeof defaultTemplate } | { kind: "claim"; task: Task } | { kind: "scope"; scope: "mine" | "accepted" } | null>(null);
  const refreshRequest = useRef(0);
  const refresh = useCallback(async (initial = false) => {
    const requestId = ++refreshRequest.current;
    if (initial) setLoading(true);
    try { const data = await api<{ tasks: Task[]; user: User | null }>("/api/tasks"); if (requestId === refreshRequest.current) { setTasks(data.tasks); setUser(data.user); setLoadError(""); } }
    catch (error) { if (requestId === refreshRequest.current) setLoadError((error as Error).message); }
    finally { if (requestId === refreshRequest.current) setLoading(false); }
  }, []);
  useEffect(() => { void refresh(true); const timer = setInterval(() => { void refresh(); }, 30000); return () => clearInterval(timer); }, [refresh]);
  useEffect(() => { if (!recoveryCode) return; const preventLoss = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", preventLoss); return () => window.removeEventListener("beforeunload", preventLoss); }, [recoveryCode]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 4500); return () => clearTimeout(timer); }, [toast]);
  const openIdentity = (next: typeof identityNext = null) => {
    detailRequest.current++; setSelected(null); setAction(null); setPublishing(false);
    setIdentityNext(next); setIdentityTab("create"); setIdentityError(""); setRecoveryCode(""); setRecoveryCopied(false); setCreatedIdentity(null); setIdentityOpen(true);
  };
  const openPublish = (chosen = defaultTemplate) => { if (!user) { openIdentity({ kind: "publish", template: chosen }); return; } setTemplate(chosen); setFormError(""); setPublishing(true); };
  const chooseScope = (next: "all" | "mine" | "accepted") => { if (!user && next !== "all") { openIdentity({ kind: "scope", scope: next }); return; } setScope(next); };
  const openTask = async (task: Task) => { const requestId = ++detailRequest.current; setSelected(task); setEvents([]); setAction(null); setDetailError(""); setDetailLoading(true); try { const data = await api<{ task: Task; events: TaskEvent[] }>(`/api/tasks/${task.id}`); if (requestId === detailRequest.current) { setSelected(data.task); setEvents(data.events); return data.task; } } catch (e) { if (requestId === detailRequest.current) setDetailError((e as Error).message); } finally { if (requestId === detailRequest.current) setDetailLoading(false); } };
  const finishIdentity = async (identity: User) => {
    const next = identityNext;
    refreshRequest.current++; setUser(identity); setLoading(false); setIdentityOpen(false); setIdentityNext(null); setRecoveryCode(""); setCreatedIdentity(null); setRecoveryCopied(false); setIdentityError("");
    void refresh();
    if (next?.kind === "publish") { setTemplate(next.template); setFormError(""); setPublishing(true); }
    if (next?.kind === "scope") setScope(next.scope);
    if (next?.kind === "claim") { const current = await openTask(next.task); if (current && availableActions(current, identity).includes("claim")) setAction("claim"); }
  };
  const submitIdentity = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setIdentityBusy(true); setIdentityError("");
    const form = new FormData(e.currentTarget);
    try {
      if (identityTab === "create") {
        const result = await api<{ user: User; recoveryCode: string }>("/api/identity", { method: "POST", body: JSON.stringify({ displayName: String(form.get("displayName") || "").trim() }) });
        refreshRequest.current++; setLoading(false); setUser(result.user); setCreatedIdentity(result.user); setRecoveryCode(result.recoveryCode); setRecoveryCopied(false);
      } else {
        const result = await api<{ user: User }>("/api/identity/restore", { method: "POST", body: JSON.stringify({ recoveryCode: String(form.get("recoveryCode") || "").trim() }) });
        await finishIdentity(result.user); setToast("已恢复原来的身份。");
      }
    } catch (error) { setIdentityError((error as Error).message); }
    finally { setIdentityBusy(false); }
  };
  const copyRecovery = async () => {
    try { await navigator.clipboard.writeText(recoveryCode); setRecoveryCopied(true); setIdentityError(""); }
    catch { setIdentityError("无法自动复制，请选中恢复码手动复制并妥善保存。"); }
  };
  const logout = async () => {
    setIdentityBusy(true); setIdentityError("");
    try { await api("/api/identity", { method: "DELETE" }); refreshRequest.current++; detailRequest.current++; setUser(null); setSelected(null); setAction(null); setEvents([]); setPublishing(false); setScope("all"); setLogoutOpen(false); setRecoveryCode(""); setCreatedIdentity(null); setToast("已退出当前身份，仍可浏览所有实验。"); await refresh(); }
    catch (error) { setIdentityError((error as Error).message); }
    finally { setIdentityBusy(false); }
  };
  const publish = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setFormError("");
    const values = Object.fromEntries(new FormData(e.currentTarget));
    const payload = { ...values, gpuCount: Number(values.gpuCount), vramGb: Number(values.vramGb), estimatedHours: Number(values.estimatedHours), maxHours: Number(values.maxHours), deadline: values.deadline || null };
    try { const result = await api<{ task: Task }>("/api/tasks", { method: "POST", body: JSON.stringify(payload) }); setPublishing(false); await refresh(); setToast("实验已发布，等待搭子接单。"); await openTask(result.task); } catch (e) { setFormError((e as Error).message); } finally { setBusy(false); }
  };
  const runAction = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); if (!selected || !action) return; setBusy(true); setDetailError("");
    const values = Object.fromEntries(new FormData(e.currentTarget));
    try { const result = await api<{ task: Task }>(`/api/tasks/${selected.id}/actions`, { method: "POST", body: JSON.stringify({ action, ...values }) }); setToast("任务状态已更新。"); await refresh(); await openTask(result.task); } catch (e) { if ((e as { status?: number }).status === 409) { await Promise.all([refresh(), openTask(selected)]); } setDetailError((e as Error).message); } finally { setBusy(false); }
  };
  const filtered = tasks.filter(task => (scope === "all" || (scope === "mine" ? task.ownerId === user?.userId : task.assigneeId === user?.userId)) && (status === "all" || task.status === status) && (vram === "all" || task.vramGb <= Number(vram)) && (!query || `${task.title} ${task.summary} ${task.gpuType} ${task.ownerName}`.toLowerCase().includes(query.toLowerCase())));
  const openCount = tasks.filter(t => t.status === "open").length;
  const activeCount = tasks.filter(t => ["claimed", "running", "submitted"].includes(t.status)).length;
  const completeCount = tasks.filter(t => t.status === "completed").length;
  const taskActions = selected && user ? availableActions(selected, user) : [];

  return <div className="site-shell">
    <header className="site-header"><div className="header-inner">
      <button className="brand" onClick={() => { setScope("all"); setStatus("all"); setQuery(""); }} aria-label="算力搭子首页"><span className="brand-symbol"><Cpu size={24} strokeWidth={1.8} /></span><span><strong>算力搭子</strong><small>LAB RELAY</small></span></button>
      <nav className="top-nav" aria-label="主导航"><button className={scope === "all" ? "active" : ""} onClick={() => setScope("all")}>任务大厅</button><button className={scope !== "all" ? "active" : ""} onClick={() => chooseScope("mine")}>我的实验</button><button onClick={() => setHelp(true)}>互助指南</button></nav>
      <div className="header-right"><a className="source-link" href="https://github.com/Guanys-dar/lab-relay" target="_blank" rel="noopener noreferrer" aria-label="GitHub 开源代码"><Code2 size={19} /><span>开源</span></a><span className="header-divider" />{user ? <div className="account"><span className="avatar">{initials(user.displayName)}</span><span className="account-name">{user.displayName}</span><button className="signout" onClick={() => { setIdentityError(""); setLogoutOpen(true); }} title="退出当前身份" aria-label="退出当前身份"><LogOut size={17} /></button></div> : <button className="button button-small button-outline" onClick={() => openIdentity()}>设置昵称</button>}</div>
    </div></header>

    <main className="main-container">
      <section className="page-title"><div><div className="eyebrow"><span className="live-mark" />实验室算力互助</div><h1>{scope === "all" ? "让好想法，不再等一张卡。" : "每一次实验，都有迹可循。"}</h1><p>任何人可浏览，设置昵称后发布实验、接单互助。</p></div><button className="button button-primary publish-top" onClick={() => openPublish()}><Plus size={19} />发布实验</button></section>

      <section className="overview" aria-label="最近任务概览，统计最多 200 条任务"><div className="overview-intro"><div className="overview-label"><Layers3 size={17} />共享算力，共同探索</div><p>你的空闲 GPU，<br />可能正好是另一位同学的下一步。</p><div className="circuit-art" aria-hidden="true"><span className="circuit-chip"><Cpu size={37} strokeWidth={1.2} /></span><span className="circuit-line line-a" /><span className="circuit-line line-b" /><span className="circuit-dot dot-a" /><span className="circuit-dot dot-b" /></div></div><div className="stat"><span className="stat-label"><span className="stat-icon blue"><Layers3 size={19} /></span>等待接单</span><strong>{loading ? "—" : openCount}<small>个实验</small></strong><span className="stat-desc">给想法一个开始</span></div><div className="stat"><span className="stat-label"><span className="stat-icon purple"><Activity size={19} /></span>协作进行中</span><strong>{loading ? "—" : activeCount}<small>个实验</small></strong><span className="stat-desc">每一份算力都在发光</span></div><div className="stat"><span className="stat-label"><span className="stat-icon green"><CheckCircle2 size={19} /></span>已完成</span><strong>{loading ? "—" : completeCount}<small>个实验</small></strong><span className="stat-desc">让结果接力，留下贡献</span></div></section>

      <div className="workspace"><section className="task-board" aria-label="实验任务">
        <div className="board-heading"><div className="board-tabs" role="tablist" aria-label="任务范围"><button role="tab" aria-selected={scope === "all"} className={scope === "all" ? "active" : ""} onClick={() => setScope("all")}>全部任务<span>{tasks.length}</span></button><button role="tab" aria-selected={scope === "mine"} className={scope === "mine" ? "active" : ""} onClick={() => chooseScope("mine")}>我发布的</button><button role="tab" aria-selected={scope === "accepted"} className={scope === "accepted" ? "active" : ""} onClick={() => chooseScope("accepted")}>我接下的</button></div><button className="icon-button refresh-button" onClick={() => void refresh(true)} aria-label="刷新任务" title="刷新任务"><RefreshCw size={17} className={loading ? "spin" : ""} /></button></div>
        <div className="filters"><label className="search-field"><Search size={18} /><input aria-label="搜索任务" placeholder="搜索实验、GPU 或发布者" value={query} onChange={e => setQuery(e.target.value)} /></label><label className="select-field"><select aria-label="任务状态" value={status} onChange={e => setStatus(e.target.value)}><option value="all">全部状态</option>{Object.entries(statuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select><ChevronDown size={15} /></label><label className="select-field"><select aria-label="单卡可用显存" value={vram} onChange={e => setVram(e.target.value)}><option value="all">不限显存</option><option value="24">24 GB 可接</option><option value="48">48 GB 可接</option><option value="80">80 GB 可接</option></select><ChevronDown size={15} /></label></div>
        {loadError ? <div className="board-error" role="alert"><CircleHelp size={28} /><h3>任务暂时没有加载成功</h3><p>{loadError}</p><button className="button button-outline" onClick={() => void refresh(true)}>重新加载</button></div> : loading ? <div className="loading-state"><Loader2 size={28} className="spin" /><p>正在连接实验室…</p></div> : !user && scope !== "all" ? <div className="empty-state"><div className="empty-icon"><Users size={36} strokeWidth={1.3} /></div><h2>找回属于你的实验</h2><p>设置昵称或恢复原来的身份，查看你的协作记录。</p><button className="button button-primary" onClick={() => openIdentity({ kind: "scope", scope })}>设置或恢复身份</button></div> : filtered.length ? <div className="task-list">{filtered.map(task => <button className="task-card" key={task.id} onClick={() => void openTask(task)}><div className="task-card-top"><span className="task-category"><Cpu size={15} />{task.gpuType}</span><Badge status={task.status} /></div><h3>{task.title}</h3><p className="task-summary">{task.summary}</p><div className="task-resources"><span><Cpu size={15} />{task.gpuCount} 张 GPU</span><span>{task.vramGb} GB / 卡</span><span><Clock3 size={15} />约 {task.estimatedHours} 小时</span></div><div className="task-card-bottom"><span className="task-person"><span className="avatar avatar-small">{initials(task.ownerName)}</span>{task.ownerName}</span><span>{task.deadline ? `${dateLabel(task.deadline)} 截止` : `${dateLabel(task.createdAt)} 发布`}</span>{task.assigneeName && <span className="assignee-label">搭子 · {task.assigneeName}</span>}</div></button>)}</div> : <div className="empty-state"><div className="empty-icon"><Cpu size={38} strokeWidth={1.3} /><span><Plus size={17} /></span></div><span className="empty-eyebrow">READY FOR THE NEXT EXPERIMENT</span><h2>{tasks.length ? "还没有符合条件的实验" : "第一份实验，等你来发布"}</h2><p>{tasks.length ? "调整筛选条件，看看还有哪些实验需要搭子。" : "说明代码、数据和算力需求，剩下的交给协作。"}</p>{tasks.length ? <button className="button button-outline" onClick={() => { setScope("all"); setStatus("all"); setVram("all"); setQuery(""); }}>清除筛选</button> : <button className="button button-primary" onClick={() => openPublish()}><Plus size={17} />发布第一个实验</button>}{!tasks.length && <div className="template-row"><span>从模板开始</span><button onClick={() => openPublish(templates.finetune)}>模型微调</button><button onClick={() => openPublish(templates.evaluation)}>模型评估</button></div>}</div>}
        <div className="board-footer"><span>{filtered.length} 个实验{tasks.length >= 200 ? " · 当前统计最近 200 条" : scope !== "all" ? " · 我的协作" : " · 公开互助"}</span><span><RefreshCw size={12} />每 30 秒自动更新</span></div>
      </section><aside className="right-panel"><section className="guide-card"><div className="side-eyebrow"><Sparkles size={17} />让实验顺利接棒</div><h2>一次互助，<br />三个简单步骤。</h2><div className="guide-step"><span><Code2 size={20} /></span><div><h3>准备可复现的实验</h3><p>固定代码和数据版本，提供环境与启动命令。</p></div></div><div className="guide-step"><span><Cpu size={20} /></span><div><h3>找到合适的搭子</h3><p>确认显存和时间，先试跑，再开始完整实验。</p></div></div><div className="guide-step"><span><CheckCircle2 size={20} /></span><div><h3>交付结果，完成接力</h3><p>提交日志与结果链接，由发布者确认验收。</p></div></div><button className="guide-link" onClick={() => setHelp(true)}><CircleHelp size={16} />查看互助指南</button></section><section className="note-card"><span className="note-icon"><ShieldCheck size={21} /></span><h3>每一份算力，都有边界</h3><p>接单前确认资源使用许可。代码和数据留在原平台，网站只记录委托与结果。</p></section><a className="open-source-card" href="https://github.com/Guanys-dar/lab-relay" target="_blank" rel="noopener noreferrer"><Code2 size={23} /><span><strong>开放协作，也开放源码</strong><small>MIT License · 在 GitHub 查看</small></span></a></aside></div>
      <footer className="site-footer"><span>LAB RELAY <i /> 为实验室里的每一个好想法</span><span>人工接单 · 自主运行 · 结果共享</span></footer>
    </main>
    {toast && <div className="toast" role="status"><CheckCircle2 size={19} />{toast}<button className="icon-button" onClick={() => setToast("")} aria-label="关闭通知"><X size={16} /></button></div>}

    {publishing && <Dialog title="发布一个实验" subtitle="把运行条件说清楚，让搭子接得更放心。" wide onClose={() => { if (!busy) setPublishing(false); }}>{!user ? <div className="modal-body signin-prompt"><Users size={35} /><h3>设置昵称后即可发布实验</h3><p>创建一个昵称身份，或用恢复码回到原来的身份。</p><button className="button button-primary" onClick={() => openIdentity({ kind: "publish", template })}>设置或恢复身份</button></div> : <form onSubmit={publish}><div className="modal-body form-body"><section className="form-section"><h3><FileText size={18} />实验说明</h3><div className="form-grid"><Field label="实验标题" full><input name="title" required maxLength={120} placeholder="例如：Qwen 微调的三组学习率对比" defaultValue={template.title} /></Field><Field label="实验目标" full><textarea name="summary" required maxLength={2000} rows={3} placeholder="说明要验证的问题、实验组和需要搭子做的事" defaultValue={template.summary} /></Field></div></section><section className="form-section"><h3><Code2 size={18} />代码、数据与环境</h3><div className="form-grid"><Field label="代码仓库链接"><input name="codeUrl" type="url" pattern="https://.*" required placeholder="https://github.com/…" /></Field><Field label="代码版本" hint="建议填写具体 commit，避免分支更新影响结果。"><input name="codeRevision" required maxLength={160} placeholder="commit hash 或固定 tag" /></Field><Field label="数据集链接"><input name="datasetUrl" type="url" pattern="https://.*" required placeholder="https://huggingface.co/datasets/…" /></Field><Field label="数据集版本"><input name="datasetRevision" required maxLength={160} placeholder="dataset commit 或固定 tag" /></Field><Field label="环境说明" full><textarea name="environment" required maxLength={4000} rows={2} placeholder="Python / PyTorch / CUDA 版本，依赖安装命令或镜像地址" /></Field><Field label="启动命令" full><textarea className="code-input" name="command" required maxLength={4000} rows={3} placeholder="python train.py --config configs/experiment.yaml" /></Field></div></section><section className="form-section"><h3><Cpu size={18} />算力与时间</h3><div className="form-grid"><Field label="GPU 型号 / 兼容要求"><input name="gpuType" required maxLength={100} placeholder="例如：RTX 4090 或同等显存" /></Field><Field label="GPU 数量"><input name="gpuCount" type="number" required min={1} max={64} step={1} defaultValue={template.gpuCount} /></Field><Field label="单卡最低显存（GB）"><input name="vramGb" type="number" required min={1} max={512} step={1} defaultValue={template.vramGb} /></Field><Field label="预计运行时间（小时）"><input name="estimatedHours" type="number" required min={0.1} max={720} step={0.1} defaultValue={template.estimatedHours} /></Field><Field label="最长运行时间（小时）" hint="达到上限时，由搭子停止并沟通。"><input name="maxHours" type="number" required min={0.1} max={720} step={0.1} defaultValue={template.maxHours} /></Field><Field label="期望完成日期（选填）"><input name="deadline" type="date" /></Field></div></section><section className="form-section"><h3><CheckCircle2 size={18} />结果交付</h3><Field label="需要交付什么" full><textarea name="resultRequirement" required maxLength={2000} rows={3} defaultValue={template.resultRequirement} /></Field><div className="form-tip">按约定完成运行和交付即可验收，指标没有提升也是有效的实验结果。</div><label className="check-field"><input type="checkbox" required /><span>我已完成小样本试跑，并会为接单者提供代码和数据访问权限。</span></label><label className="check-field"><input type="checkbox" required /><span>我确认这些描述和链接可以公开展示，且不包含密码、私钥或敏感数据。</span></label></section>{formError && <div className="inline-error" role="alert">{formError}</div>}</div><div className="modal-footer"><span>任务描述和链接将公开展示。</span><button type="submit" disabled={busy} className="button button-primary">{busy ? <Loader2 className="spin" size={18} /> : <Plus size={18} />}{busy ? "正在发布…" : "发布实验"}</button></div></form>}</Dialog>}

    {selected && <Dialog title={selected.title} subtitle={`由 ${selected.ownerName} 发布 · ${dateTime(selected.createdAt)}`} wide onClose={() => { if (!busy) { detailRequest.current++; setSelected(null); setAction(null); } }}><div className="modal-body detail-body"><div className="detail-top"><Badge status={selected.status} /><span>{selected.assigneeName ? `当前搭子：${selected.assigneeName}` : "等待有合适算力的搭子"}</span></div><p className="detail-summary">{selected.summary}</p><div className="detail-resources"><div><Cpu size={18} /><strong>{selected.gpuCount} × {selected.gpuType}</strong><span>每卡至少 {selected.vramGb} GB</span></div><div><Clock3 size={18} /><strong>预计 {selected.estimatedHours} 小时</strong><span>最长运行 {selected.maxHours} 小时</span></div>{selected.deadline && <div><CheckCircle2 size={18} /><strong>{dateLabel(selected.deadline)}</strong><span>期望完成日期</span></div>}</div><section className="detail-section"><h3><Code2 size={18} />实验材料</h3><div className="material-row"><span>代码仓库</span><a href={selected.codeUrl} target="_blank" rel="noopener noreferrer">{selected.codeUrl}</a><code>{selected.codeRevision}</code></div><div className="material-row"><span>数据集</span><a href={selected.datasetUrl} target="_blank" rel="noopener noreferrer">{selected.datasetUrl}</a><code>{selected.datasetRevision}</code></div></section><section className="detail-section"><h3><Layers3 size={18} />运行环境</h3><p className="preserve-lines">{selected.environment}</p></section><section className="detail-section"><h3><Terminal size={18} />启动命令</h3><pre>{selected.command}</pre></section><section className="detail-section"><h3><FileText size={18} />交付要求</h3><p className="preserve-lines">{selected.resultRequirement}</p></section>{selected.resultUrl && <section className="result-section"><h3><CheckCircle2 size={19} />已提交的实验结果</h3><a href={selected.resultUrl} target="_blank" rel="noopener noreferrer">{selected.resultUrl}</a><p className="preserve-lines">{selected.resultNote}</p></section>}<section className="detail-section"><h3><Activity size={18} />协作记录</h3>{detailLoading ? <p className="muted">正在加载记录…</p> : events.length ? <div className="timeline">{events.map(event => <div className="timeline-event" key={event.id}><span className="timeline-dot" /><div><p><strong>{event.actorName}</strong> {eventNames[event.type] || event.type}</p>{event.body && <p className="event-body preserve-lines">{event.body}</p>}<time>{dateTime(event.createdAt)}</time></div></div>)}</div> : <p className="muted">暂无额外协作记录。</p>}</section>{detailError && <div className="inline-error" role="alert">{detailError}</div>}{action && <form className="action-form" onSubmit={runAction}><h3>{actionNames[action]}</h3>{action === "claim" && <><p>请先确认代码和数据可访问，GPU 配置及可用时间满足要求。</p><label className="check-field"><input type="checkbox" required /><span>我确认有权使用这些算力运行该实验，并会先试跑。</span></label></>}{action === "submit" && <Field label="结果链接（HTTPS）"><input name="resultUrl" type="url" pattern="https://.*" required placeholder="日志、指标和 checkpoint 的共享链接" /></Field>}{["submit", "fail", "request_changes", "cancel", "release"].includes(action) && <Field label={action === "submit" ? "结果说明" : "说明原因"}><textarea name="note" required rows={3} maxLength={4000} placeholder={action === "submit" ? "实际配置、完成情况、关键指标及需要说明的变更" : "让另一位同学了解情况，方便后续协作"} /></Field>}{action === "start" && <p>确认环境准备完毕、小样本运行正常后，开始完整实验。</p>}{action === "approve" && <p>确认已收到约定产物，实验将标记为已完成。</p>}{action === "reopen" && <p>任务将重新开放，等待其他搭子接单。</p>}<div className="action-form-buttons"><button type="button" className="button button-outline" disabled={busy} onClick={() => setAction(null)}>返回</button><button type="submit" className={`button ${["fail", "cancel"].includes(action) ? "button-danger" : "button-primary"}`} disabled={busy}>{busy && <Loader2 className="spin" size={17} />}{busy ? "正在更新…" : `确认${actionNames[action]}`}</button></div></form>}</div>{!action && <div className="modal-footer detail-footer"><span>{selected.status === "completed" ? "感谢每一位参与实验的搭子。" : "操作和结果将保留在协作记录中。"}</span><div className="action-buttons">{!user && selected.status === "open" && <button className="button button-primary" onClick={() => openIdentity({ kind: "claim", task: selected })}>设置昵称后接单</button>}{taskActions.map((a, i) => <button key={a} className={`button ${i === 0 ? "button-primary" : "button-outline"}`} onClick={() => { setDetailError(""); setAction(a); }}>{actionNames[a]}</button>)}</div></div>}</Dialog>}

    {identityOpen && <Dialog title={recoveryCode ? "保存你的身份恢复码" : "给搭子留一个名字"} subtitle={recoveryCode ? "恢复码只在此刻展示，请妥善保存。" : "无需邮箱或密码。昵称公开展示，恢复码只属于你。"} closeDisabled={identityBusy || !!recoveryCode} onClose={() => { if (!identityBusy && !recoveryCode) { setIdentityOpen(false); setIdentityNext(null); setIdentityError(""); } }}>
      <div className="modal-body identity-body">{recoveryCode ? <><div className="identity-created"><span className="avatar">{initials(createdIdentity?.displayName || "")}</span><span><strong>{createdIdentity?.displayName}</strong><small>昵称身份已创建</small></span><CheckCircle2 size={22} /></div><p>换浏览器、退出身份或清除 Cookie 后，需要这份恢复码才能继续管理原来的实验。昵称本身不能用于找回身份。</p><label className="field"><span>身份恢复码</span><textarea className="recovery-code" aria-label="身份恢复码" readOnly value={recoveryCode} onFocus={e => e.currentTarget.select()} rows={3} spellCheck={false} /></label><button type="button" className="button button-outline copy-recovery" onClick={() => void copyRecovery()}><Copy size={17} />{recoveryCopied ? "已复制恢复码" : "复制恢复码"}</button><div className="form-tip">拥有恢复码就能使用你的身份。请保存到自己的密码管理器或安全笔记，不要放进公开任务或发给他人。</div>{identityError && <div className="inline-error" role="alert">{identityError}</div>}<button className="button button-primary identity-continue" onClick={() => { if (createdIdentity) void finishIdentity(createdIdentity); }}>我已保存，继续</button></> : <><div className="identity-tabs" role="tablist" aria-label="身份操作"><button type="button" role="tab" aria-selected={identityTab === "create"} className={identityTab === "create" ? "active" : ""} disabled={identityBusy} onClick={() => { setIdentityTab("create"); setIdentityError(""); }}>创建身份</button><button type="button" role="tab" aria-selected={identityTab === "restore"} className={identityTab === "restore" ? "active" : ""} disabled={identityBusy} onClick={() => { setIdentityTab("restore"); setIdentityError(""); }}>恢复身份</button></div><form onSubmit={submitIdentity} key={identityTab}>{identityTab === "create" ? <Field label="你的昵称" hint="1–40 个字符，用于任务署名；创建后请保存恢复码。"><input name="displayName" required minLength={1} maxLength={40} autoComplete="nickname" placeholder="例如：小林 / GPU 搬运工" /></Field> : <Field label="身份恢复码" hint="粘贴创建身份时保存的恢复码，继续管理原来的任务。"><input name="recoveryCode" type="password" required autoComplete="off" spellCheck={false} placeholder="粘贴你的恢复码" /></Field>}{identityError && <div className="inline-error" role="alert">{identityError}</div>}<button type="submit" disabled={identityBusy} className="button button-primary identity-continue">{identityBusy && <Loader2 className="spin" size={17} />}{identityBusy ? "正在处理…" : identityTab === "create" ? "创建昵称身份" : "恢复原来的身份"}</button></form></>}</div>
    </Dialog>}

    {logoutOpen && <Dialog title="退出当前身份？" subtitle={`当前昵称：${user?.displayName || ""}`} closeDisabled={identityBusy} onClose={() => { if (!identityBusy) { setLogoutOpen(false); setIdentityError(""); } }}><div className="modal-body identity-body"><p>退出后仍可浏览所有实验。再次管理已发布或接下的任务，需要用保存的恢复码找回身份。</p><div className="form-tip">确认已保存恢复码后再退出。创建相同昵称不会恢复原来的身份。</div>{identityError && <div className="inline-error" role="alert">{identityError}</div>}<div className="action-form-buttons"><button className="button button-outline" disabled={identityBusy} onClick={() => setLogoutOpen(false)}>保留当前身份</button><button className="button button-primary" disabled={identityBusy} onClick={() => void logout()}>{identityBusy && <Loader2 className="spin" size={17} />}{identityBusy ? "正在退出…" : "确认退出"}</button></div></div></Dialog>}

    {help && <Dialog title="互助指南" subtitle="把交接说清楚，让每一份算力发挥价值。" onClose={() => setHelp(false)}><div className="modal-body help-body"><section><h3><Code2 size={20} />发布前，先让实验跑起来</h3><p>固定代码 commit 和数据版本，提供依赖、启动命令与交付清单。用小样本验证流程，再填写显存需求、预计时间和最长运行时间。</p></section><section><h3><ShieldCheck size={20} />接单前，确认资源和权限</h3><p>确认算力所有方允许运行该实验，并能访问私有代码和数据。网站不提供远程执行，也不需要提交 SSH 密钥或平台令牌。</p></section><section><h3><Activity size={20} />运行时，及时记录变化</h3><p>接单后先试跑，再标记“开始运行”。尚未运行时可以释放任务；运行失败时填写原因，发布者可以重新开放。发生代码或配置变更，要在结果中注明。</p></section><section><h3><CheckCircle2 size={20} />完成后，按交付要求验收</h3><p>提交可访问的结果链接、日志和说明。发布者可验收或请求补充；指标没有提升不代表实验失败。模型和大文件保留在原有存储中。</p></section><div className="form-tip">任何人都可以浏览任务。设置昵称即可发布和接单；请保存身份恢复码，换浏览器时用它恢复任务管理权限。任务描述、署名、链接和协作记录会公开展示。</div></div></Dialog>}
  </div>;
}

function availableActions(task: Task, user: User): Action[] {
  const own = task.ownerId === user.userId, assigned = task.assigneeId === user.userId;
  if (task.status === "open") return own ? ["cancel"] : ["claim"];
  if (task.status === "claimed") return assigned ? ["start", "release", "fail"] : own ? ["cancel"] : [];
  if (task.status === "running") return assigned ? ["submit", "fail"] : [];
  if (task.status === "submitted") return own ? ["approve", "request_changes"] : [];
  if (task.status === "failed") return own ? ["reopen", "cancel"] : [];
  if (task.status === "cancelled") return own ? ["reopen"] : [];
  return [];
}
