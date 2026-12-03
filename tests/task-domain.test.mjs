import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTaskInput, validateActionInput, transitionTask, assertSameOrigin } from '../lib/task-domain.ts';

const owner = { userId: 'owner', displayName: '发布者' };
const helper = { userId: 'helper', displayName: '接单者' };
const stranger = { userId: 'stranger', displayName: '其他同学' };
const input = {
  title: '复现实验', summary: '固定参数跑三个随机种子', codeUrl: 'https://github.com/lab/example', codeRevision: 'a'.repeat(40),
  datasetUrl: 'https://huggingface.co/datasets/lab/example', datasetRevision: 'b'.repeat(40),
  environment: 'Python 3.12 / PyTorch', command: 'python train.py --seed 42', gpuType: 'RTX 4090',
  gpuCount: 2, vramGb: 24, estimatedHours: 2, maxHours: 4, deadline: '2026-12-20', resultRequirement: '日志、指标和 checkpoint',
};
const task = {
  ...input, id: 't1', ownerId: owner.userId, ownerName: owner.displayName, assigneeId: null, assigneeName: null,
  status: 'open', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z', resultUrl: null, resultNote: null,
};
const action = (name, extra = {}) => validateActionInput({ action: name, ...extra });
const expectStatus = (fn, status) => assert.throws(fn, (error) => error.status === status);

test('validation accepts fixed experiment fields but discards client-supplied identity/status', () => {
  const validated = validateTaskInput({ ...input, ownerId: 'impersonated', status: 'completed' });
  assert.deepEqual(validated, input);
  assert.equal(validateTaskInput({ ...input, deadline: '' }).deadline, null);
});

test('validation rejects executable links, credential URLs, invalid resources and impossible dates', () => {
  for (const overrides of [
    { codeUrl: 'javascript:alert(1)' }, { datasetUrl: 'https://secret:password@example.com/data' },
    { gpuCount: 0 }, { gpuCount: 1.5 }, { gpuCount: '2' }, { vramGb: -1 }, { estimatedHours: Infinity },
    { estimatedHours: 8, maxHours: 2 }, { deadline: '2026-02-30' }, { title: ' ' }, { command: 'a'.repeat(4001) },
  ]) expectStatus(() => validateTaskInput({ ...input, ...overrides }), 400);
});

test('submitting results requires a HTTPS link and explanatory note', () => {
  expectStatus(() => action('submit'), 400);
  expectStatus(() => action('submit', { note: 'finished', resultUrl: 'http://example.com/results' }), 400);
  expectStatus(() => action('fail'), 400);
  expectStatus(() => action('request_changes'), 400);
  expectStatus(() => action('destroy'), 400);
});

test('normal lifecycle permits helper execution and owner acceptance', () => {
  let current = { ...task, ...transitionTask(task, helper, action('claim')) };
  assert.equal(current.assigneeId, helper.userId);
  current = { ...current, ...transitionTask(current, helper, action('start')) };
  current = { ...current, ...transitionTask(current, helper, action('submit', { resultUrl: 'https://example.com/results', note: '三个种子均已完成' })) };
  assert.equal(current.status, 'submitted');
  assert.equal(current.resultNote, '三个种子均已完成');
  current = { ...current, ...transitionTask(current, owner, action('approve')) };
  assert.equal(current.status, 'completed');
});

test('identity and state rules prevent self-claims, hijacking and premature acceptance', () => {
  expectStatus(() => transitionTask(task, owner, action('claim')), 403);
  const claimed = { ...task, ...transitionTask(task, helper, action('claim')) };
  expectStatus(() => transitionTask(claimed, stranger, action('claim')), 409);
  expectStatus(() => transitionTask(claimed, stranger, action('start')), 403);
  expectStatus(() => transitionTask(claimed, helper, action('approve')), 403);
  expectStatus(() => transitionTask(claimed, owner, action('approve')), 409);
  const running = { ...claimed, ...transitionTask(claimed, helper, action('start')) };
  expectStatus(() => transitionTask(running, owner, action('cancel')), 409);
  expectStatus(() => transitionTask(running, helper, action('release')), 409);
});

test('release, failed retry and result corrections preserve the responsible roles', () => {
  const claimed = { ...task, ...transitionTask(task, helper, action('claim')) };
  const released = transitionTask(claimed, helper, action('release'));
  assert.equal(released.status, 'open'); assert.equal(released.assigneeId, null);
  const failed = { ...claimed, ...transitionTask(claimed, helper, action('fail', { note: '显存不足' })) };
  expectStatus(() => transitionTask(failed, helper, action('reopen')), 403);
  const reopened = transitionTask(failed, owner, action('reopen'));
  assert.equal(reopened.status, 'open'); assert.equal(reopened.assigneeId, null);
  const submitted = { ...claimed, status: 'submitted', resultUrl: 'https://example.com/run', resultNote: 'done' };
  const correction = transitionTask(submitted, owner, action('request_changes', { note: '请补充 seed 3 日志' }));
  assert.equal(correction.status, 'running'); assert.equal(correction.assigneeId, helper.userId);
});

test('mutation requests require a same-origin browser context', () => {
  assert.doesNotThrow(() => assertSameOrigin(new Request('https://lab.example/api/tasks', { headers: { origin: 'https://lab.example' } })));
  expectStatus(() => assertSameOrigin(new Request('https://lab.example/api/tasks')), 403);
  expectStatus(() => assertSameOrigin(new Request('https://lab.example/api/tasks', { headers: { origin: 'https://evil.example' } })), 403);
  expectStatus(() => assertSameOrigin(new Request('https://lab.example/api/tasks', { headers: { origin: 'https://lab.example', 'sec-fetch-site': 'cross-site' } })), 403);
});
