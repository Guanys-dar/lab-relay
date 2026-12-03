import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { UPDATE_TASK_SQL, INSERT_EVENT_SQL } from '../app/api/_mutation.ts';

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../drizzle/', import.meta.url)).filter((name) => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8'));
  }
  db.prepare(`INSERT INTO tasks (id,title,summary,code_url,code_revision,dataset_url,dataset_revision,environment,command,gpu_type,gpu_count,vram_gb,estimated_hours,max_hours,result_requirement,owner_id,owner_name,status,created_at,updated_at,mutation_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'task-1', 'Experiment', 'Details', 'https://example.com/code', 'abc', 'https://example.com/data', 'def', 'Python', 'python train.py', '4090', 1, 24, 2, 4, 'Logs', 'owner', 'Owner', 'open', '2026-12-03', '2026-12-03', 'creation',
  );
  return db;
}
function claim(db, claimant, expectedVersion, mutation, event = mutation) {
  db.exec('BEGIN');
  try {
    const update = db.prepare(UPDATE_TASK_SQL).run('claimed', claimant, claimant, null, null, '2026-12-03', mutation, 'task-1', expectedVersion);
    db.prepare(INSERT_EVENT_SQL).run(event, 'task-1', claimant, 'claim', 'claimed', '2026-12-03', expectedVersion + 1, 'task-1', mutation);
    db.exec('COMMIT');
    return Number(update.changes);
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

test('two contenders that read the same version cannot both claim or both append events', () => {
  const db = database();
  assert.equal(claim(db, 'first', 0, 'mutation-1'), 1);
  assert.equal(claim(db, 'second', 0, 'mutation-2'), 0);
  const row = db.prepare('SELECT assignee_id, version FROM tasks').get();
  assert.equal(row.assignee_id, 'first'); assert.equal(row.version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM task_events').get().count, 1);
  db.close();
});

test('a failed event insert rolls back the status update in the shared transaction', () => {
  const db = database();
  assert.equal(claim(db, 'first', 0, 'mutation-1', 'duplicate-event'), 1);
  assert.throws(() => claim(db, 'second', 1, 'mutation-2', 'duplicate-event'));
  const row = db.prepare('SELECT assignee_id, version, mutation_id FROM tasks').get();
  assert.equal(row.assignee_id, 'first'); assert.equal(row.version, 1); assert.equal(row.mutation_id, 'mutation-1');
  db.close();
});

test('mutation token prevents a stale transition from logging against another successful update', () => {
  const db = database();
  claim(db, 'first', 0, 'mutation-1');
  db.prepare(INSERT_EVENT_SQL).run('stale-event', 'task-1', 'second', 'claim', 'stale', '2026-12-03', 2, 'task-1', 'uncommitted-token');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM task_events').get().count, 1);
  db.close();
});


test('event versions preserve causal order when timestamps are identical', () => {
  const db = database();
  // IDs intentionally sort in the opposite direction to their causal order.
  db.prepare(`INSERT INTO task_events (id,task_id,actor_name,type,body,created_at,task_version) VALUES (?,?,?,?,?,?,?)`).run('z-create', 'task-1', 'owner', 'create', 'created', '2026-12-03', 0);
  assert.equal(claim(db, 'first', 0, 'mutation-1', 'm-claim'), 1);
  db.exec('BEGIN');
  db.prepare(UPDATE_TASK_SQL).run('running', 'first', 'First', null, null, '2026-12-03', 'mutation-2', 'task-1', 1);
  db.prepare(INSERT_EVENT_SQL).run('a-start', 'task-1', 'first', 'start', 'started', '2026-12-03', 2, 'task-1', 'mutation-2');
  db.exec('COMMIT');
  const events = db.prepare('SELECT type, task_version FROM task_events ORDER BY task_version ASC, created_at ASC, id ASC').all();
  assert.deepEqual(events.map((event) => event.type), ['create', 'claim', 'start']);
  assert.deepEqual(events.map((event) => event.task_version), [0, 1, 2]);
  db.close();
});
