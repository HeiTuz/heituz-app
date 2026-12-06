import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { backupCloudDb } from '../cloud/backup.ts';
import { verifyCloudBackup } from '../cloud/backupVerify.ts';
import { createDailyFree, kstDateKey, kstMonthKey, nextKstMidnightMs } from '../cloud/dailyFree.ts';
import { startCloud } from '../cloud/main.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { bucketSchema } from '../cloud/walletSchema.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.ts';
import { cloudInput, cloudJobsFixture } from './_cloudJobsFixture.ts';

function kstMs(isoKst: string): number {
  return Date.parse(isoKst);
}

function walletFixture(t: test.TestContext, startMs = kstMs('2026-11-29T10:00:00+09:00')) {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-daily-free-'));
  const dbPath = join(dir, 'cloud.sqlite');
  let nowMs = startMs;
  const db = new Database(dbPath);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  const dailyFree = createDailyFree(store, wallet, { now: () => nowMs });
  t.after(() => {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return {
    dir, dbPath, db, store, wallet, dailyFree,
    now: () => nowMs,
    at(next: number) { nowMs = next; },
  };
}

function assertInvariants(wallet: ReturnType<typeof createWallet>, accountId: string) {
  const b = wallet.balance(accountId), entries = wallet.ledger(accountId);
  assert.equal(b.granted, b.available + b.held + b.spent + b.expired);
  const sum = (kind: string) => entries.filter(e => e.kind === kind).reduce((n, e) => n + e.amount, 0);
  assert.equal(b.granted, sum('grant'));
  assert.equal(b.spent, sum('commit') - sum('refund'));
  assert.equal(b.held, sum('reserve') - sum('commit') - sum('release'));
  assert.equal(b.expired, sum('expire'));
  return b;
}

async function httpCloudFixture(t: test.TestContext, extraEnv: Record<string, string> = {}, startMs = kstMs('2026-11-29T23:59:59+09:00')) {
  const f = await cloudJobsFixture(t);
  let nowMs = startMs;
  const cloud = await startCloud(
    {
      IMGGEN2_CLOUD_DB_PATH: ':memory:',
      IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
      IMGGEN2_CLOUD_HOST: '127.0.0.1',
      IMGGEN2_CLOUD_PORT: '0',
      ...extraEnv,
    },
    { falPort: f.port, pricing: f.pricing, now: () => nowMs },
  );
  t.after(() => cloud.close());
  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const addToken = (accountId: string, token: string) => {
    cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId, expiresAt: nowMs + 10 * 86400_000 });
  };
  const call = (path: string, method: string, token?: string, body?: unknown) => fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { f, cloud, addToken, call, at(next: number) { nowMs = next; }, now: () => nowMs };
}

test('KST date, month, and next midnight boundaries switch cleanly at 00:00:00 KST', () => {
  const before = kstMs('2026-11-29T23:59:59.999+09:00');
  const midnight = kstMs('2026-11-30T00:00:00.000+09:00');
  const monthEnd = kstMs('2026-11-30T23:59:59.999+09:00');
  const nextMonth = kstMs('2026-12-01T00:00:00.000+09:00');
  assert.equal(kstDateKey(before), '2026-11-29');
  assert.equal(kstDateKey(midnight), '2026-11-30');
  assert.equal(nextKstMidnightMs(before), midnight);
  assert.equal(nextKstMidnightMs(midnight), kstMs('2026-12-01T00:00:00.000+09:00'));
  assert.equal(kstMonthKey(monthEnd), '2026-11');
  assert.equal(kstMonthKey(nextMonth), '2026-12');
});

test('grantDailyFree is idempotent per KST day and resets cleanly at KST midnight', t => {
  const fx = walletFixture(t, kstMs('2026-11-29T23:59:59+09:00'));
  const first = fx.dailyFree.grantDailyFree('acct-1');
  assert.equal(first.granted, true);
  assert.equal(first.replayed, false);
  assert.equal(first.kstDate, '2026-11-29');
  assert.equal(first.bucket.source, 'trial');
  assert.equal(first.bucket.amount, 10);
  assert.equal(first.bucket.expiresAt, kstMs('2026-11-30T00:00:00+09:00'));

  const replay = fx.dailyFree.grantDailyFree('acct-1');
  assert.equal(replay.granted, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.bucket.grantId, first.bucket.grantId);
  assert.equal(fx.wallet.trialAvailable('acct-1'), 10);
  assert.equal(assertInvariants(fx.wallet, 'acct-1').available, 10);

  fx.at(kstMs('2026-11-30T00:00:00+09:00'));
  assert.equal(fx.wallet.trialAvailable('acct-1'), 0);
  assert.equal(assertInvariants(fx.wallet, 'acct-1').expired, 10);

  const nextDay = fx.dailyFree.grantDailyFree('acct-1');
  assert.equal(nextDay.granted, true);
  assert.equal(nextDay.replayed, false);
  assert.equal(nextDay.kstDate, '2026-11-30');
  assert.notEqual(nextDay.bucket.grantId, first.bucket.grantId);
  assert.equal(fx.wallet.trialAvailable('acct-1'), 10);
  assert.equal(assertInvariants(fx.wallet, 'acct-1').granted, 20);
});

test('expired trial release and refund expire cleanly without 30-day compensation and pass verifyCloudBackup', async t => {
  const fx = walletFixture(t, kstMs('2026-11-29T23:50:00+09:00'));
  const g1 = fx.dailyFree.grantDailyFree('acct-rel');
  assert.equal(g1.granted, true);
  fx.wallet.grant({ accountId: 'acct-rel', source: 'addon', reason: 'pack', operatorId: null, amount: 5, expiresAt: kstMs('2026-11-30T00:00:00+09:00'), idempotencyKey: 'addon-1' });
  fx.wallet.reserve({ accountId: 'acct-rel', requestId: 'job-rel', amount: 15 });

  const g2 = fx.dailyFree.grantDailyFree('acct-ref');
  assert.equal(g2.granted, true);
  fx.wallet.reserve({ accountId: 'acct-ref', requestId: 'job-ref', amount: 10 });
  fx.wallet.settle('acct-ref', 'job-ref', 10);

  // Move past KST midnight while job-rel is held and job-ref is committed.
  fx.at(kstMs('2026-11-30T00:00:01+09:00'));
  fx.wallet.settle('acct-rel', 'job-rel', 0);
  fx.wallet.refund('acct-ref', 'job-ref');

  const relBal = assertInvariants(fx.wallet, 'acct-rel');
  // 10 trial expired without compensation; 5 expired addon produced 5 compensation.
  assert.deepEqual({ available: relBal.available, held: relBal.held, spent: relBal.spent, expired: relBal.expired, granted: relBal.granted },
    { available: 5, held: 0, spent: 0, expired: 15, granted: 20 });
  const refBal = assertInvariants(fx.wallet, 'acct-ref');
  assert.deepEqual({ available: refBal.available, held: refBal.held, spent: refBal.spent, expired: refBal.expired, granted: refBal.granted },
    { available: 0, held: 0, spent: 0, expired: 10, granted: 10 });

  const compBuckets = fx.store.list('bucket', bucketSchema).filter(b => b.source === 'compensation');
  assert.equal(compBuckets.length, 1);
  assert.equal(compBuckets[0]?.accountId, 'acct-rel');
  assert.equal(compBuckets[0]?.amount, 5);

  const backupDir = join(fx.dir, 'backups');
  const backed = await backupCloudDb(fx.db, backupDir);
  const verified = verifyCloudBackup(backed.filePath);
  assert.equal(verified.accounts, 2);
});

test('skipTrial reserves only non-trial buckets and rejects when only trial credits exist', t => {
  const fx = walletFixture(t);
  fx.dailyFree.grantDailyFree('acct-only-trial', { dailyCredits: 10 });
  assert.throws(() => fx.wallet.reserve({ accountId: 'acct-only-trial', requestId: 'req-1', amount: 7, skipTrial: true }), { code: 'CREDIT_INSUFFICIENT_BALANCE' });
  assert.equal(fx.wallet.trialAvailable('acct-only-trial'), 10);
  assert.equal(fx.wallet.hold('acct-only-trial', 'req-1'), undefined);

  fx.dailyFree.grantDailyFree('acct-mixed', { dailyCredits: 10 });
  fx.wallet.grant({ accountId: 'acct-mixed', source: 'addon', reason: 'pack', operatorId: null, amount: 12, expiresAt: fx.now() + 86400_000, idempotencyKey: 'pack-1' });
  const hold = fx.wallet.reserve({ accountId: 'acct-mixed', requestId: 'req-2', amount: 8, skipTrial: true });
  assert.equal(hold.allocations.length, 1);
  assert.equal(fx.store.get('bucket', hold.allocations[0]!.grantId, bucketSchema)?.source, 'addon');
  assert.equal(fx.wallet.trialAvailable('acct-mixed'), 10);
  assert.equal(assertInvariants(fx.wallet, 'acct-mixed').available, 14);
  assert.throws(() => fx.wallet.reserve({ accountId: 'acct-mixed', requestId: 'req-3', amount: 8, skipTrial: true }), { code: 'CREDIT_INSUFFICIENT_BALANCE' });
});

test('charged-failure regrant enforces 1/KST-day and 3/KST-month caps and is idempotent per jobId', t => {
  const fx = walletFixture(t, kstMs('2026-11-01T10:00:00+09:00'));
  const g1 = fx.dailyFree.grantDailyFree('acct-1');
  assert.equal(g1.granted, true);
  fx.wallet.reserve({ accountId: 'acct-1', requestId: 'job-1', amount: 7 });
  fx.wallet.settle('acct-1', 'job-1', 7);

  const r1 = fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-1');
  assert.equal(r1.granted, true);
  assert.equal(r1.replayed, false);
  assert.equal(r1.bucket.amount, 7);
  assert.equal(r1.bucket.expiresAt, kstMs('2026-11-02T00:00:00+09:00'));

  const r1Replay = fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-1');
  assert.equal(r1Replay.granted, true);
  assert.equal(r1Replay.replayed, true);
  assert.equal(r1Replay.bucket.grantId, r1.bucket.grantId);

  const sameDayDenied = fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-2', { amount: 10 });
  assert.deepEqual(sameDayDenied, { granted: false, reason: 'DAILY_REGRANT_LIMIT', kstDate: '2026-11-01', kstMonth: '2026-11' });

  // Paid-only job does not consume regrant quota.
  fx.wallet.grant({ accountId: 'acct-1', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: fx.now() + 90 * 86400_000, idempotencyKey: 'paid-1' });
  fx.wallet.reserve({ accountId: 'acct-1', requestId: 'job-paid', amount: 7, skipTrial: true });
  fx.wallet.settle('acct-1', 'job-paid', 7);
  fx.at(kstMs('2026-11-02T00:00:00+09:00'));
  assert.deepEqual(fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-paid'),
    { granted: false, reason: 'NO_TRIAL_CHARGE', kstDate: '2026-11-02', kstMonth: '2026-11' });

  assert.equal(fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-2', { amount: 10 }).granted, true);
  fx.at(kstMs('2026-11-03T12:00:00+09:00'));
  assert.equal(fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-3', { amount: 10 }).granted, true);

  fx.at(kstMs('2026-11-30T23:59:59+09:00'));
  assert.deepEqual(fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-4', { amount: 10 }),
    { granted: false, reason: 'MONTHLY_REGRANT_LIMIT', kstDate: '2026-11-30', kstMonth: '2026-11' });
  const job1Replay = fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-1');
  assert.equal(job1Replay.granted, true);
  assert.equal('replayed' in job1Replay && job1Replay.replayed, true);

  fx.at(kstMs('2026-12-01T00:00:00+09:00'));
  const nextMonth = fx.dailyFree.regrantDailyFreeOnChargedFailure('acct-1', 'job-4', { amount: 10 });
  assert.equal(nextMonth.granted, true);
  assert.equal(nextMonth.kstMonth, '2026-12');
  assertInvariants(fx.wallet, 'acct-1');
});

test('POST /v1/wallet/daily-free enforces global daily circuit breaker and resets at KST midnight', async t => {
  const fx = await httpCloudFixture(t, { IMGGEN2_CLOUD_DAILY_FREE_CREDITS: '8', IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT: '2' });
  fx.addToken('acct-1', 'tok-1');
  fx.addToken('acct-2', 'tok-2');
  fx.addToken('acct-3', 'tok-3');
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST')).status, 401);

  const res1 = await (await fx.call('/v1/wallet/daily-free', 'POST', 'tok-1')).json();
  assert.equal(res1.granted, true);
  assert.equal(res1.replayed, false);
  assert.equal(res1.amount, 8);
  assert.equal(res1.balance.trialAvailable, 8);

  const replay1 = await (await fx.call('/v1/wallet/daily-free', 'POST', 'tok-1')).json();
  assert.equal(replay1.granted, true);
  assert.equal(replay1.replayed, true);
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', 'tok-2')).status, 200);

  const capped = await fx.call('/v1/wallet/daily-free', 'POST', 'tok-3');
  assert.equal(capped.status, 429);
  assert.deepEqual(await capped.json(), { code: 'GLOBAL_DAILY_LIMIT', granted: false, reason: 'GLOBAL_DAILY_LIMIT', kstDate: '2026-11-29' });
  assert.equal(fx.cloud.wallet.balance('acct-3').granted, 0);
  assert.equal((await (await fx.call('/v1/wallet/daily-free', 'POST', 'tok-1')).json()).replayed, true);

  fx.at(kstMs('2026-11-30T00:00:00+09:00'));
  assert.equal((await (await fx.call('/v1/wallet', 'GET', 'tok-1')).json()).trialAvailable, 0);
  const res3 = await fx.call('/v1/wallet/daily-free', 'POST', 'tok-3');
  assert.equal(res3.status, 200);
  assert.equal((await res3.json()).kstDate, '2026-11-30');
});

test('POST /v1/jobs with skipTrial preserves trial bucket and respects consent/beta guards', async t => {
  const fx = await httpCloudFixture(t, { IMGGEN2_CLOUD_REQUIRE_CONSENT: '1' }, kstMs('2026-11-29T12:00:00+09:00'));
  fx.addToken('acct-1', 'tok-1');
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', 'tok-1')).status, 403);
  assert.equal((await fx.call('/v1/consents', 'POST', 'tok-1', { version: BETA_CONSENT_VERSION })).status, 200);
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', 'tok-1')).status, 200);

  const { quote: q1 } = await (await fx.call('/v1/quotes', 'POST', 'tok-1', cloudInput)).json();
  const deniedTrialOnly = await fx.call('/v1/jobs', 'POST', 'tok-1', { clientAttemptId: 'skip-only-trial', quoteId: q1.quoteId, input: cloudInput, skipTrial: true });
  assert.equal(deniedTrialOnly.status, 409);
  assert.deepEqual(await deniedTrialOnly.json(), { code: 'CREDIT_INSUFFICIENT_BALANCE' });

  fx.cloud.wallet.grant({ accountId: 'acct-1', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: fx.now() + 86400_000, idempotencyKey: 'addon-http' });
  const { quote: q2 } = await (await fx.call('/v1/quotes', 'POST', 'tok-1', cloudInput)).json();
  const paidReq = { clientAttemptId: 'skip-paid', quoteId: q2.quoteId, input: cloudInput, skipTrial: true };
  assert.equal((await fx.call('/v1/jobs', 'POST', 'tok-1', paidReq)).status, 200);
  assert.equal((await fx.call('/v1/jobs', 'POST', 'tok-1', { ...paidReq, skipTrial: false })).status, 409);

  const walletAfterPaid = await (await fx.call('/v1/wallet', 'GET', 'tok-1')).json();
  assert.equal(walletAfterPaid.trialAvailable, 10);
  assert.equal(walletAfterPaid.held, 7);

  const { quote: q3 } = await (await fx.call('/v1/quotes', 'POST', 'tok-1', cloudInput)).json();
  assert.equal((await fx.call('/v1/jobs', 'POST', 'tok-1', { clientAttemptId: 'use-trial', quoteId: q3.quoteId, input: cloudInput })).status, 200);
  assert.equal((await (await fx.call('/v1/wallet', 'GET', 'tok-1')).json()).trialAvailable, 3);
});
