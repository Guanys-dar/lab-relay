import { validateTaskInput, validateActionInput, transitionTask, ACTION_LABELS, STATUSES } from './task-domain.ts';

export const STATE_MARKER = 'lab-relay-state:v1';
export const FEEDBACK_MARKER = 'lab-relay-validation:v1';
export const TASK_LABEL = 'experiment';
export const MAX_COMMENTS = 1000;
export const MAX_EVENTS = 400;
export const MAX_STATE_BYTES = 60000;
export const MAX_PROCESSED_COMMANDS = 1000;
export const FORM_FIELDS = {
  summary: '实验说明', codeUrl: '代码链接', codeRevision: '代码版本（commit）',
  datasetUrl: '数据集链接', datasetRevision: '数据版本（revision）', environment: '运行环境', command: '启动命令',
  gpuType: 'GPU 型号', gpuCount: 'GPU 数量', vramGb: '单卡显存（GB）',
  estimatedHours: '预计时长（小时）', maxHours: '最长运行时间（小时）', deadline: '截止日期（可选）',
  resultRequirement: '交付要求',
};
export const STATUS_LABELS = Object.fromEntries(STATUSES.map((status) => [status, `status:${status}`]));
const STATUS_TEXT = { open: '待接单', claimed: '已接单', running: '运行中', submitted: '待验收', completed: '已完成', failed: '运行失败', cancelled: '已取消' };

export class GitHubTaskError extends Error {
  constructor(message) { super(message); this.name = 'GitHubTaskError'; }
}
function fail(message) { throw new GitHubTaskError(message); }
function numericId(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) fail(`${label}不是有效的 GitHub ID。`);
  return value;
}
export function githubUserId(user) { return `gh_${numericId(user?.id, '用户')}`; }
function displayName(user) {
  if (typeof user?.login !== 'string' || !/^[A-Za-z0-9_-]+(?:\[bot\])?$/.test(user.login)) fail('无法识别 GitHub 用户。');
  return user.login;
}
function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('事件时间无效。');
  return new Date(value).toISOString();
}
function issueIdentity(issue) {
  numericId(issue?.id, 'Issue'); numericId(issue?.number, 'Issue 编号');
  if (issue.pull_request) fail('Pull Request 不能作为实验委托。');
  let url;
  try { url = new URL(issue.html_url); } catch { fail('Issue 链接无效。'); }
  if (url.origin !== 'https://github.com' || !/^\/[^/]+\/[^/]+\/issues\/\d+$/.test(url.pathname)) fail('Issue 链接必须来自 GitHub。');
  return { id: `gh_issue_${issue.id}`, issueNumber: issue.number, issueUrl: url.href };
}
function stripFence(value) {
  const match = value.match(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/);
  return match ? match[2].trim() : value;
}
export function parseIssueForm(issue) {
  issueIdentity(issue);
  if (typeof issue.body !== 'string' || issue.body.length > 60000) fail('实验表单为空或过长。');
  const sections = new Map();
  let heading = null; let lines = []; let fence = null;
  function flush() {
    if (heading === null) return;
    if (sections.has(heading)) fail(`表单字段「${heading}」重复，请使用实验模板重新整理。`);
    sections.set(heading, lines.join('\n').trim());
  }
  for (const line of issue.body.replace(/\r\n/g, '\n').split('\n')) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = { char: fenceMatch[1][0], count: fenceMatch[1].length };
      else if (fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.count) fence = null;
    }
    const match = !fenceMatch && !fence ? line.match(/^### (.+)\s*$/) : null;
    if (match) { flush(); heading = match[1].trim(); lines = []; }
    else if (heading !== null) lines.push(line);
  }
  flush();
  const input = { title: typeof issue.title === 'string' ? issue.title.replace(/^\[实验\]\s*/, '').trim() : '' };
  for (const [key, label] of Object.entries(FORM_FIELDS)) {
    let value = sections.get(label) ?? '';
    if (value === '_No response_' || value === '_无响应_') value = '';
    input[key] = ['environment', 'command'].includes(key) ? stripFence(value) : value;
  }
  for (const key of ['gpuCount', 'vramGb', 'estimatedHours', 'maxHours']) {
    const value = input[key];
    input[key] = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  }
  return validateTaskInput(input);
}
export function initialState(issue) {
  const fields = parseIssueForm(issue); const identity = issueIdentity(issue);
  const ownerId = githubUserId(issue.user); const ownerName = displayName(issue.user);
  const time = timestamp(issue.created_at);
  const task = { ...fields, ...identity, ownerId, ownerName, assigneeId: null, assigneeName: null,
    status: 'open', createdAt: time, updatedAt: time, resultUrl: null, resultNote: null };
  return { schemaVersion: 1, task, events: [{ id: `issue-${issue.id}`, taskId: task.id, actorName: ownerName, type: 'create', body: ACTION_LABELS.create, createdAt: time }], processedCommandIds: [], recentOutcomes: [] };
}
export function isTrustedBot(comment) {
  return comment?.user?.login === 'github-actions[bot]' && comment?.user?.type === 'Bot';
}
function validateState(state, issue) {
  const identity = issueIdentity(issue);
  if (!state || state.schemaVersion !== 1 || !state.task || typeof state.task !== 'object') fail('机器人状态版本无效，请人工检查，未重新初始化。');
  const task = state.task;
  validateTaskInput(task);
  if (task.id !== identity.id || task.issueNumber !== identity.issueNumber || task.issueUrl !== identity.issueUrl || task.ownerId !== githubUserId(issue.user)) fail('机器人状态与 Issue 不匹配，已停止处理。');
  if (!STATUSES.includes(task.status) || typeof task.ownerName !== 'string' || !task.ownerName) fail('机器人任务状态无效。');
  if (task.assigneeId !== null && !/^gh_\d+$/.test(task.assigneeId)) fail('机器人接单者信息无效。');
  if ((task.assigneeId === null) !== (task.assigneeName === null)) fail('机器人接单者信息不完整。');
  if (['claimed', 'running', 'submitted', 'completed', 'failed'].includes(task.status) && !task.assigneeId) fail('当前状态缺少接单者。');
  timestamp(task.createdAt); timestamp(task.updatedAt);
  if (task.resultUrl !== null) validateActionInput({ action: 'submit', note: task.resultNote, resultUrl: task.resultUrl });
  if (!Array.isArray(state.events) || !state.events.length || state.events.length > MAX_EVENTS) fail('事件历史超过上限或无效，未丢弃任何未处理命令。');
  for (const event of state.events) {
    if (event.taskId !== task.id || typeof event.id !== 'string' || typeof event.actorName !== 'string' || typeof event.body !== 'string' || !Object.hasOwn(ACTION_LABELS, event.type)) fail('机器人事件记录无效。');
    timestamp(event.createdAt);
  }
  if (!Array.isArray(state.processedCommandIds) || state.processedCommandIds.length > MAX_PROCESSED_COMMANDS) fail('已处理命令列表无效或超过上限。');
  state.processedCommandIds.forEach((id) => numericId(id, '评论'));
  if (new Set(state.processedCommandIds).size !== state.processedCommandIds.length) fail('命令记录重复，已停止处理。');
  if (!Array.isArray(state.recentOutcomes) || state.recentOutcomes.length > 12) fail('命令回执无效。');
  return state;
}
export function readCanonicalState(comments, issue) {
  const candidates = comments.filter((comment) => isTrustedBot(comment) && typeof comment.body === 'string' && comment.body.includes(STATE_MARKER));
  if (candidates.length > 1) fail('检测到多个机器人状态评论，请先合并，未执行命令。');
  if (!candidates.length) return null;
  const comment = candidates[0];
  if (comment.body.length > 65536) fail('机器人状态评论过长。');
  const matches = [...comment.body.matchAll(/<!-- lab-relay-state:v1\n([\s\S]*?)\n-->/g)];
  if (matches.length !== 1) fail('机器人状态标记损坏，未重新初始化。');
  let state;
  try { state = JSON.parse(matches[0][1]); } catch { fail('机器人状态 JSON 损坏，未重新初始化。'); }
  return { commentId: numericId(comment.id, '机器人评论'), state: validateState(state, issue) };
}
export function parseCommand(body) {
  if (typeof body !== 'string') return null;
  const content = body.trim();
  if (!content.startsWith('/')) return null;
  if (content.length > 6000) fail('命令过长，请缩短备注。');
  const firstBreak = content.indexOf('\n');
  const firstLine = firstBreak < 0 ? content : content.slice(0, firstBreak);
  const rest = firstBreak < 0 ? '' : content.slice(firstBreak + 1).trim();
  const match = firstLine.match(/^\/([a-z_]+)(?:[ \t]+(.*))?$/);
  if (!match) fail('命令格式无效，请每条新评论只写一个命令。');
  const action = match[1];
  if (action.length > 32) fail('命令名称无效。');
  const argument = (match[2] ?? '').trim();
  if (['claim', 'start', 'release', 'approve', 'reopen'].includes(action)) {
    if (argument || rest) fail(`/${action} 不接受附加内容。请单独发送这个命令。`);
    return validateActionInput({ action });
  }
  if (action === 'submit') {
    if (/(?:^|\n)\s*\/(?:claim|start|release|submit|approve|request_changes|fail|reopen|cancel)(?:\s|$)/.test(rest)) fail('每条评论只能包含一个命令。');
    if (!argument || /\s/.test(argument) || !rest) fail('/submit 需要第一行写 HTTPS 结果链接，下一行填写结果说明。');
    return validateActionInput({ action, resultUrl: argument, note: rest });
  }
  if (['request_changes', 'fail', 'cancel'].includes(action)) {
    const note = [argument, rest].filter(Boolean).join('\n');
    if (/(?:^|\n)\s*\/(?:claim|start|release|submit|approve|request_changes|fail|reopen|cancel)(?:\s|$)/.test(note)) fail('每条评论只能包含一个命令。');
    return validateActionInput({ action, note });
  }
  fail(`不支持 /${action}。请使用 /claim、/start、/submit、/approve 等实验命令。`);
}
export function reconcileIssue(issue, comments) {
  if (comments.length > MAX_COMMENTS) fail(`Issue 评论超过 ${MAX_COMMENTS} 条，未丢弃任何命令；请先归档并拆分任务。`);
  const canonical = readCanonicalState(comments, issue);
  const state = canonical ? structuredClone(canonical.state) : initialState(issue);
  const processed = new Set(state.processedCommandIds);
  const ordered = [...comments].sort((a, b) => numericId(a.id, '评论') - numericId(b.id, '评论'));
  let changed = !canonical;
  for (const comment of ordered) {
    if (comment.user?.type === 'Bot' || processed.has(comment.id) || typeof comment.body !== 'string' || !comment.body.trim().startsWith('/')) continue;
    if (processed.size >= MAX_PROCESSED_COMMANDS) fail('命令记录达到上限，未丢弃未处理命令；请归档并拆分任务。');
    let action = 'invalid'; let outcome;
    try {
      if (comment.updated_at && timestamp(comment.updated_at) !== timestamp(comment.created_at)) fail('已编辑的命令不会执行。请发布一条新评论。');
      const input = parseCommand(comment.body); action = input.action;
      const actor = { userId: githubUserId(comment.user), displayName: displayName(comment.user) };
      const patch = transitionTask(state.task, actor, input);
      if (state.events.length >= MAX_EVENTS) fail(`事件记录达到 ${MAX_EVENTS} 条上限，请归档并拆分任务。`);
      const createdAt = timestamp(comment.created_at);
      state.task = { ...state.task, ...patch, updatedAt: createdAt };
      state.events.push({ id: `comment-${comment.id}`, taskId: state.task.id, actorName: actor.displayName, type: input.action, body: input.note || ACTION_LABELS[input.action], createdAt });
      outcome = { commentId: comment.id, actorName: actor.displayName, action, status: 'accepted', message: ACTION_LABELS[input.action] };
    } catch (error) {
      // A storage cap must not acknowledge and lose a still-unprocessed command.
      if (error instanceof GitHubTaskError && error.message.includes('达到') && error.message.includes('上限')) throw error;
      outcome = { commentId: comment.id, actorName: typeof comment.user?.login === 'string' ? comment.user.login : 'unknown', action, status: 'rejected', message: error instanceof Error ? error.message : '无法执行命令。' };
    }
    processed.add(comment.id); state.processedCommandIds.push(comment.id);
    state.recentOutcomes = [...state.recentOutcomes, outcome].slice(-12);
    changed = true;
  }
  // Enforce the serialized cap before any API mutation is attempted.
  renderStateComment(state);
  return { state, commentId: canonical?.commentId ?? null, changed };
}
export function escapeMarkdown(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, '\\$&');
}
export function serializeState(state) {
  const json = JSON.stringify(state).replace(/[<>&\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (new TextEncoder().encode(json).byteLength > MAX_STATE_BYTES) fail('机器人状态达到评论容量上限，未丢弃命令；请归档并拆分任务。');
  return json;
}
export function renderStateComment(state) {
  const task = state.task;
  const receipts = state.recentOutcomes.slice(-8).map((entry) => `- [评论 ${entry.commentId}](${task.issueUrl}#issuecomment-${entry.commentId})：${entry.status === 'accepted' ? '已执行' : '未执行'} — ${escapeMarkdown(entry.message)}`).join('\n');
  const body = `### 算力搭子 · 任务状态\n\n**${STATUS_TEXT[task.status]}** · 发布者 @${escapeMarkdown(task.ownerName)}${task.assigneeName ? ` · 接单者 @${escapeMarkdown(task.assigneeName)}` : ''}\n\n实验规格已固定。修改原 Issue 不会改变本次实验；新规格请另发任务。状态由下列命令管理，手动关闭或重开 Issue 不会替代命令。\n\n接单：\`/claim\` · 开始：\`/start\` · 退单：\`/release\` · 验收：\`/approve\`\n\n提交结果：第一行 \`/submit https://结果链接\`，下一行写结果说明。\n补充结果：\`/request_changes 说明\` · 报告失败：\`/fail 原因\` · 重开：\`/reopen\` · 取消：\`/cancel 原因\`。每条新评论一个命令，请勿编辑旧命令。\n\n${receipts ? `最近处理记录：\n${receipts}\n\n` : ''}<!-- ${STATE_MARKER}\n${serializeState(state)}\n-->`;
  if (new TextEncoder().encode(body).byteLength > 65000) fail('机器人评论达到容量上限，未丢弃命令；请归档并拆分任务。');
  return body;
}
export function renderValidationFeedback(message) {
  return `### 实验表单需要补充\n\n${escapeMarkdown(message)}\n\n请编辑原 Issue，保留实验模板的字段标题并补齐信息。修正后机器人会重新检查；通过前任务不会进入网站。\n\n<!-- ${FEEDBACK_MARKER} -->`;
}
export function desiredIssueState(task) { return ['completed', 'cancelled'].includes(task.status) ? 'closed' : 'open'; }
export function buildSnapshot(repository, states, generatedAt = new Date().toISOString()) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) fail('GitHub 仓库名称无效。');
  const selected = [...states].sort((a, b) => b.task.createdAt.localeCompare(a.task.createdAt) || b.task.issueNumber - a.task.issueNumber).slice(0, 200);
  return { schemaVersion: 1, generatedAt, repository: { fullName: repository, htmlUrl: `https://github.com/${repository}`, issueFormUrl: `https://github.com/${repository}/issues/new?template=experiment.yml` },
    tasks: selected.map((state) => state.task), eventsByTask: Object.fromEntries(selected.map((state) => [state.task.id, state.events])) };
}
