import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitHubClient, listComments, reconcileRemoteIssue, exportSnapshot, GitHubAPIError } from '../scripts/sync-issues.mjs';
import { FORM_FIELDS, initialState, renderStateComment, FEEDBACK_MARKER } from '../lib/github-tasks.mjs';

const fields = { summary: 'test', codeUrl: 'https://github.com/lab/test', codeRevision: 'abc', datasetUrl: 'https://huggingface.co/datasets/lab/test', datasetRevision: 'def', environment: 'Python', command: 'python train.py', gpuType: '4090', gpuCount: '1', vramGb: '24', estimatedHours: '2', maxHours: '4', deadline: '_No response_', resultRequirement: 'logs' };
const issue = { id: 1001, number: 1, html_url: 'https://github.com/lab/relay/issues/1', title: 'Test', user: { id: 1, login: 'owner', type: 'User' }, created_at: '2026-12-04T00:00:00Z', state: 'open', labels: [{ name: 'experiment' }, { name: 'keep-me' }], comments: 0, body: Object.entries(FORM_FIELDS).map(([key, label]) => `### ${label}\n\n${fields[key]}`).join('\n\n') };
const bot = { login: 'github-actions[bot]', type: 'Bot' };

test('REST adapter fixes the API origin, sends JSON, blocks redirects and fails on errors', async () => {
  const calls = [];
  const client = createGitHubClient('lab/relay', 'fake-token', async (url, init) => { calls.push({ url, init }); return Response.json({ ok: true }); });
  await client.request('POST', '/issues/1/comments', { body: 'text' });
  assert.equal(calls[0].url, 'https://api.github.com/repos/lab/relay/issues/1/comments');
  assert.equal(calls[0].init.redirect, 'error'); assert.equal(calls[0].init.headers.Authorization, 'Bearer fake-token');
  assert.deepEqual(JSON.parse(calls[0].init.body), { body: 'text' });
  await assert.rejects(() => client.request('GET', '//evil.example'), /路径/);
  const failed = createGitHubClient('lab/relay', 'fake-token', async () => new Response('failure', { status: 403 }));
  await assert.rejects(() => failed.request('GET', '/issues/1'), /HTTP 403/);
});

test('comment pagination never truncates outstanding commands', async () => {
  const client = { request: async () => ({ data: Array.from({ length: 100 }, (_, index) => ({ id: index + 1 })) }) };
  await assert.rejects(() => listComments(client, { ...issue, comments: 1001 }), /超过/);
  await assert.rejects(() => listComments(client, issue), /超过/);
});

test('invalid initial forms get one editable feedback comment, not canonical state', async () => {
  const calls = [];
  const client = { request: async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/issues/1') return { data: { ...issue, body: '' } };
    if (method === 'GET' && path.includes('/comments?')) return { data: [] };
    return { data: {}, status: 201 };
  } };
  const result = await reconcileRemoteIssue(client, 1);
  assert.equal(result.invalid, true);
  const feedback = calls.find((call) => call.method === 'POST');
  assert.match(feedback.body.body, new RegExp(FEEDBACK_MARKER));
  assert.doesNotMatch(feedback.body.body, /lab-relay-state:v1/);
});

test('reconciliation mirrors native issue state and changes only managed status labels', async () => {
  const state = initialState(issue); state.task.status = 'cancelled';
  const existing = { id: 100, user: bot, body: renderStateComment(state) };
  const calls = [];
  const client = { request: async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/issues/1') return { data: { ...issue, labels: [...issue.labels, { name: 'status:open' }] } };
    if (method === 'GET' && path.includes('/comments?')) return { data: [existing] };
    return { status: 200, data: {} };
  } };
  const result = await reconcileRemoteIssue(client, 1);
  assert.equal(result.changed, false);
  assert.ok(calls.some((call) => call.method === 'PATCH' && call.path === '/issues/1' && call.body.state === 'closed'));
  assert.ok(calls.some((call) => call.method === 'DELETE' && call.path.endsWith('status%3Aopen')));
  assert.ok(!calls.some((call) => call.method === 'DELETE' && call.path.includes('keep-me')));
  assert.ok(!calls.some((call) => call.method === 'PATCH' && call.path.includes('/comments/')));
});

test('export trusts only canonical bot comments and writes a standalone atomic snapshot', async () => {
  const state = initialState(issue);
  const client = { request: async (_method, path) => {
    if (path.startsWith('/issues?')) return { data: [issue, { ...issue, id: 1002, number: 2, html_url: 'https://github.com/lab/relay/issues/2' }] };
    if (path.startsWith('/issues/1/comments')) return { data: [{ id: 100, user: bot, body: renderStateComment(state) }] };
    return { data: [{ id: 101, user: issue.user, body: renderStateComment(state) }] };
  } };
  const directory = await mkdtemp(join(tmpdir(), 'lab-relay-snapshot-'));
  try {
    const output = join(directory, 'tasks.json');
    const snapshot = await exportSnapshot(client, 'lab/relay', output);
    assert.equal(snapshot.tasks.length, 1);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), snapshot);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('export quarantines malformed or oversized issues while retaining valid experiments', async () => {
  const state = initialState(issue);
  const cases = [issue, { ...issue, id: 1002, number: 2, html_url: 'https://github.com/lab/relay/issues/2' }, { ...issue, id: 1003, number: 3, comments: 1001, html_url: 'https://github.com/lab/relay/issues/3' }];
  const client = { request: async (_method, path) => {
    if (path.startsWith('/issues?')) return { data: cases };
    if (path.startsWith('/issues/1/comments')) return { data: [{ id: 100, user: bot, body: renderStateComment(state) }] };
    if (path.startsWith('/issues/2/comments')) return { data: [{ id: 101, user: bot, body: '<!-- lab-relay-state:v1 malformed -->' }] };
    throw new Error('Oversized issue should be detected before fetching comments');
  } };
  const directory = await mkdtemp(join(tmpdir(), 'lab-relay-quarantine-'));
  try {
    const snapshot = await exportSnapshot(client, 'lab/relay', join(directory, 'tasks.json'));
    assert.equal(snapshot.tasks.length, 1);
    assert.deepEqual(snapshot.warnings.map((entry) => entry.issueNumber), [2, 3]);
    assert.match(snapshot.warnings[0].message, /损坏/);
    assert.match(snapshot.warnings[1].message, /超过/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('export never downgrades permission or network failures into quarantine warnings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-relay-api-error-'));
  try {
    const output = join(directory, 'tasks.json');
    for (const error of [new GitHubAPIError('GitHub API returned HTTP 401'), new TypeError('network disconnected')]) {
      const client = { request: async (_method, path) => {
        if (path.startsWith('/issues?')) return { data: [issue] };
        throw error;
      } };
      await assert.rejects(() => exportSnapshot(client, 'lab/relay', output), (caught) => caught === error);
      await assert.rejects(() => readFile(output), /ENOENT/);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
