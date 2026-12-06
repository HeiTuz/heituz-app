import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mountAdminRoutes } from '../cloud/admin.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createAdminAccount, MEMBER_PROFILE_SCOPE, mountMemberRoutes } from '../cloud/members.ts';
import { runMembersOps } from '../cloud/ops/members.ts';
import { submitAbuseReport } from '../cloud/reports.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

async function setupServer(t: test.TestContext, adminToken = 'test-admin-secret-token-1234') {
  let nowMs = Date.UTC(2026, 11, 3, 5, 0, 0);
  const idp = await fakeIdp(() => nowMs);
  t.after(() => idp.close());
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const adminEmails = new Set(['boss@heituz.com']);
  const auth = createCloudAuth(store, { ...idp.config, sessionTtlMs: 30 * 86400_000 }, () => nowMs, undefined, { adminEmails });
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => nowMs });
  const app = createCloudApp(auth, inner => {
    mountMemberRoutes(inner, auth, store, wallet, { adminEmails, now: () => nowMs });
    mountAdminRoutes(inner, { auth, store, wallet, adminToken, now: () => nowMs });
  }, { now: () => nowMs });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });
  return { server, store, wallet, auth, idp, getNow: () => nowMs, setNow: (n: number) => { nowMs = n; } };
}

test('Email register, duplicate check, login, profile update, password change, and account deletion purge', async (t) => {
  const { server, store } = await setupServer(t);
  const reg = await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'User@Example.com', password: 'password123', displayName: '유저A', platform: 'ios', marketingAgreed: true }),
  });
  assert.equal(reg.status, 201);
  const regBody = await reg.json() as { token: string; accountId: string; member: { email: string; role: string; marketingAgreed: boolean } };
  assert.equal(regBody.member.email, 'user@example.com');
  assert.equal(regBody.member.role, 'member');
  assert.equal(regBody.member.marketingAgreed, true);

  const dup = await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.com', password: 'password123', displayName: '중복' }),
  });
  assert.equal(dup.status, 409);

  const badLogin = await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.com', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  const patch = await fetch(`${server.base}/v1/me`, {
    method: 'PATCH', headers: { authorization: `Bearer ${regBody.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ displayName: '유저A수정', marketingAgreed: false }),
  });
  assert.equal((await patch.json() as { member: { displayName: string; marketingAgreed: boolean } }).member.displayName, '유저A수정');

  const pwChange = await fetch(`${server.base}/v1/me/password`, {
    method: 'POST', headers: { authorization: `Bearer ${regBody.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'password123', newPassword: 'newpassword999' }),
  });
  assert.equal(pwChange.status, 200);
  assert.equal((await fetch(`${server.base}/v1/me`, { headers: { authorization: `Bearer ${regBody.token}` } })).status, 401);

  const okLogin = await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.com', password: 'newpassword999' }),
  });
  assert.equal(okLogin.status, 200);
  const okBody = await okLogin.json() as { token: string };

  const del = await fetch(`${server.base}/v1/account`, { method: 'DELETE', headers: { authorization: `Bearer ${okBody.token}` } });
  assert.equal(del.status, 200);
  assert.equal(store.get(MEMBER_PROFILE_SCOPE, regBody.accountId, { parse: (v: unknown) => v } as never), undefined);
  const afterDelLogin = await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.com', password: 'newpassword999' }),
  });
  assert.equal(afterDelLogin.status, 401);
});

test('Social OIDC login auto-creates member profile and adminEmails promotes bootstrap admin', async (t) => {
  const { server, idp } = await setupServer(t);
  idp.tweaks.sub = 'google-user-1';
  idp.tweaks.email = 'boss@heituz.com';
  const login = await loginToCloud(server.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const me = await fetch(`${server.base}/v1/me`, { headers: { authorization: `Bearer ${login.token}` } });
  assert.equal(me.status, 200);
  const meJson = await me.json() as { member: { role: string; providers: string[]; email: string } };
  assert.equal(meJson.member.role, 'admin');
  assert.deepEqual(meJson.member.providers, ['google']);
  assert.equal(meJson.member.email, 'boss@heituz.com');
});

test('Admin auth blocks non-admin members and allows admin session + X-Admin-Token', async (t) => {
  const { server } = await setupServer(t);
  const uRes = await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'plain@example.com', password: 'password123', displayName: '일반회원' }),
  });
  const user = await uRes.json() as { token: string; accountId: string };

  const denied = await fetch(`${server.base}/v1/admin/overview`, { headers: { authorization: `Bearer ${user.token}` } });
  assert.equal(denied.status, 403);

  const html = await fetch(`${server.base}/admin`);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('x-frame-options'), 'DENY');
  assert.ok((await html.text()).includes('HeiTuz 회원 · 운영 관리자 콘솔'));

  const byToken = await fetch(`${server.base}/v1/admin/overview`, { headers: { 'x-admin-token': 'test-admin-secret-token-1234' } });
  assert.equal(byToken.status, 200);
});

test('Admin member management: role, memo, credit grant, suspend/unsuspend, reports, and audit logs', async (t) => {
  const { server, store } = await setupServer(t);
  createAdminAccount(store, { email: 'admin@heituz.com', password: 'adminpassword1', displayName: '운영자' });
  const aLogin = await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@heituz.com', password: 'adminpassword1' }),
  });
  const adminTok = (await aLogin.json() as { token: string; accountId: string });
  const uReg = await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'target@example.com', password: 'password123', displayName: '대상회원' }),
  });
  const target = await uReg.json() as { token: string; accountId: string };
  const h = { authorization: `Bearer ${adminTok.token}`, 'content-type': 'application/json' };

  // Sole admin cannot self-demote
  const selfDemote = await fetch(`${server.base}/v1/admin/members/${adminTok.accountId}`, {
    method: 'PATCH', headers: h, body: JSON.stringify({ role: 'member' }),
  });
  assert.equal(selfDemote.status, 409);

  // Update target role + memo
  const updated = await fetch(`${server.base}/v1/admin/members/${target.accountId}`, {
    method: 'PATCH', headers: h, body: JSON.stringify({ role: 'beta', adminNote: 'VIP 테스터' }),
  });
  assert.equal((await updated.json() as { member: { role: string; adminNote: string } }).member.role, 'beta');

  // Grant credits
  const granted = await fetch(`${server.base}/v1/admin/members/${target.accountId}/credits/grant`, {
    method: 'POST', headers: h, body: JSON.stringify({ amount: 250, reason: 'CS 보상' }),
  });
  assert.equal((await granted.json() as { balance: { available: number } }).balance.available, 250);

  // Suspend + block login + unsuspend
  assert.equal((await fetch(`${server.base}/v1/admin/members/${target.accountId}/suspend`, {
    method: 'POST', headers: h, body: JSON.stringify({ reason: '약관 위반' }),
  })).status, 200);
  assert.equal((await fetch(`${server.base}/v1/me`, { headers: { authorization: `Bearer ${target.token}` } })).status, 401);
  assert.equal((await fetch(`${server.base}/v1/admin/members/${target.accountId}/unsuspend`, {
    method: 'POST', headers: h, body: JSON.stringify({ reason: '소명 완료' }),
  })).status, 200);

  // Review abuse report & check audit logs
  const rep = submitAbuseReport(store, target.accountId, { reason: '스팸' });
  const rev = await fetch(`${server.base}/v1/admin/reports/${rep.reportId}/review`, {
    method: 'POST', headers: h, body: JSON.stringify({ status: 'resolved', action: 'warn', resolution: '경고' }),
  });
  assert.equal(rev.status, 200);

  const audit = await (await fetch(`${server.base}/v1/admin/audit?limit=10`, { headers: h })).json() as { items: unknown[] };
  assert.ok(audit.items.length >= 5);
});

test('cloud/ops/members CLI manages admins, roles, notes, and audit logs', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-ops-members-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const dbPath = join(dir, 'cloud.sqlite');
  const initDb = new Database(dbPath);
  createCloudStore(initDb);
  initDb.close();
  const out: string[] = [];
  const io = { out: (s: string) => out.push(s), err: () => {} };

  runMembersOps(['create-admin', '--db', dbPath, '--email', 'cli@heituz.com', '--password', 'clipass123', '--name', 'CLI관리자'], io);
  const created = JSON.parse(out.at(-1)!) as { accountId: string; role: string };
  assert.equal(created.role, 'admin');

  runMembersOps(['set-note', '--db', dbPath, '--account', created.accountId, '--note', '초기 생성', '--operator', 'ops-1'], io);
  runMembersOps(['list', '--db', dbPath, '--role', 'admin'], io);
  assert.equal((JSON.parse(out.at(-1)!) as unknown[]).length, 1);

  runMembersOps(['audit', '--db', dbPath, '--limit', '10'], io);
  assert.equal((JSON.parse(out.at(-1)!) as unknown[]).length, 1);
});

test('Email register never grants admin, rejects social email collisions, and demoted admin stays demoted on OIDC login', async (t) => {
  const { server, store, idp } = await setupServer(t);
  const regAdminEmail = await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'boss@heituz.com', password: 'password123', displayName: '사칭가입' }),
  });
  assert.equal(regAdminEmail.status, 201);
  const regJson = await regAdminEmail.json() as { member: { role: string } };
  assert.equal(regJson.member.role, 'member');

  idp.tweaks.sub = 'google-boss-2';
  idp.tweaks.email = 'boss2@heituz.com';
  const { server: s2, store: store2, idp: idp2 } = await setupServer(t);
  idp2.tweaks.sub = 'google-boss';
  idp2.tweaks.email = 'boss@heituz.com';
  const firstLogin = await loginToCloud(s2.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const dupEmailReg = await fetch(`${s2.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'boss@heituz.com', password: 'password123', displayName: '충돌가입' }),
  });
  assert.equal(dupEmailReg.status, 409);

  const secondAdmin = createAdminAccount(store2, { email: 'other-admin@heituz.com', password: 'password123', displayName: '부운영자' });
  assert.ok(secondAdmin.accountId);
  const demote = await fetch(`${s2.base}/v1/admin/members/${firstLogin.accountId}`, {
    method: 'PATCH', headers: { 'x-admin-token': 'test-admin-secret-token-1234', 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'member' }),
  });
  assert.equal(demote.status, 200);
  const reLogin = await loginToCloud(s2.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const me = await (await fetch(`${s2.base}/v1/me`, { headers: { authorization: `Bearer ${reLogin.token}` } })).json() as { member: { role: string } };
  assert.equal(me.member.role, 'member');
  assert.ok(store);
});

test('Admin cannot self-suspend or suspend/demote the last active admin via member or report endpoints', async (t) => {
  const { server, store } = await setupServer(t);
  const a1 = createAdminAccount(store, { email: 'a1@heituz.com', password: 'password123', displayName: '운영자1' });
  const a2 = createAdminAccount(store, { email: 'a2@heituz.com', password: 'password123', displayName: '운영자2' });
  const login = await (await fetch(`${server.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a1@heituz.com', password: 'password123' }),
  })).json() as { token: string };
  const h = { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' };

  assert.equal((await fetch(`${server.base}/v1/admin/members/${a1.accountId}/suspend`, {
    method: 'POST', headers: h, body: JSON.stringify({ reason: 'self' }),
  })).status, 409);
  const repSelf = submitAbuseReport(store, a1.accountId, { reason: 'self-report' });
  assert.equal((await fetch(`${server.base}/v1/admin/reports/${repSelf.reportId}/review`, {
    method: 'POST', headers: h, body: JSON.stringify({ status: 'resolved', action: 'suspend' }),
  })).status, 409);

  assert.equal((await fetch(`${server.base}/v1/admin/members/${a2.accountId}/suspend`, {
    method: 'POST', headers: h, body: JSON.stringify({ reason: 'suspend-a2' }),
  })).status, 200);
  const tokenH = { 'x-admin-token': 'test-admin-secret-token-1234', 'content-type': 'application/json' };
  assert.equal((await fetch(`${server.base}/v1/admin/members/${a1.accountId}/suspend`, {
    method: 'POST', headers: tokenH, body: JSON.stringify({ reason: 'last-active' }),
  })).status, 409);
  assert.equal((await fetch(`${server.base}/v1/admin/members/${a1.accountId}`, {
    method: 'PATCH', headers: tokenH, body: JSON.stringify({ role: 'member' }),
  })).status, 409);
});
