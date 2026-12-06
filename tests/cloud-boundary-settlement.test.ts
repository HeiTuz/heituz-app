import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudJobsFixture } from './_cloudJobsFixture.ts';

/**
 * P6a gate at the job level: a reservation made in one grant period and settled in the next keeps the balance identity,
 * and re-running the expiry batch or the restart pass afterwards changes nothing and never POSTs again.
 * The grant expires at t=2000; the fixture clock is injected.
 */
type Fixture = Awaited<ReturnType<typeof cloudJobsFixture>>;
function identity(f: Fixture) {
  const b = f.wallet.balance('account'), entries = f.wallet.ledger('account');
  const sum = (kind: string) => entries.filter(e => e.kind === kind).reduce((n, e) => n + e.amount, 0);
  assert.equal(b.granted, b.available + b.held + b.spent + b.expired);
  assert.equal(b.granted, sum('grant')); assert.equal(b.expired, sum('expire'));
  assert.equal(b.spent, sum('commit') - sum('refund'));
  assert.equal(b.held, sum('reserve') - sum('commit') - sum('release'));
  return b;
}
const rerun = (f: Fixture) => { f.jobs.recover(); f.wallet.expire('account'); f.wallet.expire('account'); };

test('reserved before the period ends, uncharged failure confirmed after: the share comes back once as a fresh grant', async t => {
  const f = await cloudJobsFixture(t); f.queue.failure = { errorType: 'internal_error', error: 'fixture' };
  const job = await f.submit();
  assert.equal(identity(f).held, 7);
  f.at(2500); f.wallet.expire('account');
  assert.deepEqual({ held: identity(f).held, expired: identity(f).expired }, { held: 7, expired: 93 }, 'the expiry batch leaves the held share alone');
  await f.worker.inspect('account', job.id); await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).settlement, 'released');
  const settled = identity(f);
  assert.deepEqual({ held: settled.held, available: settled.available, spent: settled.spent }, { held: 0, available: 7, spent: 0 }, 'returned, as a compensation bucket');
  rerun(f);
  assert.deepEqual(identity(f), settled, 'batch reruns and recovery change nothing');
  assert.equal(f.queue.posts.length, 1);
});

test('reserved before the period ends, result stored after: the cost is spent once from the original share', async t => {
  const f = await cloudJobsFixture(t); f.queue.hold = true;
  const job = await f.submit();
  f.at(2500); f.wallet.expire('account'); await f.worker.inspect('account', job.id);
  assert.equal(identity(f).held, 7, 'still waiting, so still held across the boundary');
  f.queue.release(); await f.worker.inspect('account', job.id); await f.worker.inspect('account', job.id);
  assert.equal(f.jobs.status('account', job.id).state, 'succeeded');
  const settled = identity(f);
  assert.deepEqual({ held: settled.held, spent: settled.spent, available: settled.available, expired: settled.expired }, { held: 0, spent: 7, available: 0, expired: 93 });
  rerun(f);
  assert.deepEqual(identity(f), settled); assert.equal(f.queue.posts.length, 1);
});
