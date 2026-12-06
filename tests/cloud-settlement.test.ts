import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { cloudJobsFixture, cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { CloudQuotes } from '../cloud/quotes.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { getJob } from '../cloud/jobStore.ts';
import { readResult } from '../cloud/results.ts';

function billing(f: Awaited<ReturnType<typeof cloudJobsFixture>>, id: string, charge: 'charged' | 'not-charged' | 'refunded', credits = 7) {
  const job = getJob(f.store, 'account', id);
  assert.ok(job.ref);
  return f.worker.applyBilling('account', id, { evidenceId: `billing-${charge}`, requestId: job.ref.requestId, charge, credits });
}
test('success commits only after cloud bytes are stored; repeat GET and local failure do not charge again', async t => {
  const f = await cloudJobsFixture(t), job = await f.submit();
  assert.equal(f.wallet.balance('account').held, 7);
  await f.worker.inspect('account', job.id);
  await f.worker.inspect('account', job.id);
  assert.deepEqual(readResult(f.store, job.id)?.bytes, cloudPng);
  assert.equal(f.wallet.balance('account').spent, 7); assert.equal(f.wallet.balance('account').held, 0);
  assert.equal(f.queue.posts.length, 1);
});
for (const errorType of ['internal_error', 'startup_timeout', 'runner_crashed']) {
  test(`confirmed uncharged ${errorType} releases once`, async t => {
    const f = await cloudJobsFixture(t); f.queue.failure = { errorType, error: 'fixture' };
    const job = await f.submit(); await f.worker.inspect('account', job.id); await f.worker.inspect('account', job.id);
    assert.equal(f.wallet.balance('account').available, 100);
    assert.equal(f.jobs.status('account', job.id).settlement, 'released'); assert.equal(f.queue.posts.length, 1);
  });
}
for (const errorType of ['bad_request', 'content_policy_violation', 'client_cancelled', 'unrecognized_type']) {
  for (const charge of ['charged', 'not-charged'] as const) {
    test(`${errorType} holds until ${charge} evidence and settles once`, async t => {
      const f = await cloudJobsFixture(t); f.queue.failure = { errorType, error: 'fixture' };
      const job = await f.submit(); await f.worker.inspect('account', job.id);
      assert.equal(f.wallet.balance('account').held, 7);
      billing(f, job.id, charge); billing(f, job.id, charge);
      assert.equal(f.wallet.balance('account').held, 0);
      assert.equal(f.wallet.balance('account').spent, charge === 'charged' ? 7 : 0);
      assert.equal(f.jobs.status('account', job.id).state, 'failed'); assert.equal(f.queue.posts.length, 1);
    });
  }
}
test('delayed queue and failed download remain held; later GET succeeds with no POST', async t => {
  const f = await cloudJobsFixture(t); f.queue.hold = true;
  const job = await f.submit(); await f.worker.inspect('account', job.id);
  assert.equal(f.wallet.balance('account').held, 7);
  f.queue.release(); f.queue.fileStatus = 503; await f.worker.inspect('account', job.id);
  assert.equal(f.wallet.balance('account').held, 7);
  f.queue.fileStatus = null; await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).state, 'succeeded'); assert.equal(f.queue.posts.length, 1);
});
test('lost fal POST response survives expiry/restart and repeated desktop submit without a second POST', async t => {
  const f = await cloudJobsFixture(t); f.queue.submit = { kind: 'reset-after-accept' };
  const job = await f.submit(); f.at(40 * 86400_000); f.jobs.recover(); f.wallet.expire('account');
  const quote = await f.quotes.issue('account', cloudInput);
  await f.jobs.create('account', { clientAttemptId: job.clientAttemptId, quoteId: quote.quote.quoteId, input: cloudInput });
  await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).state, 'unknown');
  assert.equal(f.wallet.balance('account').held, 7); assert.equal(f.queue.posts.length, 1);
});
for (const mode of ['file', 'record'] as const) {
  test(`${mode} expiry holds across batch reruns until request-bound billing evidence`, async t => {
    const f = await cloudJobsFixture(t), job = await f.submit();
    if (mode === 'file') { f.queue.fileStatus = 404; await f.worker.inspect('account', job.id); }
    else f.queue.statusHttp = { status: 410, times: 2 };
    f.at(40 * 86400_000); await f.worker.inspect('account', job.id);
    f.jobs.recover(); f.wallet.expire('account'); f.wallet.expire('account');
    assert.equal(f.wallet.balance('account').held, 7); assert.equal(f.jobs.status('account', job.id).state, 'unknown');
    billing(f, job.id, 'charged');
    assert.equal(f.wallet.balance('account').spent, 7); assert.equal(f.queue.posts.length, 1);
  });
}
test('cancel acceptance is not uncharged evidence; a running request may complete', async t => {
  const f = await cloudJobsFixture(t); f.queue.hold = true;
  const job = await f.submit(); await f.worker.inspect('account', job.id); await f.worker.inspect('account', job.id);
  await f.worker.cancel('account', job.id);
  assert.equal(f.wallet.balance('account').held, 7);
  f.queue.release(); await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).state, 'succeeded'); assert.equal(f.queue.posts.length, 1);
});
test('refund after confirmed charge returns spent funds once even after original bucket expiry', async t => {
  const f = await cloudJobsFixture(t); f.queue.failure = { errorType: 'bad_request', error: 'fixture' };
  const job = await f.submit(); await f.worker.inspect('account', job.id); billing(f, job.id, 'charged', 5);
  f.at(3000); f.wallet.expire('account'); billing(f, job.id, 'refunded'); billing(f, job.id, 'refunded');
  assert.equal(f.wallet.balance('account').available, 5); assert.equal(f.wallet.balance('account').spent, 0);
  assert.equal(f.queue.posts.length, 1);
});
test('mismatched billing and cost above approved reservation cannot spend another bucket', async t => {
  const f = await cloudJobsFixture(t), job = await f.submit();
  assert.throws(() => f.worker.applyBilling('account', job.id, { evidenceId: 'x', requestId: 'other', charge: 'charged' }), /EVIDENCE_MISMATCH/);
  billing(f, job.id, 'charged', 999);
  assert.equal(f.wallet.balance('account').held, 7); assert.equal(f.wallet.balance('account').spent, 0);
  assert.equal(f.queue.posts.length, 1);
});
test('received bytes survive a settlement write failure and restart resumes from storage only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(dir, 'cloud.db'), f = await cloudJobsFixture(t, path), job = await f.submit();
  f.db.exec("CREATE TRIGGER fail_commit BEFORE INSERT ON cloud_records WHEN NEW.scope='wallet-entry' AND json_extract(NEW.value,'$.kind')='commit' BEGIN SELECT RAISE(ABORT,'disk failure'); END");
  await assert.rejects(f.worker.inspect('account', job.id), /disk failure/);
  assert.deepEqual(readResult(f.store, job.id)?.bytes, cloudPng); f.db.exec('DROP TRIGGER fail_commit'); f.db.close();
  const db = new Database(path); t.after(() => db.close());
  const store = createCloudStore(db), wallet = createWallet(store, { compensationTtlMs: 1000, now: f.now });
  const quotes = new CloudQuotes(store, wallet, f.pricing, f.now, 100);
  const jobs = new CloudJobs(store, wallet, quotes, { ...f.port,
    submit: async () => { throw Error('MUST_NOT_POST'); }, status: async () => { throw Error('MUST_NOT_LOOKUP'); } }, f.now);
  jobs.recover(); await new CloudWorker(jobs).inspect('account', job.id);
  assert.equal(jobs.status('account', job.id).state, 'succeeded'); assert.equal(f.queue.posts.length, 1);
});
for (const point of ['submitting', 'ack'] as const) {
  test(`durable ${point} crash cut never resubmits after restart`, async t => {
    const f = await cloudJobsFixture(t);
    const jobs = new CloudJobs(f.store, f.wallet, f.quotes, f.port, f.now, 86400, current => {
      if (point === current) throw Error('fixture crash');
    });
    const { quote } = await f.quotes.issue('account', cloudInput);
    const request = { clientAttemptId: 'crash', quoteId: quote.quoteId, input: cloudInput };
    await assert.rejects(jobs.create('account', request), /fixture crash/);
    f.jobs.recover(); await f.jobs.create('account', request);
    assert.equal(f.jobs.byAttempt('account', 'crash').state, 'unknown');
    assert.equal(f.wallet.balance('account').held, 7); assert.equal(f.queue.posts.length, point === 'ack' ? 1 : 0);
  });
}
