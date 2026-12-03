export const STATUSES = ["open", "claimed", "running", "submitted", "completed", "failed", "cancelled"] as const;
export type TaskStatus = typeof STATUSES[number];
export const ACTIONS = ["claim", "start", "release", "submit", "approve", "request_changes", "fail", "reopen", "cancel"] as const;
export type TaskAction = typeof ACTIONS[number];
export type UserIdentity = { userId: string; displayName: string };
export type TaskInput = {
  title: string; summary: string; codeUrl: string; codeRevision: string;
  datasetUrl: string; datasetRevision: string; environment: string; command: string;
  gpuType: string; gpuCount: number; vramGb: number; estimatedHours: number;
  maxHours: number; deadline: string | null; resultRequirement: string;
};
export type Task = TaskInput & {
  id: string; ownerId: string; ownerName: string; assigneeId: string | null;
  assigneeName: string | null; status: TaskStatus; createdAt: string; updatedAt: string;
  resultUrl: string | null; resultNote: string | null;
};
export type TaskEvent = { id: string; taskId: string; actorName: string; type: string; body: string; createdAt: string };
export type ActionInput = { action: TaskAction; note: string; resultUrl: string | null };
export type TaskPatch = Pick<Task, "status" | "assigneeId" | "assigneeName" | "resultUrl" | "resultNote">;

export class TaskError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.name = "TaskError"; this.status = status; }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TaskError("请提交有效的任务信息。");
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== "string") { if (!required && value == null) return ""; throw new TaskError(`请填写${label}。`); }
  const result = value.trim();
  if (required && !result) throw new TaskError(`请填写${label}。`);
  if (result.length > max) throw new TaskError(`${label}不能超过 ${max} 个字符。`);
  return result;
}
function number(value: unknown, label: string, min: number, max: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new TaskError(`${label}应为 ${min}–${max} 之间的${integer ? "整数" : "数字"}。`);
  }
  return value;
}
function httpsUrl(value: unknown, label: string): string {
  const result = text(value, label, 2048);
  let parsed: URL;
  try { parsed = new URL(result); } catch { throw new TaskError(`${label}必须是完整的 HTTPS 链接。`); }
  if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) throw new TaskError(`${label}必须是未包含账号密码的 HTTPS 链接。`);
  return parsed.href;
}

export function validateTaskInput(value: unknown): TaskInput {
  const data = object(value);
  const estimatedHours = number(data.estimatedHours, "预计时长", 0.1, 720);
  const maxHours = number(data.maxHours, "最长运行时间", 0.1, 720);
  if (maxHours < estimatedHours) throw new TaskError("最长运行时间不能短于预计时长。");
  const deadline = text(data.deadline, "截止日期", 10, false) || null;
  if (deadline && (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || Number.isNaN(Date.parse(deadline)) || new Date(deadline).toISOString().slice(0, 10) !== deadline)) throw new TaskError("请填写有效的截止日期。");
  return {
    title: text(data.title, "任务标题", 120), summary: text(data.summary, "实验说明", 4000),
    codeUrl: httpsUrl(data.codeUrl, "代码链接"), codeRevision: text(data.codeRevision, "代码版本", 160),
    datasetUrl: httpsUrl(data.datasetUrl, "数据链接"), datasetRevision: text(data.datasetRevision, "数据版本", 160),
    environment: text(data.environment, "运行环境", 4000), command: text(data.command, "启动命令", 4000),
    gpuType: text(data.gpuType, "GPU 型号", 100), gpuCount: number(data.gpuCount, "GPU 数量", 1, 64, true),
    vramGb: number(data.vramGb, "单卡显存", 1, 512, true), estimatedHours, maxHours, deadline,
    resultRequirement: text(data.resultRequirement, "交付要求", 4000),
  };
}

export function validateActionInput(value: unknown): ActionInput {
  const data = object(value);
  if (typeof data.action !== "string" || !ACTIONS.includes(data.action as TaskAction)) throw new TaskError("不支持的任务操作。");
  const action = data.action as TaskAction;
  const note = text(data.note, "备注", 4000, ["submit", "fail", "request_changes"].includes(action));
  return { action, note, resultUrl: action === "submit" ? httpsUrl(data.resultUrl, "结果链接") : null };
}

export function transitionTask(task: Task, user: UserIdentity, input: ActionInput): TaskPatch {
  const { action } = input;
  const ownerActions = ["approve", "request_changes", "reopen", "cancel"];
  const assigneeActions = ["start", "release", "submit", "fail"];
  if (ownerActions.includes(action) && task.ownerId !== user.userId) throw new TaskError("只有发布者可以进行此操作。", 403);
  if (assigneeActions.includes(action) && task.assigneeId !== user.userId) throw new TaskError("只有接单者可以进行此操作。", 403);
  if (action === "claim" && task.ownerId === user.userId) throw new TaskError("不能接取自己发布的任务。", 403);
  const allowed: Record<TaskAction, readonly TaskStatus[]> = {
    claim: ["open"], start: ["claimed"], release: ["claimed"], submit: ["running"],
    approve: ["submitted"], request_changes: ["submitted"], fail: ["claimed", "running"],
    reopen: ["failed", "cancelled"], cancel: ["open", "claimed", "failed"],
  };
  if (!allowed[action].includes(task.status)) throw new TaskError("任务状态已变化，请刷新后重试。", 409);
  const next: Record<TaskAction, TaskStatus> = {
    claim: "claimed", start: "running", release: "open", submit: "submitted", approve: "completed",
    request_changes: "running", fail: "failed", reopen: "open", cancel: "cancelled",
  };
  const patch: TaskPatch = { status: next[action], assigneeId: task.assigneeId, assigneeName: task.assigneeName, resultUrl: task.resultUrl, resultNote: task.resultNote };
  if (action === "claim") { patch.assigneeId = user.userId; patch.assigneeName = user.displayName; }
  if (action === "release" || action === "reopen") { patch.assigneeId = null; patch.assigneeName = null; patch.resultUrl = null; patch.resultNote = null; }
  if (action === "submit") { patch.resultUrl = input.resultUrl; patch.resultNote = input.note; }
  return patch;
}

export const ACTION_LABELS: Record<TaskAction | "create", string> = {
  create: "发布了实验", claim: "接取了任务", start: "开始运行", release: "释放了任务", submit: "提交了结果",
  approve: "验收通过", request_changes: "请求补充结果", fail: "报告运行失败", reopen: "重新开放任务", cancel: "取消了任务",
};

export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new TaskError("请求来源无效，请从本站重试。", 403);
  }
}
