import assert from 'node:assert/strict';

// Run against `npm start`, never against a public host. Headers simulate the
// authentication gateway only on a built Worker bound to local loopback.
const origin = process.argv[2] || 'http://127.0.0.1:8787';
const url = new URL(origin);
if (url.origin !== origin || url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
  throw new Error('Only an http://127.0.0.1:<port> built preview is allowed.');
}
const identities = {
  owner: ['smoke-owner', '实验发布者'],
  runner: ['smoke-runner', '算力提供者'],
  rival: ['smoke-rival', '另一位同学'],
};
async function api(path, identity, method = 'GET', body, extra = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: origin, ...extra };
  if (identity) {
    headers['oai-authenticated-user-id'] = identities[identity][0];
    headers['oai-authenticated-user-email'] = `${identity}@example.test`;
    headers['oai-authenticated-user-full-name'] = encodeURIComponent(identities[identity][1]);
    headers['oai-authenticated-user-full-name-encoding'] = 'percent-encoded-utf-8';
  }
  const response = await fetch(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const input = {
  title: '验证任务 · 三个随机种子的对照实验', summary: '仅用于本地功能验证，不会启动实际训练。',
  codeUrl: 'https://github.com/Guanys-dar/lab-relay', codeRevision: 'a'.repeat(40),
  datasetUrl: 'https://huggingface.co/datasets/example/local-smoke-test', datasetRevision: 'b'.repeat(40),
  environment: 'Python 3.11 / PyTorch 2.5 / CUDA 12.4', command: 'python train.py --seed 42',
  gpuType: 'RTX 4090', gpuCount: 1, vramGb: 24, estimatedHours: 2, maxHours: 4,
  deadline: null, resultRequirement: '指标表、完整日志、配置快照和 checkpoint 链接。',
};
assert.equal((await api('/api/tasks')).status, 401);
assert.equal((await api('/api/tasks', 'owner', 'POST', input, { Origin: 'https://outside.example' })).status, 403);
assert.equal((await api('/api/tasks', 'owner', 'POST', { ...input, gpuCount: -1 })).status, 400);
const created = await api('/api/tasks', 'owner', 'POST', input);
assert.equal(created.status, 201, JSON.stringify(created));
const id = created.data.task.id;
const endpoint = `/api/tasks/${id}/actions`;
const act = (who, action, extra = {}) => api(endpoint, who, 'POST', { action, ...extra });
assert.equal((await act('owner', 'claim')).status, 403);
const race = await Promise.all([act('runner', 'claim'), act('rival', 'claim')]);
assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
const winner = race[0].status === 200 ? 'runner' : 'rival';
const loser = winner === 'runner' ? 'rival' : 'runner';
assert.equal((await act(loser, 'start')).status, 403);
assert.equal((await act(winner, 'start')).data.task.status, 'running');
assert.equal((await act('owner', 'cancel')).status, 409);
assert.equal((await act(winner, 'submit', { resultUrl: 'javascript:alert(1)', note: 'bad' })).status, 400);
const result = { resultUrl: 'https://example.com/results/local-test', note: '已运行指定配置，指标没有提升，交付文件齐全。' };
assert.equal((await act(winner, 'submit', result)).data.task.status, 'submitted');
assert.equal((await act(winner, 'approve')).status, 403);
assert.equal((await act('owner', 'request_changes', { note: '请补充随机种子记录。' })).data.task.status, 'running');
assert.equal((await act(winner, 'submit', { ...result, note: '已补充全部随机种子和配置记录。' })).data.task.status, 'submitted');
assert.equal((await act('owner', 'approve')).data.task.status, 'completed');
assert.equal((await act(winner, 'start')).status, 409);
const detail = await api(`/api/tasks/${id}`, 'rival');
assert.equal(detail.status, 200);
assert.equal(detail.data.task.status, 'completed');
assert.deepEqual(detail.data.events.map((event) => event.type), ['create', 'claim', 'start', 'submit', 'request_changes', 'submit', 'approve']);
assert.ok((await api('/api/tasks', 'rival')).data.tasks.some((task) => task.id === id));
console.log(`PASS: unauthenticated access, validation, CSRF, concurrent claim, roles, full lifecycle, event integrity, shared reads. Task ${id}`);
