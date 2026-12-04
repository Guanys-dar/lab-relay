import assert from 'node:assert/strict';

// This creates real browser-style identities and tasks only on local previews.
// It needs no external account or fabricated authentication headers.
const origin = process.argv[2] || 'http://127.0.0.1:8787';
const url = new URL(origin);
if (url.origin !== origin || url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
  throw new Error('Only an http://127.0.0.1:<port> built preview is allowed.');
}
const identities = { owner: '实验发布者', runner: '算力提供者', rival: '另一位同学' };
const sessions = new Map();
const recoveryCodes = new Map();
const users = new Map();
async function api(path, identity, method = 'GET', body, extra = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: origin,
    ...(sessions.has(identity) ? { Cookie: sessions.get(identity) } : {}), ...extra };
  const response = await fetch(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = response.headers.get('set-cookie');
  if (cookie && identity) sessions.set(identity, cookie.split(';')[0]);
  // Development and production proxies may reject invalid origins before the
  // app and return plain text. Status assertions still verify that boundary.
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: response.statusText }; }
  return { status: response.status, data, cookie };
}
const input = {
  title: '验证任务 · 三个随机种子的对照实验', summary: '仅用于本地功能验证，不会启动实际训练。',
  codeUrl: 'https://github.com/Guanys-dar/lab-relay', codeRevision: 'a'.repeat(40),
  datasetUrl: 'https://huggingface.co/datasets/example/local-smoke-test', datasetRevision: 'b'.repeat(40),
  environment: 'Python 3.11 / PyTorch 2.5 / CUDA 12.4', command: 'python train.py --seed 42',
  gpuType: 'RTX 4090', gpuCount: 1, vramGb: 24, estimatedHours: 2, maxHours: 4,
  deadline: null, resultRequirement: '指标表、完整日志、配置快照和 checkpoint 链接。',
};
assert.equal((await api('/api/tasks')).status, 200);
assert.equal((await api('/api/tasks')).data.user, null);
assert.equal((await api('/api/identity')).data.user, null);
assert.equal((await api('/api/tasks', null, 'POST', input)).status, 401);
assert.equal((await api('/api/tasks', null, 'POST', input, {
  'oai-authenticated-user-id': 'spoofed-owner', 'oai-authenticated-user-email': 'spoofed@example.test',
})).status, 401);
assert.equal((await api('/api/identity', null, 'POST', { displayName: 'bad-origin' }, { Origin: 'https://outside.example' })).status, 403);
for (const [key, name] of Object.entries(identities)) {
  const createdIdentity = await api('/api/identity', key, 'POST', { displayName: name });
  assert.equal(createdIdentity.status, 201, `Identity creation failed (${createdIdentity.status})`);
  assert.match(createdIdentity.cookie, /HttpOnly/i);
  assert.match(createdIdentity.cookie, /SameSite=Lax/i);
  assert.equal(createdIdentity.data.user.displayName, name);
  assert.ok(createdIdentity.data.recoveryCode.length >= 40);
  recoveryCodes.set(key, createdIdentity.data.recoveryCode);
  users.set(key, createdIdentity.data.user);
  const who = await api('/api/identity', key);
  assert.deepEqual(who.data.user, createdIdentity.data.user);
  assert.equal('recoveryCode' in who.data, false);
}
assert.equal((await api('/api/identity', 'owner', 'POST', { displayName: 'overwrite' })).status, 409);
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
assert.equal((await api(`/api/tasks/${id}`)).status, 200);
assert.equal((await api(`/api/tasks/${id}`)).data.user, null);
const badCookie = sessions.get('owner').slice(0, -1) + (sessions.get('owner').endsWith('a') ? 'b' : 'a');
assert.equal((await api('/api/identity', null, 'GET', undefined, { Cookie: badCookie })).data.user, null);
const restored = await api('/api/identity/restore', 'restored', 'POST', { recoveryCode: recoveryCodes.get('owner') });
assert.equal(restored.status, 200);
assert.deepEqual(restored.data.user, users.get('owner'));
assert.equal('recoveryCode' in restored.data, false);
const oldCookie = sessions.get('owner');
assert.equal((await api('/api/identity', 'owner', 'DELETE')).status, 200);
assert.equal((await api('/api/identity', null, 'GET', undefined, { Cookie: oldCookie })).data.user, null);
assert.equal((await api('/api/tasks', 'owner', 'POST', input)).status, 401);
assert.deepEqual((await api('/api/identity', 'restored')).data.user, users.get('owner'));
assert.equal((await api('/api/identity', 'restored', 'DELETE')).status, 200);
assert.equal((await api('/api/identity', 'runner', 'DELETE')).status, 200);
assert.equal((await api('/api/identity', 'rival', 'DELETE')).status, 200);
console.log(`PASS: public reads, nickname sessions, header spoof rejection, CSRF, concurrent claim, roles, full lifecycle, ordered events, recovery, tampered cookies and revocation. Task ${id}`);
