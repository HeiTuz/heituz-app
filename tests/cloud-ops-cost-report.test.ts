import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { STORE_PURCHASE_SCOPE } from '../cloud/billing/mobileIap.ts';
import { runCostReport } from '../cloud/ops/cost-report.ts';
import { ABUSE_REPORT_SCOPE, suspendAccount } from '../cloud/reports.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';

function runSummary(argv: string[]) {
  const lines: string[] = [];
  runCostReport(argv, { out: line => lines.push(line), err: () => undefined });
  return JSON.parse(lines.join('\n'));
}

test('cost-report aggregates jobs, moderation exclusions, wallet credits, estimated KRW cost, store revenue, and window filters', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-cost-report-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const dbPath = join(dir, 'cloud.db');
  const db = new Database(dbPath);
  const store = createCloudStore(db);
  const t1 = Date.parse('2026-12-01T10:00:00Z');
  const t2 = Date.parse('2026-12-02T10:00:00Z');
  const wallet = createWallet(store, { compensationTtlMs: 86_400_000, now: () => t1 });

  store.put('identity', JSON.stringify(['https://issuer.example', 'sub-1']), 'acct-1');
  store.put('identity', JSON.stringify(['https://issuer.example', 'sub-2']), 'acct-2');
  suspendAccount(store, { accountId: 'acct-2', reason: 'test', operatorId: 'op-1' }, () => t2);

  wallet.grant({ accountId: 'acct-1', source: 'addon', reason: 'pack', operatorId: null, amount: 10, expiresAt: t2 + 99_999_999, idempotencyKey: 'g1' });
  wallet.reserve('acct-1', 'req-1', 2);
  wallet.settle('acct-1', 'req-1', 1);

  const baseJob = {
    accountId: 'acct-1', inputDigest: 'd', quoteId: 'q', chargeCredits: 1, chargedCredits: 1, settlement: 'committed',
    code: null, ref: null, submittedAt: t1, firstCompletedAt: t1, lifecycleSeconds: 60,
    cancelRequested: false, lookupEnded: false, resultHash: 'h', evidenceId: null, updatedAt: t1,
  };
  // 1 succeeded style image (68 KRW)
  store.put('job', 'j-style', { ...baseJob, id: 'j-style', clientAttemptId: 'a1', state: 'succeeded' });
  // 1 succeeded face_sheet (104 KRW)
  store.put('job', 'j-face', { ...baseJob, id: 'j-face', clientAttemptId: 'a2', state: 'succeeded', enrollment: { kind: 'face_sheet', templateVersion: 'face-sheet-v4', isSheet: true } });
  // 1 succeeded video (335 KRW)
  store.put('job', 'j-vid', { ...baseJob, id: 'j-vid', clientAttemptId: 'a3', kind: 'video', state: 'succeeded', submittedAt: t2, updatedAt: t2 });
  // 1 moderation rejected (excluded from successRateExcludingModeration)
  store.put('job', 'j-mod', { ...baseJob, id: 'j-mod', clientAttemptId: 'a4', state: 'failed', settlement: 'released', code: 'CLOUD_MODERATION_REJECTED', resultHash: null, submittedAt: t2, updatedAt: t2 });
  // 1 technical failure + held
  store.put('job', 'j-fail', { ...baseJob, id: 'j-fail', clientAttemptId: 'a5', state: 'failed', settlement: 'held', resultHash: null, submittedAt: t2, updatedAt: t2 });

  store.put(STORE_PURCHASE_SCOPE, 'app_store:tx-1', {
    key: 'app_store:tx-1', store: 'app_store', accountId: 'acct-1', productId: 'heituz.pack.10',
    kind: 'pack', transactionId: 'tx-1', originalTransactionId: 'tx-1', credits: 10, priceKrw: 1500,
    status: 'granted', grantIdempotencyKey: 'k1', environment: 'production', purchasedAt: t1, grantedAt: t1,
    expiresAt: t1 + 1000, refundedAt: null, refundReason: null, revokedCredits: 0, unrecoveredCredits: 0,
  });
  store.put(STORE_PURCHASE_SCOPE, 'play:tx-2', {
    key: 'play:tx-2', store: 'play', accountId: 'acct-1', productId: 'heituz.pack.30',
    kind: 'pack', transactionId: 'tx-2', originalTransactionId: 'tx-2', credits: 30, priceKrw: 4400,
    status: 'refunded', grantIdempotencyKey: 'k2', environment: 'production', purchasedAt: t1, grantedAt: t1,
    expiresAt: t1 + 1000, refundedAt: t2, refundReason: 'user-refund', revokedCredits: 30, unrecoveredCredits: 0,
  });
  store.put(ABUSE_REPORT_SCOPE, 'rep-1', {
    reportId: 'rep-1', accountId: 'acct-1', targetJobId: null, reason: 'bad', detail: null,
    status: 'open', createdAt: t1, reviewedAt: null, reviewedBy: null, resolution: null, action: null,
  });
  db.close();

  const summary = runSummary(['summary', '--db', dbPath]);
  assert.equal(summary.accounts.totalIdentities, 2);
  assert.equal(summary.accounts.activeSuspended, 1);
  assert.equal(summary.jobs.total, 5);
  assert.equal(summary.jobs.succeeded, 3);
  assert.equal(summary.jobs.moderationRejected, 1);
  assert.equal(summary.jobs.held, 1);
  assert.equal(summary.jobs.successRateExcludingModeration, 0.75); // 3 / (5 - 1)
  assert.equal(summary.estimatedCostKrw.total, 68 + 104 + 335);
  assert.equal(summary.credits.committed, 1);
  assert.equal(summary.credits.released, 1);
  assert.equal(summary.storeRevenue.grossKrw, 5900);
  assert.equal(summary.storeRevenue.refundedKrw, 4400);
  assert.equal(summary.storeRevenue.netKrw, 1500);
  assert.equal(summary.reports.open, 1);

  const day2Only = runSummary(['summary', '--db', dbPath, '--since', '2026-12-02T00:00:00Z']);
  assert.equal(day2Only.jobs.total, 3);
  assert.equal(day2Only.estimatedCostKrw.total, 335);
  assert.equal(day2Only.storeRevenue.grossKrw, 0);
  assert.equal(day2Only.storeRevenue.refundedKrw, 4400);
});
