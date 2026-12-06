import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { z } from 'zod';
import {
  ACCOUNT_TOMBSTONE_SCOPE,
  deleteAccount,
  readAccountTombstone,
  tombstoneKey,
} from '../cloud/accountDeletion.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { backupCloudDb } from '../cloud/backup.ts';
import { verifyCloudBackup } from '../cloud/backupVerify.ts';
import { mountCloudConsent } from '../cloud/consent.ts';
import { createDailyFree, DAILY_FREE_GLOBAL_SCOPE, DAILY_FREE_REGRANT_SCOPE } from '../cloud/dailyFree.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { jobSchema } from '../cloud/jobStore.ts';
import { startCloud } from '../cloud/main.ts';
import { CloudQuotes } from '../cloud/quotes.ts';
import { keepResult } from '../cloud/results.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudInput, cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';

const kstMs = (iso: string) => Date.parse(iso);
const tokenHash = (token: string) => createHash('sha256').update(token).digest('base64url');

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

async function oidcCloudFixture(t: test.TestContext, startMs = kstMs('2026-11-29T10:00:00+09:00')) {
  let nowMs = startMs;
  const dir = makeTempDir(t, 'cloud-acct-del-');
  const db = new Database(join(dir, 'cloud.sqlite'));
  const idp = await fakeIdp(() => nowMs);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  const dailyFree = createDailyFree(store, wallet, { now: () => nowMs });
  const jobsFx = await cloudJobsFixture(t);
  const quotes = new CloudQuotes(store, wallet, jobsFx.pricing, () => nowMs, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, jobsFx.port, () => nowMs);
  const worker = new CloudWorker(jobs);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const logs: Array<{ code: string; path: string }> = [];
  const revokes: Array<{ issuer: string; sub: string; accountId: string }> = [];
  let revokeError: Error | undefined;
  const app = createCloudApp(auth, expressApp => {
    mountCloudConsent(expressApp, auth, store, () => nowMs, true);
    mountCloudJobs(expressApp, auth, jobs, worker, true, { now: () => nowMs });
  }, {
    now: () => nowMs,
    log: entry => logs.push(entry),
    onRevokeIdentity: async identity => {
      revokes.push(identity);
      if (revokeError) throw revokeError;
    },
  });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); await idp.close(); if (db.open) db.close(); });
  const login = () => loginToCloud(server.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const call = (path: string, method: string, token?: string, body?: unknown) => fetch(`${server.base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    dir, db, store, wallet, dailyFree, jobs, worker, auth, idp, logs, revokes, login, call,
    at(next: number) { nowMs = next; },
    now: () => nowMs,
    failRevoke(err?: Error) { revokeError = err; },
  };
}

function seedAccountOperationalScopes(
  store: ReturnType<typeof createCloudStore>,
  wallet: ReturnType<typeof createWallet>,
  accountId: string,
  sub: string,
  nowMs: number,
) {
  store.put('identity', JSON.stringify(['https://issuer.example', sub]), accountId);
  store.put('device-session', tokenHash(`${accountId}-tok-1`), { accountId, expiresAt: nowMs + 60_000 });
  store.put('device-session', tokenHash(`${accountId}-tok-2`), { accountId, expiresAt: nowMs + 60_000 });
  store.put('consent', `${accountId}:${BETA_CONSENT_VERSION}`, { accountId, version: BETA_CONSENT_VERSION, acceptedAt: nowMs });
  wallet.grantBeta(accountId, 50, nowMs + 86400_000, `${accountId}-beta`, 'op-1');
  wallet.reserve(accountId, `${accountId}-job`, 10);
  store.put('quote', `${accountId}-quote`, {
    quoteId: `${accountId}-quote`, accountId, usedBy: `${accountId}-job`,
    policyVersion: 'v1', inputDigest: 'digest', chargeCredits: 10, basis: 'exact', expiresAt: nowMs + 60_000,
  });
  store.put('job', `${accountId}-job`, {
    id: `${accountId}-job`, accountId, clientAttemptId: `${accountId}-att`, inputDigest: 'digest',
    quoteId: `${accountId}-quote`, state: 'succeeded', settlement: 'committed', chargeCredits: 10,
    chargedCredits: 10, code: null, ref: null, submittedAt: nowMs, firstCompletedAt: nowMs,
    cancelRequested: false, lookupEnded: true, lifecycleSeconds: 86400, resultHash: 'hash', evidenceId: null,
  });
  store.put('job-attempt', JSON.stringify([accountId, `${accountId}-att`]), `${accountId}-job`);
  keepResult(store, `${accountId}-job`, cloudPng, 'image/png', { requestId: `${accountId}-req`, billableUnits: '1' });
  store.put('segment-job', `${accountId}-seg`, { id: `${accountId}-seg`, accountId, taskId: 't1', state: 'succeeded', segments: [], code: null });
  store.put('segment-limit', accountId, { count: 2, expiresAt: nowMs + 3600_000 });
  store.put(DAILY_FREE_REGRANT_SCOPE, `day:${accountId}:2026-11-29`, { kind: 'day', accountId, kstDate: '2026-11-29', count: 1, updatedAt: nowMs });
}

function seedPaymentScopes(store: ReturnType<typeof createCloudStore>, accountId: string, jobId: string, nowMs: number) {
  const enrollmentId = `${accountId}-enr`;
  store.put('plan-enrollment', enrollmentId, {
    enrollmentId, accountId, planId: 'pro', pendingPlanId: null, status: 'active', cycleIndex: 0,
    anchorAt: nowMs, registrationId: `${accountId}-reg`, billingKeyRef: 'bk-1', cardLabel: 'Visa',
    chargeFailures: 0, dueAt: null, failureCode: null, createdAt: nowMs, pendingSince: nowMs,
    everGranted: true, canceledAt: null, endedAt: null, endReason: null, keyPurgeError: null,
  });
  store.put('plan-account', accountId, enrollmentId);
  store.put('plan-registration', `${accountId}-reg`, enrollmentId);
  store.put('plan-payment', `${accountId}-pay`, {
    paymentId: `${accountId}-pay`, accountId, enrollmentId, kind: 'cycle', cycleIndex: 0,
    amountKrw: 9900, billingKeyRef: 'bk-1', orderName: 'Pro', status: 'paid', failureCode: null,
    createdAt: nowMs, paidAt: nowMs, grant: null, targetPlanId: 'pro', fromPlanId: null,
    granted: true, refundDue: null, revoke: null,
  });
  store.put('plan-event', `${accountId}-evt`, nowMs);
  store.put('billing-evidence', JSON.stringify([jobId, 'ev-1']), { evidenceId: 'ev-1', requestId: `${accountId}-req`, charge: 'charged', credits: 10 });
}

test('DELETE /v1/account requires auth, bypasses consent guard, invokes revoke safely, and invalidates sessions', async t => {
  const fx = await oidcCloudFixture(t);
  assert.equal((await fx.call('/v1/account', 'DELETE')).status, 401);

  const session = await fx.login();
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', session.token)).status, 403);
  fx.failRevoke(new Error('apple-upstream-down'));

  const deleted = await fx.call('/v1/account', 'DELETE', session.token);
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: true, accountId: session.accountId });
  assert.equal(fx.revokes.length, 1);
  assert.deepEqual(fx.revokes[0], { issuer: fx.idp.config.issuer, sub: 'same-google-subject', accountId: session.accountId });
  assert.equal(fx.logs.some(e => e.code === 'CLOUD_REVOKE_IDENTITY_FAILED' && e.path === '/v1/account'), true);

  assert.equal((await fx.call('/v1/session', 'GET', session.token)).status, 401);
  assert.equal((await fx.call('/v1/wallet', 'GET', session.token)).status, 401);
  assert.equal((await fx.call('/v1/account', 'DELETE', session.token)).status, 401);
});

test('deleteAccount purges all 16 scopes for target account while isolating other accounts', async t => {
  const dir = makeTempDir(t, 'cloud-del-scopes-');
  const db = new Database(join(dir, 'cloud.sqlite'));
  t.after(() => { if (db.open) db.close(); });
  const nowMs = kstMs('2026-11-29T12:00:00+09:00');
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  seedAccountOperationalScopes(store, wallet, 'acct-1', 'sub-1', nowMs);
  seedAccountOperationalScopes(store, wallet, 'acct-2', 'sub-2', nowMs);

  const result = await deleteAccount(store, 'acct-1', { now: () => nowMs });
  assert.equal(result.deleted, true);
  assert.equal(result.accountId, 'acct-1');
  assert.equal(result.tombstoneHash, tombstoneKey('https://issuer.example', 'sub-1'));
  for (const scope of [
    'device-session', 'identity', 'consent', 'bucket', 'grant-key', 'hold', 'wallet-entry',
    'quote', 'job', 'job-attempt', 'result', 'result-candidate', 'fal-result-evidence',
    'segment-job', 'segment-limit', DAILY_FREE_REGRANT_SCOPE,
  ]) {
    assert.equal(result.deletedCounts[scope]! >= 1, true, `expected deleted count >= 1 for ${scope}`);
  }

  assert.equal(store.idsByValue('identity', 'acct-1').length, 0);
  assert.equal(store.get('segment-limit', 'acct-1', z.unknown()), undefined);
  assert.equal(store.get('result', 'acct-1-job', z.unknown()), undefined);
  assert.equal(store.list('bucket', z.object({ accountId: z.string() })).every(b => b.accountId === 'acct-2'), true);
  assert.equal(store.list('device-session', z.object({ accountId: z.string() })).length, 2);
  assert.equal(store.idsByValue('identity', 'acct-2').length, 1);
  assert.ok(store.get('segment-limit', 'acct-2', z.unknown()));
  assert.ok(store.get('result', 'acct-2-job', z.unknown()));
});

test('deleteAccount preserves plan-* and billing-evidence payment records', async t => {
  const dir = makeTempDir(t, 'cloud-del-pay-');
  const db = new Database(join(dir, 'cloud.sqlite'));
  t.after(() => { if (db.open) db.close(); });
  const nowMs = kstMs('2026-11-29T12:00:00+09:00');
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  seedAccountOperationalScopes(store, wallet, 'acct-pay', 'sub-pay', nowMs);
  seedPaymentScopes(store, 'acct-pay', 'acct-pay-job', nowMs);

  const res = await deleteAccount(store, 'acct-pay', { now: () => nowMs });
  assert.equal(res.preservedPaymentRecords, 5);
  assert.ok(store.get('plan-enrollment', 'acct-pay-enr', z.unknown()));
  assert.ok(store.get('plan-account', 'acct-pay', z.unknown()));
  assert.ok(store.get('plan-registration', 'acct-pay-reg', z.unknown()));
  assert.ok(store.get('plan-payment', 'acct-pay-pay', z.unknown()));
  assert.ok(store.get('plan-event', 'acct-pay-evt', z.unknown()));
  assert.ok(store.get('billing-evidence', JSON.stringify(['acct-pay-job', 'ev-1']), z.unknown()));
  assert.equal(store.get('job', 'acct-pay-job', z.unknown()), undefined);
  assert.equal(store.list('bucket', z.unknown()).length, 0);
});

test('tombstone blocks same-day daily free after delete + OIDC rejoin and resets on KST D+1', async t => {
  const fx = await oidcCloudFixture(t, kstMs('2026-11-29T23:50:00+09:00'));
  const first = await fx.login();
  assert.equal((await fx.call('/v1/consents', 'POST', first.token, { version: BETA_CONSENT_VERSION })).status, 200);
  const g1 = await fx.call('/v1/wallet/daily-free', 'POST', first.token);
  assert.equal(g1.status, 200);
  assert.equal((await g1.json()).amount, 10);

  assert.equal((await fx.call('/v1/account', 'DELETE', first.token)).status, 200);
  const tombstone = readAccountTombstone(fx.store, fx.idp.config.issuer, 'same-google-subject');
  assert.ok(tombstone);
  assert.equal(tombstone.lastDailyFreeDate, '2026-11-29');
  assert.equal(tombstone.enrollmentCount, 0);
  const rawTombstones = JSON.stringify(fx.store.listEntries(ACCOUNT_TOMBSTONE_SCOPE, z.unknown()));
  assert.equal(rawTombstones.includes('same-google-subject'), false);
  assert.equal(rawTombstones.includes(fx.idp.config.issuer), false);

  const second = await fx.login();
  assert.notEqual(second.accountId, first.accountId);
  assert.equal((await fx.call('/v1/consents', 'POST', second.token, { version: BETA_CONSENT_VERSION })).status, 200);
  const blocked = await fx.call('/v1/wallet/daily-free', 'POST', second.token);
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), {
    code: 'ALREADY_GRANTED_TODAY', granted: false, reason: 'ALREADY_GRANTED_TODAY', kstDate: '2026-11-29',
  });
  assert.equal(fx.wallet.balance(second.accountId).granted, 0);
  assert.deepEqual(fx.store.get(DAILY_FREE_GLOBAL_SCOPE, '2026-11-29', z.object({ count: z.number() })), { count: 1 });

  // Deleting and rejoining a 3rd time on the same day remains blocked.
  assert.equal((await fx.call('/v1/account', 'DELETE', second.token)).status, 200);
  const third = await fx.login();
  assert.equal((await fx.call('/v1/consents', 'POST', third.token, { version: BETA_CONSENT_VERSION })).status, 200);
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', third.token)).status, 429);

  // Next KST day succeeds cleanly.
  fx.at(kstMs('2026-11-30T00:00:00+09:00'));
  const nextDay = await fx.call('/v1/wallet/daily-free', 'POST', third.token);
  assert.equal(nextDay.status, 200);
  const nextBody = await nextDay.json();
  assert.equal(nextBody.granted, true);
  assert.equal(nextBody.kstDate, '2026-11-30');
  assert.equal(nextBody.amount, 10);
});

test('tombstone carries over 1/day and 3/month regrant caps across delete + rejoin', async t => {
  const fx = await oidcCloudFixture(t, kstMs('2026-11-01T10:00:00+09:00'));
  const s1 = await fx.login();
  assert.equal(fx.dailyFree.grantDailyFree(s1.accountId).granted, true);
  fx.wallet.reserve(s1.accountId, 'j1', 7);
  fx.wallet.settle(s1.accountId, 'j1', 7);
  assert.equal(fx.dailyFree.regrantDailyFreeOnChargedFailure(s1.accountId, 'j1').granted, true);

  assert.equal((await fx.call('/v1/account', 'DELETE', s1.token)).status, 200);
  const s2 = await fx.login();
  assert.deepEqual(fx.dailyFree.regrantDailyFreeOnChargedFailure(s2.accountId, 'j2', { amount: 10 }), {
    granted: false, reason: 'DAILY_REGRANT_LIMIT', kstDate: '2026-11-01', kstMonth: '2026-11',
  });

  fx.at(kstMs('2026-11-02T10:00:00+09:00'));
  assert.equal(fx.dailyFree.regrantDailyFreeOnChargedFailure(s2.accountId, 'j2', { amount: 10 }).granted, true);
  const s2Fresh = await fx.login();
  assert.equal(s2Fresh.accountId, s2.accountId);
  assert.equal((await fx.call('/v1/account', 'DELETE', s2Fresh.token)).status, 200);

  fx.at(kstMs('2026-11-03T10:00:00+09:00'));
  const s3 = await fx.login();
  assert.equal(fx.dailyFree.regrantDailyFreeOnChargedFailure(s3.accountId, 'j3', { amount: 10 }).granted, true);
  assert.equal((await fx.call('/v1/account', 'DELETE', s3.token)).status, 200);

  fx.at(kstMs('2026-11-04T10:00:00+09:00'));
  const s4 = await fx.login();
  assert.deepEqual(fx.dailyFree.regrantDailyFreeOnChargedFailure(s4.accountId, 'j4', { amount: 10 }), {
    granted: false, reason: 'MONTHLY_REGRANT_LIMIT', kstDate: '2026-11-04', kstMonth: '2026-11',
  });

  fx.at(kstMs('2026-12-01T00:00:00+09:00'));
  const nextMonth = fx.dailyFree.regrantDailyFreeOnChargedFailure(s4.accountId, 'j5', { amount: 10 });
  assert.equal(nextMonth.granted, true);
  assert.equal(nextMonth.kstMonth, '2026-12');
});

test('verifyCloudBackup passes 100% on SQLite DB after DELETE /v1/account', async t => {
  const dir = makeTempDir(t, 'cloud-del-backup-');
  const dbPath = join(dir, 'live.sqlite');
  const backupDir = join(dir, 'backups');
  const jobsFx = await cloudJobsFixture(t);
  let nowMs = kstMs('2026-11-29T12:00:00+09:00');
  const cloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: dbPath,
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
    IMGGEN2_CLOUD_PORT: '0',
    IMGGEN2_CLOUD_REQUIRE_CONSENT: '1',
  }, { falPort: jobsFx.port, pricing: jobsFx.pricing, now: () => nowMs });
  t.after(() => cloud.close());

  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  for (const [acct, tok] of [['acct-a', 'tok-a'], ['acct-b', 'tok-b']] as const) {
    cloud.store.put('identity', JSON.stringify(['https://accounts.google.com', `sub-${acct}`]), acct);
    cloud.store.put('device-session', tokenHash(tok), { accountId: acct, expiresAt: nowMs + 86400_000 });
    cloud.wallet.grantBeta(acct, 40, nowMs + 86400_000, `grant-${acct}`, 'op-1');
  }
  const q1 = await cloud.quotes.issue('acct-a', cloudInput);
  const j1 = await cloud.jobs.create('acct-a', { clientAttemptId: 'att-a1', quoteId: q1.quote.quoteId, input: cloudInput });
  await cloud.worker.inspect('acct-a', j1.id);
  const q2 = await cloud.quotes.issue('acct-a', cloudInput);
  const j2 = await cloud.jobs.create('acct-a', { clientAttemptId: 'att-a2', quoteId: q2.quote.quoteId, input: cloudInput });
  const reqId2 = cloud.store.get('job', j2.id, jobSchema)!.ref!.requestId;
  cloud.worker.applyBilling('acct-a', j2.id, { evidenceId: 'ev-a2', requestId: reqId2, charge: 'charged', credits: 7 });
  const q3 = await cloud.quotes.issue('acct-b', cloudInput);
  await cloud.jobs.create('acct-b', { clientAttemptId: 'att-b1', quoteId: q3.quote.quoteId, input: cloudInput });

  // Delete acct-a without accepting consent -> succeeds and leaves acct-b + billing-evidence + tombstone valid.
  const delA = await fetch(`${base}/v1/account`, { method: 'DELETE', headers: { authorization: 'Bearer tok-a' } });
  assert.equal(delA.status, 200);
  const b1 = await backupCloudDb(cloud.db, backupDir, { now: () => new Date(nowMs) });
  assert.equal(verifyCloudBackup(b1.filePath).accounts, 1);

  nowMs += 1000;
  const delB = await fetch(`${base}/v1/account`, { method: 'DELETE', headers: { authorization: 'Bearer tok-b' } });
  assert.equal(delB.status, 200);
  const b2 = await backupCloudDb(cloud.db, backupDir, { now: () => new Date(nowMs) });
  const summary2 = verifyCloudBackup(b2.filePath);
  assert.equal(summary2.accounts, 0);
  assert.equal(summary2.scopes[ACCOUNT_TOMBSTONE_SCOPE], 2);
  assert.equal(summary2.scopes['billing-evidence'], 1);
});
