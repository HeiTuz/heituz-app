import assert from 'node:assert/strict';
import test from 'node:test';
import { addMonths } from '../cloud/planSchema.ts';
import { DAY, T0, grants, invariant, planFixture, testPolicy } from './_planFixture.ts';

/** 해지 철회(resume) 시나리오: 주기 끝 전의 해지 예약만 되돌릴 수 있고, 되돌린 뒤의 갱신·잔액 불변식을 지킨다. */
const END0 = addMonths(T0, 1);

test('resume takes back a booked cancellation: same result twice, the next cycle renews and the balance invariant holds', async t => {
  const f = planFixture(t, { ...testPolicy, addonTtlMs: 90 * DAY });
  await f.signup();
  f.wallet.reserve('acct', 'job-1', 20); f.wallet.settle('acct', 'job-1', 20);
  assert.equal(await f.plans.resume('acct'), 'unchanged', 'an active plan has nothing to take back');
  await f.plans.changePlan('acct', 'plan-s', 'req-same-0001');
  await f.plans.cancel('acct');
  await f.plans.buyAddon('acct', 'pack', 'req-addon-0003');
  f.at(END0 - DAY);
  assert.equal(await f.plans.resume('acct'), 'resumed'); assert.equal(await f.plans.resume('acct'), 'unchanged');
  const e = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: e.status, canceledAt: e.canceledAt, pending: e.pendingPlanId }, { status: 'active', canceledAt: null, pending: null });
  const view = f.plans.view('acct').enrollment;
  assert.deepEqual({ status: view?.status, next: view?.nextChargeAt, end: view?.periodEnd }, { status: 'active', next: END0, end: END0 });
  await f.plans.tick(); assert.equal(f.billing.chargeCalls.length, 2, 'nothing is charged before the period ends');
  f.at(END0); assert.equal((await f.plans.tick()).renewed, 1); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.length, 3, 'first payment, add-on, renewal'); assert.equal(grants(f.wallet), 3);
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'active'); assert.equal(f.plans.enrollmentOf('acct')?.cycleIndex, 1);
  assert.equal(f.billing.deletedKeys.length, 0);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, spent: b.spent, granted: b.granted }, { available: 220, spent: 20, granted: 240 }, '80 carried, 100 renewed, 40 add-on');
});

test('resume is refused once the period has ended, whether or not the tick has closed it yet', async t => {
  const f = planFixture(t);
  await f.signup(); await f.plans.cancel('acct');
  f.at(END0);
  await assert.rejects(() => f.plans.resume('acct'), /PLAN_RESUME_NOT_ALLOWED/, 'the period is over; the tick has not run yet');
  await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'expired');
  await assert.rejects(() => f.plans.resume('acct'), /PLAN_RESUME_NOT_ALLOWED/);
  assert.equal(f.billing.chargeCalls.length, 1, 'no renewal was charged'); assert.equal(grants(f.wallet), 1);
});
