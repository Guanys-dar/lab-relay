import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import {
  IdentityError, validateDisplayName, validateRecoveryCode, randomSecret, hashCredential,
  readSessionToken, sessionCookie, sessionExpiry, sessionIsValid, userFromSession,
  SESSION_MAX_AGE_SECONDS, SESSION_LOOKUP_SQL, RATE_LIMIT_SQL,
} from '../lib/identity.ts';

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../drizzle/', import.meta.url)).filter((name) => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8'));
  }
  return db;
}

test('nicknames are trimmed, bounded and free of control or direction-spoofing characters', () => {
  assert.equal(validateDisplayName('  小林  '), '小林');
  assert.equal(validateDisplayName('a'.repeat(40)), 'a'.repeat(40));
  for (const value of ['', '   ', 'a'.repeat(41), 'x\ny', 'x\u202ey', 'x\u0000y', null, {}]) {
    assert.throws(() => validateDisplayName(value), IdentityError);
  }
});

test('recovery codes use independent 256-bit random secrets and strict format', () => {
  const first = randomSecret(); const second = randomSecret();
  assert.match(first, /^[a-f0-9]{64}$/); assert.notEqual(first, second);
  assert.equal(validateRecoveryCode(` lr_${first} `), `lr_${first}`);
  for (const value of ['lr_short', `lr_${'z'.repeat(64)}`, first, `lr_${first}${' '.repeat(128)}`, null, {}]) assert.throws(() => validateRecoveryCode(value), IdentityError);
});

test('credential hashes are deterministic, irreversible-sized and domain-separated', async () => {
  const token = randomSecret();
  const sessionHash = await hashCredential(token, 'session');
  assert.match(sessionHash, /^[a-f0-9]{64}$/); assert.notEqual(sessionHash, token);
  assert.equal(sessionHash, await hashCredential(token, 'session'));
  assert.notEqual(sessionHash, await hashCredential(token, 'recovery'));
  assert.notEqual(sessionHash, await hashCredential(randomSecret(), 'session'));
});

test('cookie authentication ignores platform headers, rejects duplicates and only trusts the proper HTTPS cookie', () => {
  const token = randomSecret();
  const fakePlatform = { 'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': 'owner@example.com' };
  assert.equal(readSessionToken(new Request('https://lab.example/api/tasks', { headers: fakePlatform })), null);
  assert.equal(readSessionToken(new Request('https://lab.example', { headers: { cookie: `lr_session=${token}` } })), null);
  assert.equal(readSessionToken(new Request('https://lab.example', { headers: { cookie: `__Host-lr_session=${token}`, ...fakePlatform } })), token);
  assert.equal(readSessionToken(new Request('https://lab.example', { headers: { cookie: `__Host-lr_session=${token}; __Host-lr_session=${token}` } })), null);
  assert.equal(readSessionToken(new Request('https://lab.example', { headers: { cookie: '__Host-lr_session=bad' } })), null);
  assert.equal(readSessionToken(new Request('http://127.0.0.1:8787', { headers: { cookie: `lr_session=${token}` } })), token);
});

test('HTTPS session cookies are host-only, HttpOnly, Secure, same-site and expire in 30 days', () => {
  const request = new Request('https://lab.example'); const token = randomSecret();
  const cookie = sessionCookie(request, token);
  assert.ok(cookie.startsWith(`__Host-lr_session=${token};`));
  assert.match(cookie, /; Path=\//); assert.match(cookie, /; HttpOnly/); assert.match(cookie, /; Secure/);
  assert.match(cookie, /; SameSite=Lax/); assert.match(cookie, /; Max-Age=2592000/); assert.doesNotMatch(cookie, /Domain=/);
  const clear = sessionCookie(request, '', true);
  assert.match(clear, /^__Host-lr_session=;/); assert.match(clear, /Max-Age=0/);
  assert.doesNotMatch(sessionCookie(new Request('http://127.0.0.1'), token), /; Secure/);
});

test('session expiry has a strict boundary and never treats absent sessions as identities', () => {
  const now = 1_800_000_000_000;
  assert.equal(sessionExpiry(now), now + SESSION_MAX_AGE_SECONDS * 1000);
  assert.equal(sessionIsValid(now, now), false); assert.equal(sessionIsValid(now + 1, now), true);
  assert.equal(userFromSession(null, now), null);
  assert.equal(userFromSession({ userId: 'a', displayName: 'A', expiresAt: now }, now), null);
  assert.deepEqual(userFromSession({ userId: 'a', displayName: 'A', expiresAt: now + 1 }, now), { userId: 'a', displayName: 'A' });
});

test('persisted session lookup checks hashed credentials, expiry, restoration and current-session revocation', async () => {
  const db = database(); const now = 1_800_000_000_000;
  const recovery = `lr_${randomSecret()}`;
  const firstToken = randomSecret(); const secondToken = randomSecret();
  const recoveryHash = await hashCredential(recovery, 'recovery');
  const firstHash = await hashCredential(firstToken, 'session');
  const secondHash = await hashCredential(secondToken, 'session');
  db.prepare('INSERT INTO identities (id,display_name,recovery_hash,created_at) VALUES (?,?,?,?)').run('user-a', '昵称', recoveryHash, now);
  db.prepare('INSERT INTO identity_sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(firstHash, 'user-a', now, sessionExpiry(now));
  const lookup = (hash, at) => db.prepare(SESSION_LOOKUP_SQL).get(hash, at);
  assert.equal(lookup(firstToken, now), undefined, 'raw secret is not a database lookup key');
  assert.equal(lookup(firstHash, now).userId, 'user-a');
  assert.equal(lookup(firstHash, sessionExpiry(now)), undefined);
  const restored = db.prepare('SELECT id FROM identities WHERE recovery_hash = ?').get(await hashCredential(recovery, 'recovery'));
  assert.equal(restored.id, 'user-a');
  db.prepare('INSERT INTO identity_sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(secondHash, restored.id, now, sessionExpiry(now));
  db.prepare('DELETE FROM identity_sessions WHERE token_hash = ?').run(firstHash);
  assert.equal(lookup(firstHash, now), undefined);
  assert.equal(lookup(secondHash, now).userId, 'user-a', 'logout revokes only the current session');
  assert.equal(db.prepare('SELECT recovery_hash FROM identities').get().recovery_hash, recoveryHash);
  assert.notEqual(recoveryHash, recovery);
  db.close();
});

test('rate limits count atomically across attempts and reset at the time boundary', () => {
  const db = database();
  const now = 100_000; const duration = 60_000;
  const hit = (at, key = 'identity:create:test') => db.prepare(RATE_LIMIT_SQL).get(key, at + duration, at, at);
  assert.equal(hit(now).count, 1);
  assert.equal(hit(now).count, 2);
  assert.equal(hit(now + duration - 1).count, 3);
  const reset = hit(now + duration);
  assert.equal(reset.count, 1); assert.equal(reset.resetAt, now + duration * 2);
  assert.equal(hit(now, 'identity:create:another').count, 1);
  db.close();
});
