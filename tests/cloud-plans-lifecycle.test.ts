import assert from 'node:assert/strict';
import test from 'node:test';
import { addMonths } from '../cloud/planSchema.ts';
import { DAY, T0, grants, invariant, planFixture } from './_planFixture.ts';

/**
 * P6b 완료 조건을 한 계정이 끊김 없이 거치는 하나의 흐름으로 확인한다: 가입 → 첫 결제 → 지급 → 갱신 실패 → 재시도 성공 →
 * 상향 → webhook 중복·역순 → 하향 예약 → 갱신 → 해지 → 주기 말 만료. 매 단계 뒤에 지급 = 사용 가능 + 예약 + 사용 + 만료와
 * 원장 항목 합 대사를 하고, 지급 건수와 PG 청구 건수가 단계마다 정확히 늘어난 만큼인지 본다. 시계는 주입이다.
 */
const END0 = addMonths(T0, 1), END1 = addMonths(T0, 2), END2 = addMonths(T0, 3);
const snapshot = (f: ReturnType<typeof planFixture>) => JSON.stringify([f.plans.enrollmentOf('acct'), invariant(f.wallet), grants(f.wallet), f.billing.chargeCalls]);

test('one account lives the whole plan lifecycle and the grants and the balance identity hold after every step', async t => {
  const f = planFixture(t);
  await f.signup();
  assert.equal(grants(f.wallet), 1); assert.equal(f.billing.chargeCalls.length, 1);
  assert.equal(invariant(f.wallet).available, 100);
  f.wallet.reserve('acct', 'job-1', 30); f.wallet.settle('acct', 'job-1', 30);
  invariant(f.wallet);

  f.at(END0); f.billing.queue('decline'); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'past_due');
  assert.equal(grants(f.wallet), 1, 'no grant for an unpaid cycle'); invariant(f.wallet);
  f.at(END0 + DAY); await f.plans.tick(); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'active');
  assert.equal(grants(f.wallet), 2, 'the retried cycle is granted once'); assert.equal(f.billing.chargeCalls.length, 3);
  assert.equal(invariant(f.wallet).available, 170, '70 carried plus 100');

  f.at(END0 + 15 * DAY);
  assert.equal(await f.plans.changePlan('acct', 'plan-l', 'req-life-up-0001'), 'applied');
  assert.equal(await f.plans.changePlan('acct', 'plan-l', 'req-life-up-0001'), 'applied');
  assert.equal(grants(f.wallet), 3, 'one upgrade grant however often it is asked'); assert.equal(f.billing.chargeCalls.length, 4);
  invariant(f.wallet);

  const settled = snapshot(f);
  const inbox = [...f.billing.outbox];
  assert.ok(inbox.length >= 4, 'the PG reported every payment');
  for (const delivery of [...inbox].reverse()) await f.deliver(delivery);
  for (const delivery of inbox) await f.deliver(delivery);
  await f.plans.tick();
  assert.equal(snapshot(f), settled, 'webhooks in reverse, repeated, move nothing');

  assert.equal(await f.plans.changePlan('acct', 'plan-s', 'req-life-down-0001'), 'scheduled');
  assert.equal(f.billing.chargeCalls.length, 4, 'a downgrade charges nothing now');
  f.at(END1); await f.plans.tick(); await f.plans.tick();
  const renewed = f.plans.enrollmentOf('acct')!;
  assert.equal(renewed.planId, 'plan-s'); assert.equal(renewed.status, 'active');
  assert.equal(grants(f.wallet), 4); assert.equal(f.billing.chargeCalls.length, 5);
  assert.equal(f.plans.payment(`${renewed.enrollmentId}:2`)?.amountKrw, 10_000, 'charged the lower price');
  assert.equal(invariant(f.wallet).available, 200, 'the carry is capped at the new monthly grant of 100');

  assert.equal(await f.plans.cancel('acct'), 'canceled');
  f.at(END2 - 1); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'canceled'); assert.equal(invariant(f.wallet).available, 200);
  f.at(END2); await f.plans.tick(); await f.plans.tick();
  const ended = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: ended.status, reason: ended.endReason }, { status: 'expired', reason: 'canceled' });
  assert.equal(f.billing.chargeCalls.length, 5, 'no renewal after the cancellation');
  assert.equal(grants(f.wallet), 4);
  const last = invariant(f.wallet);
  assert.deepEqual({ available: last.available, held: last.held }, { available: 0, held: 0 }, 'the plan credits ended with the period');
  f.at(END2 + 40 * DAY); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.length, 5); invariant(f.wallet);
});
