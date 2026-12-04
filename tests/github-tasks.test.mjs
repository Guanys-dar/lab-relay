import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORM_FIELDS, MAX_COMMENTS, MAX_EVENTS, STATE_MARKER, GitHubTaskError,
  parseIssueForm, initialState, parseCommand, reconcileIssue, readCanonicalState,
  renderStateComment, serializeState, buildSnapshot, desiredIssueState,
} from '../lib/github-tasks.mjs';

const owner = { id: 11, login: 'owner', type: 'User' };
const runner = { id: 22, login: 'runner', type: 'User' };
const rival = { id: 33, login: 'rival', type: 'User' };
const bot = { id: 41898282, login: 'github-actions[bot]', type: 'Bot' };
const fields = {
  summary: '固定配置，运行三个随机种子', codeUrl: 'https://github.com/lab/experiment', codeRevision: 'a'.repeat(40),
  datasetUrl: 'https://huggingface.co/datasets/lab/example', datasetRevision: 'b'.repeat(40),
  environment: 'Python 3.12 / CUDA 12', command: 'python train.py --seed 42', gpuType: 'RTX 4090',
  gpuCount: '1', vramGb: '24', estimatedHours: '2', maxHours: '4', deadline: '_No response_', resultRequirement: '日志、指标、checkpoint 链接',
};
function issue(overrides = {}) {
  return { id: 1001, number: 7, html_url: 'https://github.com/lab/relay/issues/7', title: '[实验] 复现实验',
    body: Object.entries(FORM_FIELDS).map(([key, label]) => `### ${label}\n\n${['command', 'environment'].includes(key) ? `\`\`\`text\n${fields[key]}\n\`\`\`` : fields[key]}`).join('\n\n'),
    user: owner, created_at: '2026-12-04T01:00:00Z', state: 'open', comments: 0, labels: [{ name: 'experiment' }], ...overrides };
}
function comment(id, user, body, overrides = {}) {
  const time = new Date(Date.UTC(2026, 11, 4, 2, 0, id)).toISOString();
  return { id, user, body, created_at: time, updated_at: time, ...overrides };
}
function canonical(state, id = 900) { return comment(id, bot, renderStateComment(state)); }

test('Issue Form parsing preserves fenced commands, validates resources and rejects duplicate headings', () => {
  const source = issue(); const parsed = parseIssueForm(source);
  assert.equal(parsed.title, '复现实验'); assert.equal(parsed.command, fields.command);
  assert.equal(parsed.gpuCount, 1); assert.equal(parsed.deadline, null);
  const withHeadingInCode = source.body.replace('python train.py --seed 42', 'echo ready\n### this-is-code\npython train.py');
  assert.match(parseIssueForm(issue({ body: withHeadingInCode })).command, /### this-is-code/);
  assert.throws(() => parseIssueForm(issue({ body: `${source.body}\n\n### GPU 数量\n\n8` })), /重复/);
  assert.throws(() => parseIssueForm(issue({ body: source.body.replace('### GPU 数量\n\n1', '### GPU 数量\n\n-2') })), /GPU 数量/);
  assert.throws(() => parseIssueForm(issue({ pull_request: {} })), /Pull Request/);
});

test('commands have explicit syntax and never execute embedded shell or extra commands', () => {
  assert.equal(parseCommand('普通讨论'), null);
  assert.equal(parseCommand('/claim').action, 'claim');
  assert.deepEqual(parseCommand('/submit https://example.com/results\n指标与日志已上传'), { action: 'submit', resultUrl: 'https://example.com/results', note: '指标与日志已上传' });
  for (const text of ['/claim extra', '/claim\n/start', '/submit https://example.com', '/submit javascript:alert(1)\nnote', '/fail', '/destroy', '/fail broken\n/cancel', '/submit https://example.com\n/approve']) {
    assert.throws(() => parseCommand(text));
  }
});

test('only the trusted GitHub Actions bot can supply canonical task state', () => {
  const source = issue(); const state = initialState(source);
  assert.equal(readCanonicalState([comment(900, runner, renderStateComment(state))], source), null);
  assert.equal(readCanonicalState([comment(900, { ...bot, login: 'other[bot]' }, renderStateComment(state))], source), null);
  assert.equal(readCanonicalState([comment(900, { ...bot, type: 'User' }, renderStateComment(state))], source), null);
  assert.equal(readCanonicalState([canonical(state)], source).state.task.ownerId, 'gh_11');
  assert.throws(() => readCanonicalState([canonical(state), canonical(state, 901)], source), /多个/);
  assert.throws(() => readCanonicalState([comment(900, bot, `<!-- ${STATE_MARKER}\n{bad}\n-->`)], source), /损坏/);
  assert.throws(() => readCanonicalState([comment(900, bot, `<!-- ${STATE_MARKER} malformed -->`)], source), /损坏/);
  assert.throws(() => readCanonicalState([comment(900, bot, `<!--  ${STATE_MARKER}\r\n${JSON.stringify(state)}\r\n-->`)], source), /损坏/);
});

test('reconciliation sorts claimants by numeric comment ID and rejects self-claim', () => {
  const source = issue();
  const comments = [comment(102, rival, '/claim'), comment(100, owner, '/claim'), comment(101, runner, '/claim')];
  const result = reconcileIssue(source, comments);
  assert.equal(result.state.task.assigneeId, 'gh_22');
  assert.deepEqual(result.state.processedCommandIds, [100, 101, 102]);
  assert.deepEqual(result.state.recentOutcomes.map((entry) => entry.status), ['rejected', 'accepted', 'rejected']);
  assert.deepEqual(result.state.events.map((entry) => entry.type), ['create', 'claim']);
});

test('pinned specifications and command ledger survive issue edits and duplicate workflow runs', () => {
  const original = issue(); const claim = comment(101, runner, '/claim');
  const first = reconcileIssue(original, [claim]);
  const edited = issue({ title: '[实验] changed title', body: 'malformed replacement body' });
  const retry = reconcileIssue(edited, [claim, canonical(first.state)]);
  assert.equal(retry.changed, false); assert.equal(retry.state.task.title, '复现实验');
  assert.equal(retry.state.events.length, 2);
  assert.deepEqual(retry.state.processedCommandIds, [101]);
});

test('edited commands cannot backdate a claim ahead of newly posted comments', () => {
  const result = reconcileIssue(issue(), [
    comment(99, rival, '/claim', { updated_at: '2026-12-04T06:00:00Z' }), comment(101, runner, '/claim'),
  ]);
  assert.equal(result.state.task.assigneeId, 'gh_22');
  assert.match(result.state.recentOutcomes[0].message, /已编辑/);
});

test('full command lifecycle enforces roles and preserves a causal event history', () => {
  const result = reconcileIssue(issue(), [
    comment(101, runner, '/claim'), comment(102, rival, '/start'), comment(103, runner, '/start'),
    comment(104, owner, '/cancel stop'), comment(105, runner, '/submit https://example.com/first\n首次结果'),
    comment(106, runner, '/approve'), comment(107, owner, '/request_changes 请补充配置'),
    comment(108, runner, '/submit https://example.com/final\n已补充配置'), comment(109, owner, '/approve'),
  ]);
  assert.equal(result.state.task.status, 'completed');
  assert.equal(result.state.task.resultUrl, 'https://example.com/final');
  assert.deepEqual(result.state.events.map((event) => event.type), ['create', 'claim', 'start', 'submit', 'request_changes', 'submit', 'approve']);
  assert.equal(desiredIssueState(result.state.task), 'closed');
  assert.equal(desiredIssueState({ status: 'running' }), 'open');
  assert.equal(desiredIssueState({ status: 'cancelled' }), 'closed');
});

test('unrecognized commands receive a rejection receipt and are not retried forever', () => {
  const source = issue(); const bad = comment(101, runner, '/sudo rm -rf /');
  const first = reconcileIssue(source, [bad]);
  assert.equal(first.state.task.status, 'open'); assert.equal(first.state.recentOutcomes[0].status, 'rejected');
  const second = reconcileIssue(source, [bad, canonical(first.state)]);
  assert.equal(second.changed, false); assert.equal(second.state.processedCommandIds.length, 1);
});

test('JSON comments escape HTML comment terminators and roundtrip without changing experiment data', () => {
  const source = issue(); const state = initialState(source);
  state.task.summary = '--><script>alert(1)</script><!--';
  const json = serializeState(state);
  assert.doesNotMatch(json, /[<>]/); assert.deepEqual(JSON.parse(json), state);
  const body = renderStateComment(state);
  assert.equal((body.match(/<!--/g) || []).length, 1);
  assert.equal(readCanonicalState([comment(900, bot, body)], source).state.task.summary, state.task.summary);
});

test('caps fail explicitly rather than silently dropping unprocessed commands', () => {
  assert.throws(() => reconcileIssue(issue(), Array.from({ length: MAX_COMMENTS + 1 }, (_, index) => comment(index + 1, runner, 'discussion'))), /超过/);
  const source = issue(); const state = initialState(source);
  state.events = Array.from({ length: MAX_EVENTS }, (_, index) => ({ ...state.events[0], id: `event-${index}` }));
  assert.throws(() => reconcileIssue(source, [canonical(state), comment(1001, runner, '/claim')]), /上限/);
  assert.throws(() => serializeState({ text: '很长'.repeat(20000) }), /上限/);
});

test('snapshot exports only display data and newest 200 tasks with source links', () => {
  const state = initialState(issue());
  const states = Array.from({ length: 205 }, (_, index) => ({ ...state, task: { ...state.task, id: `gh_issue_${index}`, issueNumber: index + 1 } }));
  const snapshot = buildSnapshot('lab/relay', states, '2026-12-04T08:00:00Z');
  assert.equal(snapshot.tasks.length, 200); assert.equal(snapshot.tasks[0].issueNumber, 205);
  assert.equal(snapshot.repository.issueFormUrl, 'https://github.com/lab/relay/issues/new?template=experiment.yml');
  assert.doesNotMatch(JSON.stringify(snapshot), /processedCommandIds|recentOutcomes/);
});
