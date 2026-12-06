import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { mountLegalRoutes, renderLegalHtml } from '../cloud/legal.ts';
import { getMemberProfile, mountMemberRoutes, syncMemberStatus } from '../cloud/members.ts';
import { suspendAccount } from '../cloud/reports.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

test('Legal pages serve Korean/English HTML with strict security headers', async (t) => {
  const idp = await fakeIdp(Date.now);
  t.after(() => idp.close());
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, Date.now);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000 });
  const app = createCloudApp(auth, inner => {
    mountMemberRoutes(inner, auth, store, wallet);
    mountLegalRoutes(inner, { store });
  });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  for (const path of ['/legal/privacy', '/legal/terms', '/legal/account-deletion', '/legal/support']) {
    const koRes = await fetch(`${server.base}${path}`);
    assert.equal(koRes.status, 200);
    assert.equal(koRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(koRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((koRes.headers.get('content-security-policy') ?? '').includes("default-src 'self'"));
    const koHtml = await koRes.text();
    assert.ok(koHtml.includes('lang="ko"'));
    assert.ok(koHtml.includes('/legal/support'));
    if (path === '/legal/account-deletion') assert.ok(koHtml.includes('/legal/account-deletion'));

    const enRes = await fetch(`${server.base}${path}?lang=en`);
    assert.equal(enRes.status, 200);
    assert.ok((await enRes.text()).includes('lang="en"'));
  }

  const acceptEn = await fetch(`${server.base}/legal/privacy`, { headers: { 'accept-language': 'en-US,en;q=0.9' } });
  assert.ok((await acceptEn.text()).includes('HeiTuz Privacy Policy'));
});

test('Legal pages render configured support email and escape HTML characters', async (t) => {
  const idp = await fakeIdp(Date.now);
  t.after(() => idp.close());
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, Date.now);
  const app = createCloudApp(auth, inner => {
    mountLegalRoutes(inner, { store, supportEmail: 'support@heituz.example' });
  });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  for (const path of ['/legal/privacy', '/legal/terms', '/legal/account-deletion', '/legal/support']) {
    const koHtml = await (await fetch(`${server.base}${path}`)).text();
    assert.ok(koHtml.includes('mailto:support@heituz.example'), path);
    const enHtml = await (await fetch(`${server.base}${path}?lang=en`)).text();
    assert.ok(enHtml.includes('mailto:support@heituz.example'), `${path}?lang=en`);
  }

  const escaped = renderLegalHtml('support', 'en', 'team+<test>@example.com"');
  assert.ok(!escaped.includes('<test>'));
  assert.ok(escaped.includes('team+&lt;test&gt;@example.com&quot;'));
});

test('POST /legal/account-deletion verifies email+password and deletes even suspended email accounts', async (t) => {
  let nowMs = Date.UTC(2026, 11, 3, 12, 0, 0);
  const idp = await fakeIdp(() => nowMs);
  t.after(() => idp.close());
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => nowMs });
  const app = createCloudApp(auth, inner => {
    mountMemberRoutes(inner, auth, store, wallet, { now: () => nowMs });
    mountLegalRoutes(inner, { store, now: () => nowMs });
  }, { now: () => nowMs });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  const reg = await (await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'suspended@example.com', password: 'password123', displayName: '정지계정' }),
  })).json() as { accountId: string };
  suspendAccount(store, { accountId: reg.accountId, reason: 'policy', operatorId: 'admin:1' }, () => nowMs);
  syncMemberStatus(store, reg.accountId, 'suspended', nowMs);

  assert.equal((await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'suspended@example.com', password: 'password123' }),
  })).status, 403);

  assert.equal((await fetch(`${server.base}/legal/account-deletion`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'suspended@example.com', password: 'wrongpassword' }),
  })).status, 401);

  const delRes = await fetch(`${server.base}/legal/account-deletion`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'suspended@example.com', password: 'password123' }),
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { deleted: true, accountId: reg.accountId });
  assert.equal(getMemberProfile(store, reg.accountId), undefined);
});
