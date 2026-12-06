import { deleteAccount } from '../cloud/accountDeletion.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { cloudJobsFixture, cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { getJob } from '../cloud/jobStore.ts';
import { readResult } from '../cloud/results.ts';

test('cancel during POST waits for the same acknowledgement and never submits again', { timeout: 5000 }, async t => {
  const f = await cloudJobsFixture(t), events = new EventEmitter();
  const jobs = new CloudJobs(f.store, f.wallet, f.quotes, { ...f.port, submit: async request => {
    const ref = await f.port.submit(request), release = once(events, 'release');
    events.emit('accepted'); await release; return ref;
  } }, f.now);
  const worker = new CloudWorker(jobs), { quote } = await f.quotes.issue('account', cloudInput);
  const request = { clientAttemptId: 'cancel-during-post', quoteId: quote.quoteId, input: cloudInput };
  const accepted = once(events, 'accepted'), running = jobs.create('account', request);
  await accepted;
  const current = jobs.byAttempt('account', request.clientAttemptId);
  await worker.cancel('account', current.id);
  await jobs.create('account', request);
  events.emit('release'); await running;
  await worker.inspect('account', current.id);
  assert.equal(f.queue.posts.length, 1);
  assert.equal(f.wallet.balance('account').held, 7);
  assert.equal([...f.queue.requests.values()][0]?.cancelCalls, 1);
});

test('billing arriving during download does not discard the paid result or charge twice', { timeout: 5000 }, async t => {
  const f = await cloudJobsFixture(t), events = new EventEmitter(), job = await f.submit();
  const jobs = new CloudJobs(f.store, f.wallet, f.quotes, { ...f.port, download: async (url, signal) => {
    const file = await f.port.download(url, signal), release = once(events, 'release');
    events.emit('downloaded'); await release; return file;
  } }, f.now);
  const worker = new CloudWorker(jobs), downloaded = once(events, 'downloaded');
  const running = worker.inspect('account', job.id);
  await downloaded;
  const ref = getJob(f.store, 'account', job.id).ref;
  assert.ok(ref);
  worker.applyBilling('account', job.id, { evidenceId: 'charged-race', requestId: ref.requestId, charge: 'charged', credits: 5 });
  events.emit('release'); await running;
  assert.equal(jobs.status('account', job.id).state, 'succeeded');
  assert.equal(jobs.status('account', job.id).chargedCredits, 5);
  assert.deepEqual(readResult(f.store, job.id)?.bytes, cloudPng);
  assert.equal(f.wallet.balance('account').spent, 5);
  assert.equal(f.queue.posts.length, 1);
});

test('billing before the first result lookup still retrieves the paid image without another POST', async t => {
  const f = await cloudJobsFixture(t);
  f.queue.hold = true;
  const job = await f.submit();
  const ref = getJob(f.store, 'account', job.id).ref;
  assert.ok(ref);
  f.worker.applyBilling('account', job.id, {
    evidenceId: 'early-charge', requestId: ref.requestId, charge: 'charged', credits: 5,
  });
  assert.equal(f.jobs.status('account', job.id).state, 'failed');
  f.queue.release();
  await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).state, 'succeeded');
  assert.deepEqual(readResult(f.store, job.id)?.bytes, cloudPng);
  assert.equal(f.wallet.balance('account').spent, 5);
  assert.equal(f.queue.posts.length, 1);
});

test('an invalid downloaded body remains preserved while a later valid GET can settle', async t => {
  const f = await cloudJobsFixture(t), job = await f.submit();
  let invalid = true;
  const jobs = new CloudJobs(f.store, f.wallet, f.quotes, { ...f.port, download: async (url, signal) =>
    invalid ? { bytes: Buffer.from('upstream returned a non-image'), contentType: 'text/plain' } : f.port.download(url, signal),
  }, f.now);
  const worker = new CloudWorker(jobs);
  await worker.inspect('account', job.id);
  assert.equal(f.wallet.balance('account').held, 7);
  invalid = false;
  await worker.inspect('account', job.id);
  assert.equal(jobs.status('account', job.id).state, 'succeeded');
  assert.deepEqual(readResult(f.store, job.id)?.bytes, cloudPng);
  assert.deepEqual(f.db.prepare("SELECT count(*) AS n FROM cloud_records WHERE scope='result-candidate'").get(), { n: 2 });
  assert.deepEqual(f.db.prepare("SELECT count(*) AS n FROM cloud_records WHERE scope='result-candidate' AND json_extract(value,'$.b64')=?")
    .get(Buffer.from('upstream returned a non-image').toString('base64')), { n: 1 });
  assert.equal(f.queue.posts.length, 1);
});

test('계정 삭제가 다운로드보다 먼저 끝나면 결과 파일과 정산 기록을 되살리지 않는다', { timeout: 5000 }, async t => {
  const f = await cloudJobsFixture(t), events = new EventEmitter();
  f.store.put('identity', JSON.stringify(['local', 'subject']), 'account');
  const job = await f.submit();
  const jobs = new CloudJobs(f.store, f.wallet, f.quotes, { ...f.port, download: async (url, signal) => {
    const bytes = await f.port.download(url, signal), resume = once(events, 'resume');
    events.emit('ready'); await resume; return bytes;
  } }, f.now);
  const ready = once(events, 'ready');
  const result = new CloudWorker(jobs).inspect('account', job.id);
  await ready;
  await deleteAccount(f.store, 'account');
  events.emit('resume');
  await assert.rejects(result, /CLOUD_JOB_NOT_FOUND/);
  for (const scope of ['result', 'result-candidate', 'fal-result-evidence', 'wallet-entry']) assert.deepEqual(f.store.listIds(scope), []);
});
