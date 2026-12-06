import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { jobSchema } from '../cloud/jobStore.ts';
import { KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';
import { runHeldJobs } from '../cloud/ops/held-jobs.ts';

const NOW = 1_000;
const env = {};
const ref = (requestId: string) => ({ endpointId: 'e', requestId, statusUrl: 's', responseUrl: 'r', cancelUrl: 'c' });

function job(id: string, over: Record<string, unknown>) {
  return { id, accountId: 'acct-1', clientAttemptId: `attempt-${id}`, inputDigest: 'd', quoteId: 'q', state: 'unknown',
    settlement: 'held', chargeCredits: 7, chargedCredits: null, code: 'FAL_LOOKUP_FAILED', ref: ref(`fal-${id}`),
    submittedAt: 1, firstCompletedAt: null, cancelRequested: false, lookupEnded: true, lifecycleSeconds: 86400,
    resultHash: null, evidenceId: null, ...over };
}

function heldDb() {
  const path = join(mkdtempSync(join(tmpdir(), 'cloud-ops-held-')), 'cloud.db');
  const db = new Database(path);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => NOW });
  wallet.grantBeta('acct-1', 100, 2000, 'beta', 'operator');
  for (const [id, over] of [['held-1', {}], ['held-2', {}], ['open-1', { state: 'accepted', lookupEnded: false }]] as const) {
    wallet.reserve('acct-1', id, 7);
    store.insert('job', id, job(id, over));
  }
  db.close();
  return path;
}

function run(argv: string[], now = NOW) {
  const lines: string[] = [];
  runHeldJobs(argv, { out: line => lines.push(line), err: () => undefined }, env, () => now);
  return JSON.parse(lines.join('\n'));
}

function inspect(path: string) {
  const db = new Database(path);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => NOW });
  const result = { balance: wallet.balance('acct-1'), jobs: store.list('job', jobSchema) };
  db.close();
  return result;
}

const apply = (db: string, jobId: string, charge: string, extra: string[] = []) => ['apply', '--db', db,
  '--account', 'acct-1', '--job', jobId, '--evidence-id', `ev-${jobId}`, '--request-id', `fal-${jobId}`, '--charge', charge, ...extra];

test('list shows only held jobs whose lookup ended, and changes nothing', () => {
  const db = heldDb();
  const before = JSON.stringify(inspect(db));
  const listed = run(['list', '--db', db]);
  assert.deepEqual(listed.map((row: { jobId: string }) => row.jobId), ['held-1', 'held-2']);
  assert.equal(listed[0].accountId, 'acct-1');
  assert.equal(listed[0].chargeCredits, 7);
  assert.equal(listed[0].code, 'FAL_LOOKUP_FAILED');
  assert.equal(JSON.stringify(inspect(db)), before);
});

test('applying not-charged evidence releases the reservation and the job leaves the list', () => {
  const db = heldDb();
  assert.equal(inspect(db).balance.held, 21);
  const view = run(apply(db, 'held-1', 'not-charged'));
  assert.equal(view.settlement, 'released');
  const after = inspect(db);
  assert.equal(after.balance.held, 14);
  assert.equal(after.balance.spent, 0);
  assert.deepEqual(run(['list', '--db', db]).map((row: { jobId: string }) => row.jobId), ['held-2']);
  const replay = run(apply(db, 'held-1', 'not-charged'));
  assert.equal(replay.settlement, 'released');
  assert.equal(inspect(db).balance.held, 14);
});

test('applying charged evidence commits only the human-entered credits', () => {
  const db = heldDb();
  const view = run(apply(db, 'held-2', 'charged', ['--credits', '5']));
  assert.equal(view.settlement, 'committed');
  assert.equal(view.chargedCredits, 5);
  const after = inspect(db);
  assert.equal(after.balance.spent, 5);
  assert.equal(after.balance.held, 14);
});

test('evidence for another fal request and unknown evidence settle nothing', () => {
  const db = heldDb();
  const wrong = apply(db, 'held-1', 'not-charged').map(v => v === 'fal-held-1' ? 'fal-other' : v);
  assert.throws(() => run(wrong), { code: 'CREDIT_EVIDENCE_MISMATCH' });
  assert.equal(run(apply(db, 'held-1', 'unknown')).settlement, 'held');
  assert.throws(() => run(apply(db, 'held-1', 'maybe')), /--charge/);
  assert.equal(inspect(db).balance.held, 21);
});

function refless(over: Record<string, unknown> = {}) {
  const path = join(mkdtempSync(join(tmpdir(), 'cloud-ops-held-')), 'cloud.db');
  const db = new Database(path);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => NOW });
  wallet.grantBeta('acct-1', 100, 2000, 'beta', 'operator');
  wallet.reserve('acct-1', 'lost-1', 7);
  store.insert('job', 'lost-1', job('lost-1', { ref: null, lookupEnded: false, ...over }));
  db.close();
  return path;
}
const noRef = (db: string, extra: string[] = []) => ['apply', '--db', db, '--account', 'acct-1', '--job', 'lost-1',
  '--evidence-id', 'ev-lost', '--charge', 'not-charged', '--no-ref', 'lost-1', ...extra];

test('a job with no submission ref is released only by explicit --no-ref not-charged evidence', () => {
  const db = refless();
  assert.equal(run(['list', '--db', db])[0].requestId, null);
  assert.throws(() => run(['apply', '--db', db, '--account', 'acct-1', '--job', 'lost-1', '--evidence-id', 'e',
    '--request-id', 'lost-1', '--charge', 'not-charged']), { code: 'CREDIT_EVIDENCE_MISMATCH' });
  assert.throws(() => run(noRef(db).slice(0, -1).concat('other')), /--no-ref/);
  assert.throws(() => run(noRef(db).map(v => v === 'not-charged' ? 'charged' : v)), { code: 'CREDIT_EVIDENCE_MISMATCH' });
  assert.equal(inspect(db).balance.held, 7);
  assert.equal(run(noRef(db)).settlement, 'released');
  assert.equal(inspect(db).balance.held, 0);
});

test('--no-ref is refused for jobs that still have a ref or are not unknown', () => {
  const withRef = refless({ ref: ref('fal-lost-1') });
  assert.throws(() => run(noRef(withRef)), { code: 'CREDIT_EVIDENCE_MISMATCH' });
  assert.equal(inspect(withRef).balance.held, 7);
  const live = refless({ state: 'submitting' });
  assert.throws(() => run(noRef(live)), { code: 'CREDIT_EVIDENCE_MISMATCH' });
  assert.equal(inspect(live).balance.held, 7);
});

test('list shows an accepted job once it is older than six hours, with its submit time and supplier, not a fresh one', () => {
  const db = heldDb();
  const raw = new Database(db), store = createCloudStore(raw), wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => NOW });
  wallet.reserve('acct-1', 'old-1', 7);
  store.insert('job', 'old-1', job('old-1', { state: 'accepted', lookupEnded: false, ref: { ...ref('kie-old'), statusUrl: KIE_RECORD_INFO } }));
  raw.close();
  const ids = (rows: { jobId: string }[]) => rows.map(row => row.jobId);
  assert.deepEqual(ids(run(['list', '--db', db], 1 + 6 * 3600_000)), ['held-1', 'held-2']);
  const late = run(['list', '--db', db], 2 + 6 * 3600_000);
  assert.deepEqual(ids(late), ['held-1', 'held-2', 'old-1', 'open-1']);
  const row = (id: string) => late.find((r: { jobId: string }) => r.jobId === id);
  assert.deepEqual([row('old-1').supplier, row('old-1').submittedAt, row('held-1').supplier], ['kie', 1, 'fal']);
});
