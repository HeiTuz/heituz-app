import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import {
  BACKUP_FILE_PATTERN,
  backupCloudDb,
  createBackupScheduler,
  listCloudBackups,
  restoreCloudDb,
} from '../cloud/backup.ts';
import { verifyCloudBackup } from '../cloud/backupVerify.ts';
import { startCloud } from '../cloud/main.ts';
import { dbPathOf, OpsUsageError } from '../cloud/ops/common.ts';
import { runBackup } from '../cloud/ops/backup.ts';
import { keepResult, readResult } from '../cloud/results.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { jobSchema } from '../cloud/jobStore.ts';
import { CloudQuotes, type CloudPricing } from '../cloud/quotes.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consent.ts';
import { cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { FakeFalQueue } from './_fakeFalQueue.ts';

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function seedComprehensiveDb(t: test.TestContext, dbPath: string) {
  let time = 10_000;
  const db = new Database(dbPath);
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => time });
  const queue = await FakeFalQueue.start(cloudPng);
  queue.completeAfter = 0;
  t.after(async () => {
    await queue.close();
    if (db.open) db.close();
  });
  const pricing: CloudPricing = { version: 'backup-v1', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const quotes = new CloudQuotes(store, wallet, pricing, () => time, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, queue.port(), () => time);
  const worker = new CloudWorker(jobs);

  store.put('identity', JSON.stringify(['https://issuer.example', 'sub-1']), 'acct-1');
  store.put('identity', JSON.stringify(['https://issuer.example', 'sub-2']), 'acct-2');
  store.put('device-session', 'sess-hash-1', { accountId: 'acct-1', expiresAt: 999_999 });
  store.put('consent', `acct-1:${BETA_CONSENT_VERSION}`, { accountId: 'acct-1', version: BETA_CONSENT_VERSION, acceptedAt: time });

  wallet.grantBeta('acct-1', 100, 90_000, 'beta-grant-1', 'op-1');
  wallet.grant({ accountId: 'acct-1', source: 'plan_cycle', reason: 'plan', operatorId: null, amount: 50, expiresAt: 80_000, idempotencyKey: 'plan-1' });
  wallet.grant({ accountId: 'acct-1', source: 'addon', reason: 'addon', operatorId: null, amount: 25, expiresAt: 95_000, idempotencyKey: 'addon-1' });
  wallet.grantBeta('acct-2', 60, 90_000, 'beta-grant-2', 'op-1');

  const q1 = await quotes.issue('acct-1', cloudInput);
  const jobSucceeded = await jobs.create('acct-1', { clientAttemptId: 'attempt-succeeded', quoteId: q1.quote.quoteId, input: cloudInput });
  await worker.inspect('acct-1', jobSucceeded.id);

  const q2 = await quotes.issue('acct-1', cloudInput);
  const jobRefunded = await jobs.create('acct-1', { clientAttemptId: 'attempt-refunded', quoteId: q2.quote.quoteId, input: cloudInput });
  const refundedRequestId = store.get('job', jobRefunded.id, jobSchema)!.ref!.requestId;
  worker.applyBilling('acct-1', jobRefunded.id, { evidenceId: 'ev-refund-1', requestId: refundedRequestId, charge: 'charged', credits: 5 });
  worker.applyBilling('acct-1', jobRefunded.id, { evidenceId: 'ev-refund-2', requestId: refundedRequestId, charge: 'refunded' });

  const q3 = await quotes.issue('acct-2', cloudInput);
  const jobHeld = await jobs.create('acct-2', { clientAttemptId: 'attempt-held', quoteId: q3.quote.quoteId, input: cloudInput });

  wallet.forfeit('acct-1', 'plan_cycle', 10, 'cap-1');
  wallet.revoke('acct-1', 'addon-1', 'rev-1');

  return {
    db,
    store,
    wallet,
    quotes,
    jobs,
    worker,
    queue,
    pricing,
    accounts: ['acct-1', 'acct-2'] as const,
    jobIds: { succeeded: jobSucceeded.id, refunded: jobRefunded.id, held: jobHeld.id },
    now: () => time,
    advance(ms: number) { time += ms; },
  };
}

function allRecords(db: Database.Database) {
  return db.prepare('SELECT scope, id, value FROM cloud_records ORDER BY scope, id').all() as Array<{ scope: string; id: string; value: string }>;
}

test('online WAL backup under active writes produces verified clean sqlite without leftovers', async t => {
  const dir = makeTempDir(t, 'cloud-backup-online-');
  const dbPath = join(dir, 'live.sqlite');
  const backupDir = join(dir, 'backups');
  const fx = await seedComprehensiveDb(t, dbPath);

  let writing = true;
  let extraGrants = 0;
  const writer = (async () => {
    while (writing && extraGrants < 25) {
      extraGrants += 1;
      fx.wallet.grantBeta('acct-2', 2, 95_000, `live-grant-${extraGrants}`, 'op-live');
      await new Promise(resolve => setImmediate(resolve));
    }
  })();

  const result = await backupCloudDb(fx.db, backupDir);
  writing = false;
  await writer;

  assert.match(basename(result.filePath), BACKUP_FILE_PATTERN);
  assert.deepEqual(result.pruned, []);
  assert.equal(result.summary.path, result.filePath);
  assert.equal(result.summary.accounts, 2);
  assert.ok(result.summary.totalRecords >= 10);
  assert.ok(result.summary.scopes.bucket! >= 4);
  assert.ok(result.summary.scopes['wallet-entry']! >= 6);
  assert.equal(result.summary.sha256, sha256Hex(readFileSync(result.filePath)));

  const files = listCloudBackups(backupDir);
  assert.equal(files.length, 1);
  assert.equal(files[0]!.filename, basename(result.filePath));
  assert.deepEqual(readdirSync(backupDir), [basename(result.filePath)]);
  assert.equal(existsSync(`${result.filePath}.tmp`), false);

  const verified = verifyCloudBackup(result.filePath);
  assert.deepEqual(verified, result.summary);
});

test('100% round-trip restore after disaster preserves records, wallet, results, and idempotency', async t => {
  const dir = makeTempDir(t, 'cloud-backup-restore-');
  const dbPath = join(dir, 'prod.sqlite');
  const backupDir = join(dir, 'backups');
  const preBackupDir = join(dir, 'pre-restore');
  const fx = await seedComprehensiveDb(t, dbPath);

  const expectedRecords = allRecords(fx.db);
  const expectedBalances = new Map(fx.accounts.map(a => [a, fx.wallet.balance(a)]));
  const expectedLedgers = new Map(fx.accounts.map(a => [a, fx.wallet.ledger(a)]));
  const expectedJobs = new Map([
    ['acct-1', [fx.jobs.status('acct-1', fx.jobIds.succeeded), fx.jobs.status('acct-1', fx.jobIds.refunded)]],
    ['acct-2', [fx.jobs.status('acct-2', fx.jobIds.held)]],
  ]);
  const expectedPng = readResult(fx.store, fx.jobIds.succeeded);
  assert.ok(expectedPng);

  const backedUp = await backupCloudDb(fx.db, backupDir);
  fx.db.close();

  // Simulate severe DB corruption plus divergent stale WAL/SHM sidecars.
  writeFileSync(dbPath, Buffer.from('NOT-A-VALID-SQLITE-DATABASE-CORRUPTED'));
  writeFileSync(`${dbPath}-wal`, Buffer.from('DIVERGENT-STALE-WAL-GARBAGE'));
  writeFileSync(`${dbPath}-shm`, Buffer.from('DIVERGENT-STALE-SHM-GARBAGE'));

  const restored = await restoreCloudDb(backedUp.filePath, dbPath, { preBackupDir });
  assert.equal(restored.restoredPath, dbPath);
  assert.equal(restored.summary.totalRecords, expectedRecords.length);
  assert.equal(existsSync(`${dbPath}-wal`), false);
  assert.equal(existsSync(`${dbPath}-shm`), false);
  assert.deepEqual(readdirSync(dir).sort(), ['backups', 'pre-restore', 'prod.sqlite']);
  assert.equal(existsSync(preBackupDir), true);

  const reopenedDb = new Database(dbPath);
  t.after(() => { if (reopenedDb.open) reopenedDb.close(); });
  const store = createCloudStore(reopenedDb);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: fx.now });
  const quotes = new CloudQuotes(store, wallet, fx.pricing, fx.now, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, fx.queue.port(), fx.now);
  const worker = new CloudWorker(jobs);

  assert.deepEqual(allRecords(reopenedDb), expectedRecords);
  for (const account of fx.accounts) {
    assert.deepEqual(wallet.balance(account), expectedBalances.get(account));
    assert.deepEqual(wallet.ledger(account), expectedLedgers.get(account));
  }
  assert.deepEqual([jobs.status('acct-1', fx.jobIds.succeeded), jobs.status('acct-1', fx.jobIds.refunded)], expectedJobs.get('acct-1'));
  assert.deepEqual([jobs.status('acct-2', fx.jobIds.held)], expectedJobs.get('acct-2'));

  const restoredPng = readResult(store, fx.jobIds.succeeded);
  assert.ok(restoredPng);
  assert.equal(restoredPng.hash, expectedPng.hash);
  assert.deepEqual(restoredPng.bytes, expectedPng.bytes);

  // Post-restore idempotency and conflict protections must hold.
  const replayedGrant = wallet.grantBeta('acct-1', 100, 90_000, 'beta-grant-1', 'op-1');
  assert.equal(replayedGrant.amount, 100);
  assert.deepEqual(wallet.balance('acct-1'), expectedBalances.get('acct-1'));
  assert.throws(() => wallet.grantBeta('acct-1', 101, 90_000, 'beta-grant-1', 'op-1'), { code: 'CREDIT_GRANT_CONFLICT' });

  const postsBefore = fx.queue.posts.length;
  const replayedJob = await jobs.create('acct-1', { clientAttemptId: 'attempt-succeeded', quoteId: 'unused', input: cloudInput });
  assert.equal(replayedJob.id, fx.jobIds.succeeded);
  assert.equal(fx.queue.posts.length, postsBefore);
  await assert.rejects(
    jobs.create('acct-1', { clientAttemptId: 'attempt-succeeded', quoteId: 'unused', input: { ...cloudInput, prompt: 'tampered' } }),
    { code: 'CLOUD_ATTEMPT_CONFLICT' },
  );

  const refundedRefId = store.get('job', fx.jobIds.refunded, jobSchema)!.ref!.requestId;
  const replayedBilling = worker.applyBilling('acct-1', fx.jobIds.refunded, {
    evidenceId: 'ev-refund-2',
    requestId: refundedRefId,
    charge: 'refunded',
  });
  assert.equal(replayedBilling.settlement, 'released');
  assert.deepEqual(wallet.balance('acct-1'), expectedBalances.get('acct-1'));
  assert.throws(() => worker.applyBilling('acct-1', fx.jobIds.refunded, {
    evidenceId: 'ev-refund-2',
    requestId: refundedRefId,
    charge: 'charged',
    credits: 5,
  }), { code: 'CREDIT_EVIDENCE_CONFLICT' });

  // Restoring over a healthy existing DB snapshots a verified pre-restore backup into preBackupDir.
  const healthyPreDir = join(dir, 'healthy-pre-restore');
  await restoreCloudDb(backedUp.filePath, dbPath, { preBackupDir: healthyPreDir });
  const preBackups = listCloudBackups(healthyPreDir);
  assert.equal(preBackups.length, 1);
  assert.equal(verifyCloudBackup(preBackups[0]!.filePath).totalRecords, expectedRecords.length);
});

test('retention keeps newest N backups, sorts newest-first, and ignores unrelated files', async t => {
  const dir = makeTempDir(t, 'cloud-backup-retain-');
  const dbPath = join(dir, 'cloud.sqlite');
  const backupDir = join(dir, 'backups');
  const fx = await seedComprehensiveDb(t, dbPath);
  mkdirSync(join(backupDir, 'nested-dir'), { recursive: true });
  writeFileSync(join(backupDir, 'notes.txt'), 'keep me');
  writeFileSync(join(backupDir, 'manual-snapshot.sqlite'), 'keep me too');

  let tick = Date.UTC(2026, 10, 1, 0, 0, 0);
  const created: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    tick += 60_000;
    const res = await backupCloudDb(fx.db, backupDir, { retainCount: 3, now: () => new Date(tick) });
    created.push(res.filePath);
    if (i < 3) assert.equal(res.pruned.length, 0);
    else assert.equal(res.pruned.length, 1);
  }

  const remaining = listCloudBackups(backupDir);
  assert.deepEqual(remaining.map(b => b.filePath), [created[4], created[3], created[2]]);
  assert.equal(existsSync(created[0]!), false);
  assert.equal(existsSync(created[1]!), false);
  assert.equal(existsSync(join(backupDir, 'notes.txt')), true);
  assert.equal(existsSync(join(backupDir, 'manual-snapshot.sqlite')), true);
  assert.equal(existsSync(join(backupDir, 'nested-dir')), true);
});

test('corrupt, missing-schema, and broken-invariant backups are refused without modifying target DB', async t => {
  const dir = makeTempDir(t, 'cloud-backup-reject-');
  const dbPath = join(dir, 'healthy.sqlite');
  const backupDir = join(dir, 'backups');
  const fx = await seedComprehensiveDb(t, dbPath);
  const goodBackup = await backupCloudDb(fx.db, backupDir);
  const targetBeforeBytes = readFileSync(dbPath);

  // 1. Missing, zero-byte, and truncated files.
  assert.throws(() => verifyCloudBackup(join(dir, 'does-not-exist.sqlite')));
  const emptyFile = join(dir, 'empty.sqlite');
  writeFileSync(emptyFile, Buffer.alloc(0));
  assert.throws(() => verifyCloudBackup(emptyFile), { code: 'CLOUD_BACKUP_SCHEMA_INVALID' });

  const truncated = join(dir, 'truncated.sqlite');
  writeFileSync(truncated, readFileSync(goodBackup.filePath).subarray(0, 512));
  assert.throws(() => verifyCloudBackup(truncated));
  await assert.rejects(restoreCloudDb(truncated, dbPath));
  assert.deepEqual(readFileSync(dbPath), targetBeforeBytes);

  // 2. Missing required index.
  const noIdx = join(dir, 'no-index.sqlite');
  writeFileSync(noIdx, readFileSync(goodBackup.filePath));
  const noIdxDb = new Database(noIdx);
  noIdxDb.exec('DROP INDEX cloud_records_state');
  noIdxDb.close();
  assert.throws(() => verifyCloudBackup(noIdx), { code: 'CLOUD_BACKUP_SCHEMA_INVALID' });

  // 3. Invalid JSON record & raw page corruption.
  const badJson = join(dir, 'bad-json.sqlite');
  const badJsonDb = new Database(badJson);
  badJsonDb.exec(`
    CREATE TABLE cloud_records (scope TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope, id));
    CREATE INDEX cloud_records_accountId ON cloud_records(scope, id);
    CREATE INDEX cloud_records_state ON cloud_records(scope, id);
  `);
  badJsonDb.prepare("INSERT INTO cloud_records VALUES ('job', 'bad', '{not-json')").run();
  badJsonDb.close();
  assert.throws(() => verifyCloudBackup(badJson), { code: 'CLOUD_BACKUP_CORRUPT_RECORD' });

  const corruptPage = join(dir, 'corrupt-page.sqlite');
  const rawBytes = Buffer.from(readFileSync(goodBackup.filePath));
  const needle = Buffer.from('attempt-held');
  const offset = rawBytes.indexOf(needle);
  assert.ok(offset > 0);
  rawBytes.fill(0xff, offset, offset + needle.length);
  writeFileSync(corruptPage, rawBytes);
  assert.throws(() => verifyCloudBackup(corruptPage));
  await assert.rejects(restoreCloudDb(corruptPage, dbPath));
  assert.deepEqual(readFileSync(dbPath), targetBeforeBytes);

  // 4. Negative remaining balance & broken wallet ledger invariant.
  const negativeBucket = join(dir, 'neg-bucket.sqlite');
  writeFileSync(negativeBucket, readFileSync(goodBackup.filePath));
  const negDb = new Database(negativeBucket);
  const row = negDb.prepare("SELECT id, value FROM cloud_records WHERE scope='bucket' LIMIT 1").get() as { id: string; value: string };
  const parsedBucket = JSON.parse(row.value) as Record<string, unknown>;
  negDb.prepare("UPDATE cloud_records SET value=? WHERE scope='bucket' AND id=?").run(JSON.stringify({ ...parsedBucket, remaining: -1 }), row.id);
  negDb.close();
  assert.throws(() => verifyCloudBackup(negativeBucket), { code: 'CLOUD_BACKUP_CORRUPT_RECORD' });

  const brokenLedger = join(dir, 'broken-ledger.sqlite');
  writeFileSync(brokenLedger, readFileSync(goodBackup.filePath));
  const ledgerDb = new Database(brokenLedger);
  ledgerDb.prepare("DELETE FROM cloud_records WHERE scope='wallet-entry' AND id IN (SELECT id FROM cloud_records WHERE scope='wallet-entry' LIMIT 1)").run();
  ledgerDb.close();
  assert.throws(() => verifyCloudBackup(brokenLedger), { code: 'CLOUD_BACKUP_WALLET_INVARIANT' });
  await assert.rejects(restoreCloudDb(brokenLedger, dbPath));
  assert.deepEqual(readFileSync(dbPath), targetBeforeBytes);

  // 5. Failed backupCloudDb on broken live DB keeps prior good backup untouched.
  fx.db.prepare("DELETE FROM cloud_records WHERE scope='wallet-entry' AND id IN (SELECT id FROM cloud_records WHERE scope='wallet-entry' LIMIT 1)").run();
  await assert.rejects(backupCloudDb(fx.db, backupDir, { retainCount: 1 }), { code: 'CLOUD_BACKUP_WALLET_INVARIANT' });
  assert.equal(listCloudBackups(backupDir).length, 1);
  assert.equal(listCloudBackups(backupDir)[0]!.filePath, goodBackup.filePath);
});

test('backup scheduler enforces single-flight, isolates errors, and startCloud drains on close', async t => {
  const dir = makeTempDir(t, 'cloud-backup-sched-');
  const dbPath = join(dir, 'cloud.sqlite');
  const backupDir = join(dir, 'backups');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const errors: unknown[] = [];
  const cloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: dbPath,
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
    IMGGEN2_CLOUD_HOST: '127.0.0.1',
    IMGGEN2_CLOUD_PORT: '0',
    IMGGEN2_CLOUD_BACKUP_DIR: backupDir,
    IMGGEN2_CLOUD_BACKUP_INTERVAL_MS: '60000',
    IMGGEN2_CLOUD_BACKUP_RETAIN: '2',
  }, { log: entry => errors.push(entry) });

  assert.ok(cloud.backup);
  cloud.wallet.grantBeta('acct-sched', 20, Date.now() + 86400_000, 'k1', 'op-1');
  keepResult(cloud.store, 'job-res', cloudPng, 'image/png', { requestId: 'req-1', billableUnits: null });

  t.mock.timers.tick(cloud.config.IMGGEN2_CLOUD_BACKUP_INTERVAL_MS);
  await cloud.backup.drain();
  assert.equal(listCloudBackups(backupDir).length, 1);

  const first = cloud.backup.run();
  const second = cloud.backup.run();
  assert.equal(first, second);
  await cloud.close();
  assert.equal(listCloudBackups(backupDir).length, 2);
  assert.deepEqual(errors, []);

  // Scheduler catches errors via onError instead of crashing with unhandled rejections.
  const capturedErrors: unknown[] = [];
  const brokenScheduler = createBackupScheduler({
    db: cloud.db, // already closed
    destDir: backupDir,
    onError: error => capturedErrors.push(error),
  });
  const res = await brokenScheduler.run();
  assert.equal(res, undefined);
  assert.equal(capturedErrors.length, 1);
});

test('cloud/ops/backup CLI supports backup, verify, list, restore, env fallback, and rejects bad usage', async t => {
  const dir = makeTempDir(t, 'cloud-backup-cli-');
  const dbPath = join(dir, 'ops.sqlite');
  const restoreTarget = join(dir, 'restored.sqlite');
  const backupDir = join(dir, 'backups');
  const preBackupDir = join(dir, 'pre-restore');
  const fx = await seedComprehensiveDb(t, dbPath);
  fx.db.close();

  const runCli = async (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    const out: string[] = [];
    await runBackup(argv, { out: line => out.push(line), err: () => undefined }, env);
    return JSON.parse(out.join('\n'));
  };

  const b1 = await runCli(['backup', '--dir', backupDir, '--retain', '2'], { IMGGEN2_CLOUD_DB_PATH: dbPath });
  assert.match(basename(b1.filePath), BACKUP_FILE_PATTERN);
  assert.equal(dbPathOf(new Map(), { IMGGEN2_CLOUD_DB: '/a.db', IMGGEN2_CLOUD_DB_PATH: '/b.db' }), '/a.db');
  assert.equal(dbPathOf(new Map(), { IMGGEN2_CLOUD_DB_PATH: '/b.db' }), '/b.db');

  const verified = await runCli(['verify', '--file', b1.filePath]);
  assert.equal(verified.sha256, b1.summary.sha256);

  const listed = await runCli(['list', '--dir', backupDir]);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].filePath, b1.filePath);

  writeFileSync(restoreTarget, 'broken-target');
  const restored = await runCli(['restore', '--file', b1.filePath, '--db', restoreTarget, '--pre-backup-dir', preBackupDir]);
  assert.equal(restored.restoredPath, restoreTarget);
  assert.equal(restored.summary.accounts, 2);
  assert.equal(existsSync(preBackupDir), true);

  await assert.rejects(runCli(['unknown']), OpsUsageError);
  await assert.rejects(runCli(['verify']), OpsUsageError);
  await assert.rejects(runCli(['list']), OpsUsageError);
  await assert.rejects(runCli(['backup', '--db', dbPath, '--dir', backupDir, '--retain', '0']), OpsUsageError);
  await assert.rejects(runCli(['backup', '--db', dbPath, '--dir', backupDir, '--retain', 'abc']), OpsUsageError);
  await assert.rejects(runCli(['verify', '--file']), OpsUsageError);
});

test('백업은 끊어진 예약·지급 참조와 손상된 결과 이미지를 거부한다', async t => {
  const dir = makeTempDir(t, 'cloud-backup-links-');
  const fx = await seedComprehensiveDb(t, join(dir, 'live.sqlite'));
  const backup = await backupCloudDb(fx.db, join(dir, 'backups'));
  for (const [kind, sql] of [
    ['hold', "DELETE FROM cloud_records WHERE scope='hold' AND json_extract(value,'$.state')='held'"],
    ['grant', "UPDATE cloud_records SET value=json_quote('missing') WHERE scope='grant-key'"],
    ['image', "UPDATE cloud_records SET value=json_set(value,'$.hash','wrong') WHERE scope='result'"],
  ]) {
    const path = join(dir, kind + '.sqlite');
    writeFileSync(path, readFileSync(backup.filePath));
    const db = new Database(path);
    db.exec(sql!);
    db.close();
    assert.throws(() => verifyCloudBackup(path), /CLOUD_BACKUP_(WALLET_INVARIANT|CORRUPT_RECORD)/);
  }
});
