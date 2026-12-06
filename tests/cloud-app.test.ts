import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { createCloudStore } from '../cloud/store.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { googleOidcConfig } from '../cloud/oidc.ts';
import { createCloudApp } from '../cloud/app.ts';
import { listenCloud } from './_cloudFixtures.ts';

const input = { redirectUri: 'http://127.0.0.1:4444/callback', codeChallenge: 'a'.repeat(43) };
async function fixture(t: test.TestContext) {
  let clock = 1000;
  const db = new Database(':memory:'), store = createCloudStore(db);
  const auth = createCloudAuth(store, googleOidcConfig('fixture-client', 10000), () => clock);
  const logs: { code: string; path: string }[] = [];
  const app = createCloudApp(auth, app => {
    app.post('/v1/quotes', (_req, res) => { res.sendStatus(204); });
    app.get('/explode', () => { throw Error('secret-body-token'); });
    app.get('/forbidden', () => { throw Object.assign(Error('secret'), { status: 403 }); });
  }, { authBodyBytes: 256, jobBodyBytes: 8192, authRateLimit: 2, authRateWindowMs: 1000,
    now: () => clock, ready: store.ready, log: entry => logs.push(entry) });
  const cloud = await listenCloud(app);
  t.after(async () => { await cloud.close(); if (db.open) db.close(); });
  const post = (path: string, body: string, forwarded = '') => fetch(`${cloud.base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded }, body,
  });
  return { db, store, auth, cloud, logs, post, advance(ms: number) { clock += ms; } };
}
test('auth has a small body cap while quotes retain the larger cap; malformed JSON remains 400', async t => {
  const f = await fixture(t), body = JSON.stringify({ padding: 'a'.repeat(300) });
  assert.equal((await f.post('/v1/auth/start', body)).status, 413);
  assert.equal((await f.post('/v1/auth/finish', body)).status, 413);
  assert.equal((await f.post('/v1/quotes', body)).status, 204);
  f.advance(1000);
  assert.equal((await f.post('/v1/auth/start', '{')).status, 400);
});
test('auth limiter ignores spoofed proxy headers and expires on the injected clock', async t => {
  const f = await fixture(t);
  await f.post('/v1/auth/start', JSON.stringify(input), '1.1.1.1');
  await f.post('/v1/auth/start', JSON.stringify(input), '2.2.2.2');
  assert.equal((await f.post('/v1/auth/start', JSON.stringify(input), '3.3.3.3')).status, 429);
  f.advance(1000);
  assert.equal((await f.post('/v1/auth/start', JSON.stringify(input))).status, 200);
});
test('starting auth removes expired flows but preserves live flows and other record scopes', async t => {
  const f = await fixture(t);
  f.store.put('auth-flow', 'expired', { expiresAt: 1000 });
  f.store.put('auth-flow', 'live', { expiresAt: 2000 });
  f.store.put('quote', 'expired', { expiresAt: 1000 });
  f.auth.start(input);
  assert.equal(f.store.get('auth-flow', 'expired', z.unknown()), undefined);
  assert.deepEqual(f.store.get('auth-flow', 'live', z.unknown()), { expiresAt: 2000 });
  assert.deepEqual(f.store.get('quote', 'expired', z.unknown()), { expiresAt: 1000 });
});
test('error boundary honors 4xx and logs only code and path without body, headers or query', async t => {
  const f = await fixture(t);
  const forbidden = await fetch(`${f.cloud.base}/forbidden?token=secret`);
  assert.equal(forbidden.status, 403);
  const response = await fetch(`${f.cloud.base}/explode?token=secret`, { headers: { authorization: 'secret' } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { code: 'CLOUD_INTERNAL_ERROR' });
  assert.deepEqual(f.logs, [{ code: 'CLOUD_INPUT_INVALID', path: '/forbidden' }, { code: 'CLOUD_INTERNAL_ERROR', path: '/explode' }]);
});
test('ready probes the DB and returns 503 after it closes while health stays live', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.cloud.base}/ready`)).status, 200);
  f.db.close();
  const response = await fetch(`${f.cloud.base}/ready`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { code: 'CLOUD_DB_NOT_READY' });
  assert.equal((await fetch(`${f.cloud.base}/health`)).status, 200);
});
