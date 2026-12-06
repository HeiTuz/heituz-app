import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { runReportsOps } from '../cloud/ops/reports.ts';
import { mountCloudReports } from '../cloud/reports.ts';
import { createCloudStore } from '../cloud/store.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

function makeTempDb(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-reports-ops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return join(dir, 'cloud.db');
}

function runCli(argv: string[], nowMs: number) {
  const lines: string[] = [];
  runReportsOps(argv, { out: line => lines.push(line), err: () => undefined }, {}, () => nowMs);
  return JSON.parse(lines.join('\n'));
}

test('abuse report intake, operator review with suspension, immediate session revocation, tombstone re-login block, and unsuspend', async (t) => {
  let nowMs = Date.parse('2026-12-03T10:00:00+09:00');
  const dbPath = makeTempDb(t);
  const idp = await fakeIdp(() => nowMs);
  t.after(async () => idp.close());

  const db = new Database(dbPath);
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const app = createCloudApp(auth, mounted => {
    mountCloudReports(mounted, auth, store, () => nowMs);
  }, { now: () => nowMs, ready: () => store.ready() });
  const server = await listenCloud(app);
  t.after(async () => {
    await server.close();
    db.close();
  });

  const login = () => loginToCloud(
    server.base,
    async url => { assert.equal((await fetch(url)).status, 200); },
    AbortSignal.timeout(5000),
  );

  // 1. User logs in and submits an abuse report
  const login1 = await login();
  const reportRes = await fetch(`${server.base}/v1/reports`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ reason: 'inappropriate-output', jobId: 'job-99', detail: 'blurry artifact' }),
  });
  assert.equal(reportRes.status, 201);
  const created = await reportRes.json() as { reportId: string; status: string };
  assert.equal(created.status, 'open');

  // 2. Operator lists open reports and resolves with suspend action
  const listed = runCli(['list', '--db', dbPath, '--status', 'open'], nowMs);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].reportId, created.reportId);

  nowMs += 1_000;
  const reviewed = runCli([
    'review', '--db', dbPath, '--report', created.reportId,
    '--status', 'resolved', '--action', 'suspend', '--resolution', 'policy-violation', '--operator', 'op-1',
  ], nowMs);
  assert.equal(reviewed.report.status, 'resolved');
  assert.equal(reviewed.report.action, 'suspend');
  assert.equal(reviewed.suspension.active, true);
  assert.equal(reviewed.suspension.accountId, login1.accountId);

  // 3. Existing session is revoked immediately (401)
  const sessionAfterSuspend = await fetch(`${server.base}/v1/session`, {
    headers: { authorization: `Bearer ${login1.token}` },
  });
  assert.equal(sessionAfterSuspend.status, 401);

  // 4. Re-login with same identity is blocked (403 CLOUD_ACCOUNT_SUSPENDED)
  await assert.rejects(
    login,
    (err: unknown) => err instanceof Error && err.message.includes('CLOUD_LOGIN_REJECTED:403'),
  );

  // 5. Operator unsuspends -> user can log in again
  nowMs += 1_000;
  const lifted = runCli(['unsuspend', '--db', dbPath, '--account', login1.accountId, '--operator', 'op-1', '--reason', 'appeal-accepted'], nowMs);
  assert.equal(lifted.active, false);

  const login2 = await login();
  assert.equal(login2.accountId, login1.accountId);

  // 6. Direct suspend + DELETE /v1/account works, and re-signup inherits tombstone suspension
  runCli(['suspend', '--db', dbPath, '--account', login2.accountId, '--reason', 'repeat-abuse', '--operator', 'op-2'], nowMs);
  const del = await auth.deleteAccount(login2.accountId);
  assert.equal(del.deleted, true);

  await assert.rejects(
    login,
    (err: unknown) => err instanceof Error && err.message.includes('CLOUD_LOGIN_REJECTED:403'),
  );
  const activeSuspensions = runCli(['suspensions', '--db', dbPath, '--active-only', '1'], nowMs);
  assert.equal(activeSuspensions.length, 0);
});
