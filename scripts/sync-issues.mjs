#!/usr/bin/env node
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  TASK_LABEL, FEEDBACK_MARKER, STATUS_LABELS, MAX_COMMENTS,
  GitHubTaskError, isTrustedBot, readCanonicalState, reconcileIssue,
  renderStateComment, renderValidationFeedback, desiredIssueState, buildSnapshot,
} from '../lib/github-tasks.mjs';

import { TaskError } from '../lib/task-domain.ts';

export class GitHubAPIError extends Error {
  constructor(message) { super(message); this.name = 'GitHubAPIError'; }
}
const API_ORIGIN = 'https://api.github.com';
const STATE_COLORS = { open: '2563eb', claimed: '7c3aed', running: 'd97706', submitted: '0891b2', completed: '15803d', failed: 'dc2626', cancelled: '64748b' };
export function createGitHubClient(repository, token, fetcher = fetch) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new GitHubTaskError('GITHUB_REPOSITORY 必须为 owner/repository。');
  if (typeof token !== 'string' || !token.trim()) throw new GitHubTaskError('缺少 GITHUB_TOKEN。');
  const prefix = `/repos/${repository}`;
  async function request(method, path, body, acceptedStatuses = []) {
    if (!path.startsWith('/') || path.startsWith('//')) throw new GitHubTaskError('拒绝无效的 GitHub API 路径。');
    const response = await fetcher(`${API_ORIGIN}${prefix}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json', 'User-Agent': 'lab-relay-issue-bot' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok && !acceptedStatuses.includes(response.status)) throw new GitHubAPIError(`GitHub API ${method} ${path.split('?')[0]} 返回 HTTP ${response.status}，本轮停止；修复后可重新运行。`);
    if (response.status === 204 || acceptedStatuses.includes(response.status)) return { status: response.status, data: null };
    let data;
    try { data = await response.json(); } catch { throw new GitHubAPIError('GitHub API 返回无效 JSON，已停止处理。'); }
    return { status: response.status, data };
  }
  return { request };
}
export async function listComments(client, issue) {
  if (Number(issue.comments) > MAX_COMMENTS) throw new GitHubTaskError(`Issue #${issue.number} 超过 ${MAX_COMMENTS} 条评论，未截断处理。`);
  const result = [];
  for (let page = 1; page <= Math.floor(MAX_COMMENTS / 100) + 1; page++) {
    const { data } = await client.request('GET', `/issues/${issue.number}/comments?per_page=100&page=${page}`);
    if (!Array.isArray(data)) throw new GitHubAPIError('GitHub 评论列表格式无效。');
    result.push(...data);
    if (result.length > MAX_COMMENTS) throw new GitHubTaskError(`Issue #${issue.number} 超过 ${MAX_COMMENTS} 条评论，未截断处理。`);
    if (data.length < 100) return result;
  }
  throw new GitHubTaskError('评论分页超过上限，未丢弃未处理命令。');
}
function hasTaskLabel(issue) { return issue.labels?.some((label) => (typeof label === 'string' ? label : label.name) === TASK_LABEL); }
async function postValidationFeedback(client, issue, comments, message) {
  const body = renderValidationFeedback(message);
  const old = comments.find((comment) => isTrustedBot(comment) && comment.body?.includes(`<!-- ${FEEDBACK_MARKER} -->`));
  if (old) {
    if (old.body !== body) await client.request('PATCH', `/issues/comments/${old.id}`, { body });
  } else await client.request('POST', `/issues/${issue.number}/comments`, { body });
}
async function syncLabelsAndState(client, issue, state) {
  const status = state.task.status; const desired = STATUS_LABELS[status];
  const label = await client.request('GET', `/labels/${encodeURIComponent(desired)}`, undefined, [404]);
  if (label.status === 404) {
    const created = await client.request('POST', '/labels', { name: desired, color: STATE_COLORS[status], description: `Lab Relay managed task state: ${status}` }, [422]);
    if (created.status === 422) await client.request('GET', `/labels/${encodeURIComponent(desired)}`);
  }
  const existing = (issue.labels ?? []).map((entry) => typeof entry === 'string' ? entry : entry.name);
  if (!existing.includes(desired)) await client.request('POST', `/issues/${issue.number}/labels`, { labels: [desired] });
  for (const name of existing.filter((name) => name.startsWith('status:') && name !== desired)) {
    await client.request('DELETE', `/issues/${issue.number}/labels/${encodeURIComponent(name)}`, undefined, [404]);
  }
  const nativeState = desiredIssueState(state.task);
  if (issue.state !== nativeState) await client.request('PATCH', `/issues/${issue.number}`, { state: nativeState });
}
export async function reconcileRemoteIssue(client, number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new GitHubTaskError('Issue 编号无效。');
  const { data: issue } = await client.request('GET', `/issues/${number}`);
  if (issue.pull_request || !hasTaskLabel(issue)) return { skipped: true };
  const comments = await listComments(client, issue);
  // A corrupt trusted state must fail closed. Never treat it as a fresh issue.
  const canonical = readCanonicalState(comments, issue);
  let result;
  try { result = reconcileIssue(issue, comments); }
  catch (error) {
    if (canonical || (error instanceof GitHubTaskError && /上限|超过/.test(error.message))) throw error;
    await postValidationFeedback(client, issue, comments, error instanceof Error ? error.message : '请检查实验表单。');
    return { invalid: true };
  }
  if (result.changed) {
    const body = renderStateComment(result.state);
    if (result.commentId) await client.request('PATCH', `/issues/comments/${result.commentId}`, { body });
    else await client.request('POST', `/issues/${issue.number}/comments`, { body });
  }
  // The canonical comment is committed first. If later synchronization fails,
  // a retry repairs labels/native state without executing the command twice.
  await syncLabelsAndState(client, issue, result.state);
  return { state: result.state, changed: result.changed };
}
export async function exportSnapshot(client, repository, output) {
  const issues = [];
  for (let page = 1; page <= 2; page++) {
    const { data } = await client.request('GET', `/issues?state=all&labels=${TASK_LABEL}&sort=created&direction=desc&per_page=100&page=${page}`);
    if (!Array.isArray(data)) throw new GitHubAPIError('GitHub Issue 列表格式无效。');
    issues.push(...data.filter((issue) => !issue.pull_request));
    if (data.length < 100) break;
  }
  const states = []; const warnings = [];
  for (const issue of issues.slice(0, 200)) {
    try {
      const comments = await listComments(client, issue);
      const canonical = readCanonicalState(comments, issue);
      if (canonical) states.push(canonical.state);
    } catch (error) {
      // Quarantine invalid individual experiment data, but never conceal an API
      // permission/network/protocol failure as an apparently successful export.
      if (!(error instanceof GitHubTaskError) && !(error instanceof TaskError)) throw error;
      warnings.push({ issueNumber: issue.number, issueUrl: issue.html_url, message: error.message });
    }
  }
  const snapshot = { ...buildSnapshot(repository, states), warnings };
  const target = resolve(output);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o644 });
  await rename(temporary, target);
  return snapshot;
}
function parseArgs(args) {
  const options = { exportOnly: false, issue: null, output: process.env.LAB_RELAY_OUTPUT || 'public/data/tasks.json' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--export-only') options.exportOnly = true;
    else if (args[i] === '--issue' && args[i + 1]) options.issue = Number(args[++i]);
    else if (args[i] === '--output' && args[i + 1]) options.output = args[++i];
    else throw new GitHubTaskError('仅支持 --export-only、--issue <编号>、--output <路径>。');
  }
  if (options.issue !== null && (!Number.isSafeInteger(options.issue) || options.issue < 1)) throw new GitHubTaskError('Issue 编号无效。');
  return options;
}
export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args); const repository = process.env.GITHUB_REPOSITORY;
  const client = createGitHubClient(repository, process.env.GITHUB_TOKEN);
  if (!options.exportOnly) {
    let event = {};
    if (process.env.GITHUB_EVENT_PATH) event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const name = process.env.GITHUB_EVENT_NAME;
    const ignoreEvent = event.sender?.type === 'Bot' || event.comment?.user?.type === 'Bot' || !!event.issue?.pull_request;
    const inputNumber = event.inputs?.issue_number || process.env.INPUT_ISSUE_NUMBER || '';
    if (inputNumber && !/^[1-9]\d*$/.test(String(inputNumber))) throw new GitHubTaskError('手动同步的 Issue 编号无效。');
    const supplied = options.issue ?? Number(inputNumber || 0);
    const number = supplied || event.issue?.number;
    if (!ignoreEvent && number) {
      if (name === 'issue_comment' && event.action !== 'created') console.log('Skipped edited/deleted comment event. Post a new command comment.');
      else {
        const result = await reconcileRemoteIssue(client, Number(number));
        console.log(`Issue #${number}: ${result.invalid ? 'awaiting valid form' : result.skipped ? 'not an experiment' : result.changed ? 'reconciled' : 'already current'}.`);
      }
    } else if (ignoreEvent) console.log('Skipped bot-created event or pull request.');
    else if (name && !['workflow_dispatch', 'push'].includes(name)) throw new GitHubTaskError('事件中缺少 Issue 编号。');
  }
  const snapshot = await exportSnapshot(client, repository, options.output);
  console.log(`Exported ${snapshot.tasks.length} tasks to ${options.output}.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Never print event bodies, environment, HTTP headers or recovery credentials.
    console.error(error instanceof GitHubTaskError || error instanceof GitHubAPIError ? error.message : 'Issue 同步失败。请检查网络、事件格式和 Actions 权限后重试。');
    process.exitCode = 1;
  });
}
