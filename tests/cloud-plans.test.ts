import assert from 'node:assert/strict';
import test from 'node:test';
import { addMonths, addonPaymentId, planPolicySchema, upgradePaymentId } from '../cloud/planSchema.ts';
import { DAY, T0, grants, invariant, planFixture, testPolicy } from './_planFixture.ts';

/**
 * P6b 완료 조건의 시나리오: fake PG로 가입 → 첫 결제 → 지급 → 주기 갱신 → 실패·재시도 → 해지 → 주기 말 만료,
 * webhook 중복·역순, 상향·하향, 환불 1건에서 지급 멱등과 잔액 불변식을 지킨다. 시간은 주입 시계이고 sleep·폴링은 없다.
 */
const END0 = addMonths(T0, 1), END1 = addMonths(T0, 2), END2 = addMonths(T0, 3);

test('signup: card registration, first payment and cycle-one grant, with repeated reads changing nothing', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  assert.equal(e.status, 'active'); assert.equal(e.cycleIndex, 0); assert.equal(e.anchorAt, T0);
  assert.equal(f.billing.chargeCalls.length, 1);
  assert.deepEqual(invariant(f.wallet), { granted: 100, available: 100, held: 0, spent: 0, expired: 0, nextExpiry: END1 });
  assert.deepEqual(f.wallet.nextExpiring('acct'), { at: END1, amount: 100 });
  await f.plans.refresh('acct'); await f.plans.tick(); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.length, 1); assert.equal(grants(f.wallet), 1);
  const view = f.plans.view('acct');
  assert.equal(view.enrollment?.periodEnd, END0); assert.equal(view.enrollment?.nextChargeAt, END0);
  assert.equal(view.everGranted, true); assert.equal(view.paymentPageUrl, 'https://pay.example.test/account/plan');
  assert.equal(JSON.stringify(view).includes('bk-'), false, 'the billing key reference never reaches the app view');
});

test('renewal grants once per cycle, carries one cycle up to the monthly grant and expires the rest', async t => {
  const f = planFixture(t);
  await f.signup();
  f.wallet.reserve('acct', 'job-1', 30); f.wallet.settle('acct', 'job-1', 30);
  f.at(END0 - 1);
  assert.equal((await f.plans.tick()).renewed, 0, 'not due one millisecond early');
  f.at(END0);
  assert.equal((await f.plans.tick()).renewed, 1); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.length, 2); assert.equal(grants(f.wallet), 2);
  assert.equal(invariant(f.wallet).available, 170, '70 carried plus 100 new');
  f.at(END1);
  await f.plans.tick();
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, expired: b.expired, granted: b.granted }, { available: 200, expired: 70, granted: 300 });
  assert.equal(f.plans.enrollmentOf('acct')?.cycleIndex, 2);
  assert.equal(f.plans.view('acct').enrollment?.periodEnd, END2, 'cycle boundaries stay on the anchor');
});

test('a failed renewal goes past_due, retries on the configured schedule, and expires after the last failure without taking credits back', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('decline');
  await f.plans.tick();
  let current = f.plans.enrollmentOf('acct')!;
  assert.equal(current.status, 'past_due'); assert.equal(current.dueAt, END0); assert.equal(current.failureCode, 'CARD_DECLINED');
  assert.equal(f.plans.view('acct').enrollment?.nextChargeAt, END0 + DAY);
  assert.equal(grants(f.wallet), 1, 'no new grant while past due'); assert.equal(invariant(f.wallet).available, 100, 'received credits stay usable');
  f.at(END0 + DAY - 1); assert.equal((await f.plans.tick()).retried, 0);
  for (const [index, delay] of [[1, DAY], [2, 3 * DAY], [3, 5 * DAY]] as const) {
    f.at(END0 + delay); f.billing.queue('decline');
    assert.equal((await f.plans.tick()).retried, 1);
    current = f.plans.enrollmentOf('acct')!;
    assert.equal(current.chargeFailures, index + 1);
  }
  assert.equal(current.status, 'expired'); assert.equal(current.endReason, 'payment_failed');
  assert.deepEqual(f.billing.chargeCalls, [`${e.enrollmentId}:0`, `${e.enrollmentId}:1`, `${e.enrollmentId}:1:r1`, `${e.enrollmentId}:1:r2`, `${e.enrollmentId}:1:r3`]);
  assert.equal(f.billing.deletedKeys.length, 1); assert.equal(current.billingKeyRef, null);
  f.at(END0 + 9 * DAY); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.length, 5, 'no charge after the plan ended');
  assert.equal(invariant(f.wallet).available, 100); assert.equal(grants(f.wallet), 1);
});

test('a retry that succeeds grants the cycle once, on the original anchor, and clears the failure', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('decline'); await f.plans.tick();
  f.at(END0 + DAY); await f.plans.tick();
  const current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, cycle: current.cycleIndex, failures: current.chargeFailures, dueAt: current.dueAt, code: current.failureCode },
    { status: 'active', cycle: 1, failures: 0, dueAt: null, code: null });
  assert.equal(f.billing.chargeCalls.at(-1), `${e.enrollmentId}:1:r1`);
  assert.equal(grants(f.wallet), 2); assert.equal(invariant(f.wallet).available, 200);
  assert.equal(f.plans.view('acct').enrollment?.periodEnd, END1);
  await f.plans.tick(); assert.equal(grants(f.wallet), 2);
});

test('a past-due plan recovers when the card is replaced: the due cycle is charged once on the new card', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('decline'); await f.plans.tick();
  await assert.rejects(() => f.plans.startCheckout('acct', 'plan-l'), /PLAN_ALREADY_ENROLLED/, 'only the same plan can have its card replaced');
  await f.plans.startCheckout('acct', 'plan-s');
  const declined = f.billing.completeRegistration(f.plans.enrollmentOf('acct')!.registrationId!, 'FAKE •••• 0002', true);
  await f.plans.refresh('acct'); await f.plans.refresh('acct');
  let current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, failures: current.chargeFailures, key: current.billingKeyRef, card: current.cardLabel }, { status: 'past_due', failures: 2, key: declined, card: 'FAKE •••• 0002' });
  assert.equal(f.billing.chargeCalls.length, 3, 'reading the state does not charge a declined card again');
  await f.plans.startCheckout('acct', 'plan-s');
  f.billing.completeRegistration(f.plans.enrollmentOf('acct')!.registrationId!, 'FAKE •••• 0003');
  await f.plans.refresh('acct'); await f.plans.refresh('acct');
  current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, cycle: current.cycleIndex, failures: current.chargeFailures }, { status: 'active', cycle: 1, failures: 0 });
  assert.equal(f.billing.chargeCalls.at(-1), `${e.enrollmentId}:1:r2`); assert.equal(f.billing.chargeCalls.length, 4);
  assert.equal(grants(f.wallet), 2); assert.equal(invariant(f.wallet).available, 200);
});

test('cancel keeps the period usable, allows adding credits, then ends the plan and its credits at period end', async t => {
  const f = planFixture(t, { ...testPolicy, addonTtlMs: 90 * DAY });
  await f.signup();
  f.wallet.reserve('acct', 'job-1', 20); f.wallet.settle('acct', 'job-1', 20);
  assert.equal(await f.plans.cancel('acct'), 'canceled'); assert.equal(await f.plans.cancel('acct'), 'unchanged');
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'canceled'); assert.equal(f.plans.view('acct').enrollment?.nextChargeAt, null);
  await f.plans.buyAddon('acct', 'pack', 'req-addon-0001');
  f.at(END0 - 1); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'canceled'); assert.equal(invariant(f.wallet).available, 120);
  f.wallet.reserve('acct', 'job-2', 50); f.wallet.settle('acct', 'job-2', 50);
  f.at(END0); await f.plans.tick(); await f.plans.tick();
  const ended = f.plans.enrollmentOf('acct')!;
  assert.equal(ended.status, 'expired'); assert.equal(ended.endReason, 'canceled');
  assert.equal(f.billing.chargeCalls.length, 2, 'the first payment and the add-on only; no renewal');
  assert.equal(f.billing.deletedKeys.length, 1);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, spent: b.spent, expired: b.expired }, { available: 40, spent: 70, expired: 30 }, 'unused plan credits ended, the add-on remains');
});

test('cancel before the first payment or while past due closes the enrollment at once, and credits already granted stay', async t => {
  const f = planFixture(t);
  await f.plans.startCheckout('acct', 'plan-s');
  assert.equal(await f.plans.cancel('acct'), 'canceled');
  assert.equal(f.plans.enrollmentOf('acct')?.endReason, 'canceled_before_payment');
  await assert.rejects(() => f.plans.resume('acct'), /PLAN_RESUME_NOT_ALLOWED/, 'a closed attempt cannot be resumed');
  await assert.rejects(() => f.plans.cancel('nobody'), /PLAN_NOT_FOUND/);
  await assert.rejects(() => f.plans.resume('nobody'), /PLAN_NOT_FOUND/);
  await f.signup('late');
  f.at(END0); f.billing.queue('decline'); await f.plans.tick();
  await assert.rejects(() => f.plans.resume('late'), /PLAN_RESUME_NOT_ALLOWED/, 'past due is not a booked cancellation');
  assert.equal(await f.plans.cancel('late'), 'canceled');
  assert.equal(f.plans.enrollmentOf('late')?.endReason, 'canceled_past_due');
  assert.equal(invariant(f.wallet, 'late').available, 100);
});

test('webhook deliveries may repeat and arrive reversed: the paid cycle is granted once and state does not move', async t => {
  const f = planFixture(t);
  await f.signup();
  f.at(END0); f.billing.queue('lost-response');
  await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.cycleIndex, 0, 'the response was lost, so the payment is not applied yet');
  assert.equal(grants(f.wallet), 1);
  const inbox = [...f.billing.outbox];
  for (const delivery of [...inbox].reverse()) await f.deliver(delivery);
  assert.equal(f.plans.enrollmentOf('acct')?.cycleIndex, 1); assert.equal(grants(f.wallet), 2);
  const settled = JSON.stringify([f.plans.enrollmentOf('acct'), invariant(f.wallet)]);
  for (const delivery of inbox) assert.deepEqual(await f.deliver(delivery), { duplicate: true });
  await f.plans.tick();
  assert.equal(JSON.stringify([f.plans.enrollmentOf('acct'), invariant(f.wallet)]), settled);
  assert.equal(f.billing.chargeCalls.length, 2, 'the lost response did not cause a second charge');
});

test('a refund that reaches us before the paid event leaves no grant, whichever event comes first, and the cycle counts as unpaid', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('lost-response'); await f.plans.tick();
  const cycleOne = `${e.enrollmentId}:1`;
  await f.billing.refund({ paymentId: cycleOne, reason: 'operator' });
  const events = f.billing.outbox.filter(d => JSON.parse(d.body.toString()).paymentId === cycleOne);
  assert.equal(events.length, 2);
  await f.deliver(events[1]!); await f.deliver(events[0]!);
  assert.equal(f.plans.payment(cycleOne)?.status, 'refunded'); assert.equal(f.plans.payment(cycleOne)?.granted, false);
  assert.equal(grants(f.wallet), 1);
  const current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, failures: current.chargeFailures }, { status: 'past_due', failures: 1 }, 'the payment never held, so the renewal goes through the retry schedule');
  assert.equal(invariant(f.wallet).available, 100, 'cycle-zero credits are untouched');
});

test('webhooks with a wrong signature are rejected and change nothing', async t => {
  const f = planFixture(t);
  await f.signup();
  const before = JSON.stringify(f.plans.enrollmentOf('acct'));
  await assert.rejects(() => f.deliver(f.billing.forged(f.billing.outbox[0]!)), /WEBHOOK_SIGNATURE_INVALID/);
  await assert.rejects(() => f.plans.handleWebhook({}, Buffer.from('{}')), /WEBHOOK_SIGNATURE_INVALID/);
  assert.equal(JSON.stringify(f.plans.enrollmentOf('acct')), before);
});

test('upgrade is immediate and prorated by the remaining period; a replay is one charge and one grant', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(T0 + (END0 - T0) / 2);
  assert.equal(await f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), 'applied');
  assert.equal(await f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), 'applied');
  const payment = f.plans.payment(upgradePaymentId(e.enrollmentId, 0, 'req-up-0001'))!;
  assert.deepEqual({ amount: payment.amountKrw, credits: payment.grant?.credits, status: payment.status }, { amount: 10_000, credits: 150, status: 'paid' });
  assert.equal(f.billing.chargeCalls.length, 2);
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-l');
  assert.deepEqual(f.wallet.nextExpiring('acct'), { at: END1, amount: 250 });
  assert.equal(invariant(f.wallet).granted, 250);
  f.at(END0); await f.plans.tick();
  assert.equal(f.billing.chargeCalls.at(-1), `${e.enrollmentId}:1`);
  assert.equal(f.plans.payment(`${e.enrollmentId}:1`)?.amountKrw, 30_000);
  assert.equal(invariant(f.wallet).available, 650, '250 carried (under the new 400 cap) plus 400');
});

test('a declined or uncertain upgrade changes nothing; only an active plan with a card can change', async t => {
  const f = planFixture(t);
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), /PLAN_CHANGE_NOT_ALLOWED/);
  await f.signup();
  f.at(T0 + 10 * DAY); f.billing.queue('decline');
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), /PLAN_PAYMENT_FAILED/);
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-s'); assert.equal(invariant(f.wallet).granted, 100);
  f.billing.queue('lost-response');
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0002'), /PLAN_PAYMENT_PENDING/);
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-s', 'not applied until the payment is confirmed');
  await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-l'); assert.equal(grants(f.wallet), 2);
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-missing', 'req-up-0003'), /PLAN_UNKNOWN/);
});

test('downgrade waits for the next renewal, charges the lower price, and caps the carry at the new monthly grant', async t => {
  const f = planFixture(t);
  await f.signup('acct', 'plan-l');
  f.wallet.reserve('acct', 'job-1', 100); f.wallet.settle('acct', 'job-1', 100);
  assert.equal(await f.plans.changePlan('acct', 'plan-s', 'req-down-0001'), 'scheduled');
  assert.equal(f.plans.view('acct').enrollment?.pendingPlanId, 'plan-s'); assert.equal(f.billing.chargeCalls.length, 1);
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-l', 'still on the plan that was paid for');
  f.at(END0 - 1); await f.plans.tick(); assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-l');
  f.at(END0); await f.plans.tick();
  const current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ plan: current.planId, pending: current.pendingPlanId }, { plan: 'plan-s', pending: null });
  assert.equal(f.plans.payment(`${current.enrollmentId}:1`)?.amountKrw, 10_000);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, expired: b.expired }, { available: 200, expired: 200 }, '300 carried, 100 kept, 200 trimmed');
  assert.equal(await f.plans.changePlan('acct', 'plan-s', 'req-down-0002'), 'unchanged');
});

test('a scheduled downgrade is withdrawn by choosing the current plan again', async t => {
  const f = planFixture(t);
  await f.signup('acct', 'plan-l');
  await f.plans.changePlan('acct', 'plan-s', 'req-down-0001');
  assert.equal(await f.plans.changePlan('acct', 'plan-l', 'req-keep-0001'), 'unchanged');
  assert.equal(f.plans.view('acct').enrollment?.pendingPlanId, null);
});

test('refund: unspent credits are taken back once, spent credits stay, the plan ends, and replays change nothing', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.wallet.reserve('acct', 'job-1', 30); f.wallet.settle('acct', 'job-1', 30);
  f.wallet.reserve('acct', 'job-2', 20);
  const first = `${e.enrollmentId}:0`;
  const refunded = await f.plans.refundPayment(first, 'operator test');
  assert.equal(refunded.status, 'refunded'); assert.deepEqual(refunded.revoke, { revoked: 50, unrecovered: 50 });
  assert.equal(f.plans.enrollmentOf('acct')?.endReason, 'refunded'); assert.equal(f.billing.deletedKeys.length, 1);
  await f.plans.refundPayment(first, 'again'); for (const d of f.billing.outbox) await f.deliver(d); await f.plans.tick();
  assert.equal(f.billing.refundCalls.length, 1);
  f.wallet.settle('acct', 'job-2', 0);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, held: b.held, spent: b.spent, expired: b.expired, granted: b.granted }, { available: 0, held: 0, spent: 30, expired: 70, granted: 100 });
  assert.equal(grants(f.wallet), 1, 'the held share came back as expired, with no compensation grant');
  await assert.rejects(() => f.plans.refundPayment('missing', 'x'), /PAYMENT_NOT_FOUND/);
});

test('adding credits charges the saved card once per request, expires on its own schedule, and needs a card', async t => {
  const f = planFixture(t);
  await assert.rejects(() => f.plans.buyAddon('acct', 'pack', 'req-addon-0001'), /PLAN_PAYMENT_METHOD_REQUIRED/);
  await f.signup();
  assert.equal(await f.plans.buyAddon('acct', 'pack', 'req-addon-0001'), 'granted');
  assert.equal(await f.plans.buyAddon('acct', 'pack', 'req-addon-0001'), 'granted');
  assert.equal(f.billing.chargeCalls.length, 2); assert.equal(grants(f.wallet), 2); assert.equal(invariant(f.wallet).available, 140);
  f.billing.queue('decline');
  await assert.rejects(() => f.plans.buyAddon('acct', 'pack', 'req-addon-0002'), /PLAN_PAYMENT_FAILED/);
  assert.equal(invariant(f.wallet).available, 140);
  await assert.rejects(() => f.plans.buyAddon('acct', 'unknown', 'req-addon-0003'), /ADDON_UNKNOWN/);
  f.at(T0 + 60 * DAY);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, expired: b.expired }, { available: 100, expired: 40 }, 'the add-on ended on its own ttl, before the plan credits');
});

test('the checkout lifecycle: restarting supersedes the old registration, a declined card needs a new card, an idle attempt is closed', async t => {
  const f = planFixture(t);
  await f.plans.startCheckout('acct', 'plan-s');
  const first = f.plans.enrollmentOf('acct')!;
  await f.plans.startCheckout('acct', 'plan-l');
  const second = f.plans.enrollmentOf('acct')!;
  assert.equal(second.enrollmentId, first.enrollmentId); assert.notEqual(second.registrationId, first.registrationId); assert.equal(second.planId, 'plan-l');
  f.billing.completeRegistration(first.registrationId!);
  await f.plans.refresh('acct');
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'pending', 'the superseded registration is ignored'); assert.equal(f.billing.chargeCalls.length, 0);
  f.billing.completeRegistration(second.registrationId!, 'FAKE •••• 0001', true);
  await f.plans.refresh('acct'); await f.plans.refresh('acct');
  let current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, failures: current.chargeFailures, code: current.failureCode }, { status: 'pending', failures: 1, code: 'CARD_DECLINED' });
  assert.equal(f.billing.chargeCalls.length, 1, 'a declined card is not charged again by reading the state');
  await f.plans.startCheckout('acct', 'plan-l');
  f.billing.completeRegistration(f.plans.enrollmentOf('acct')!.registrationId!);
  await f.plans.refresh('acct');
  current = f.plans.enrollmentOf('acct')!;
  assert.equal(current.status, 'active'); assert.equal(f.billing.chargeCalls.at(-1), `${current.enrollmentId}:0:r1`);
  await assert.rejects(() => f.plans.startCheckout('acct', 'plan-s'), /PLAN_ALREADY_ENROLLED/);
  await f.plans.startCheckout('idle', 'plan-s');
  f.at(T0 + 59 * 60_000); await f.plans.tick(); assert.equal(f.plans.enrollmentOf('idle')?.status, 'pending');
  f.at(T0 + 60 * 60_000); assert.equal((await f.plans.tick()).expired, 1);
  assert.equal(f.plans.enrollmentOf('idle')?.endReason, 'checkout_abandoned');
  await f.plans.startCheckout('idle', 'plan-s');
  assert.equal(f.plans.enrollmentOf('idle')?.status, 'pending');
});

test('a payment that lands after the enrollment ended is refunded, not granted', async t => {
  const f = planFixture(t);
  await f.plans.startCheckout('acct', 'plan-s');
  const registrationId = f.plans.enrollmentOf('acct')!.registrationId!;
  f.billing.queue('lost-response'); f.billing.completeRegistration(registrationId);
  await f.plans.refresh('acct');
  const id = f.plans.enrollmentOf('acct')!.enrollmentId, paymentId = `${id}:0`;
  assert.equal(f.plans.payment(paymentId)?.status, 'unknown');
  await f.plans.cancel('acct');
  await f.plans.tick();
  const payment = f.plans.payment(paymentId)!;
  assert.deepEqual({ status: payment.status, granted: payment.granted }, { status: 'refunded', granted: false });
  assert.equal(grants(f.wallet), 0); assert.equal(f.billing.refundCalls.length, 1);
  assert.equal(invariant(f.wallet).granted, 0);
});

test('a PG outage during reconciliation is reported, leaves state alone, and heals on the next tick without a second charge', async t => {
  const f = planFixture(t);
  await f.signup();
  f.at(END0); f.billing.queue('lost-response'); await f.plans.tick();
  f.billing.failLookups = true;
  const failed = await f.plans.tick();
  assert.ok(failed.errors.length > 0); assert.equal(grants(f.wallet), 1);
  f.billing.failLookups = false;
  assert.deepEqual((await f.plans.tick()).errors, []);
  assert.equal(grants(f.wallet), 2); assert.equal(new Set(f.billing.chargeCalls).size, 2);
  const e = f.plans.enrollmentOf('acct')!;
  assert.equal(f.billing.chargeCalls.filter(id => id === `${e.enrollmentId}:1`).length, 1);
});

test('a charge the PG never saw is retried under the same payment id and paid once', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('timeout');
  await f.plans.tick();
  assert.equal(f.plans.payment(`${e.enrollmentId}:1`)?.status, 'unknown'); assert.equal(grants(f.wallet), 1);
  await f.plans.tick(); await f.plans.tick();
  assert.equal(f.plans.payment(`${e.enrollmentId}:1`)?.status, 'paid'); assert.equal(grants(f.wallet), 2);
  assert.equal(f.billing.chargeCalls.filter(id => id === `${e.enrollmentId}:1`).length, 2, 'one attempt lost, one accepted');
});

test('a billing key that cannot be deleted is recorded and removed on a later tick', async t => {
  const f = planFixture(t);
  await f.signup();
  f.billing.failKeyDeletes = true; await f.plans.cancel('acct');
  f.at(END0); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.keyPurgeError, 'FAKE_KEY_DELETE_FAILED'); assert.ok(f.plans.enrollmentOf('acct')?.billingKeyRef);
  f.billing.failKeyDeletes = false; await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.billingKeyRef, null); assert.equal(f.plans.enrollmentOf('acct')?.keyPurgeError, null);
});

test('policy values are validated and nothing is defaulted', () => {
  assert.throws(() => planPolicySchema.parse({ ...testPolicy, plans: [testPolicy.plans[0], testPolicy.plans[0]] }), /duplicate planId/);
  assert.throws(() => planPolicySchema.parse({ ...testPolicy, retryDelaysMs: [DAY, DAY] }), /retry delays must increase/);
  assert.throws(() => planPolicySchema.parse({ ...testPolicy, retryDelaysMs: undefined }));
  assert.throws(() => planPolicySchema.parse({ ...testPolicy, plans: [{ planId: 'x', priceKrw: 0, grantCredits: 1 }] }));
});

test('two accounts never share plans, cards or credits', async t => {
  const f = planFixture(t);
  await f.signup('one'); await f.signup('two', 'plan-l');
  assert.equal(invariant(f.wallet, 'one').available, 100); assert.equal(invariant(f.wallet, 'two').available, 400);
  await f.plans.cancel('one');
  assert.equal(f.plans.enrollmentOf('two')?.status, 'active'); assert.equal(f.plans.view('two').enrollment?.planId, 'plan-l');
  assert.equal(f.plans.view('nobody').enrollment, null);
});

// 보안 리뷰 회귀: PG가 알린 결제 검증, 서버가 만드는 결제 ID, 환불의 가입 영향, 확정 전 유예.
async function register(f: ReturnType<typeof planFixture>, account = 'acct', planId = 'plan-s') {
  await f.plans.startCheckout(account, planId);
  f.billing.completeRegistration(f.plans.enrollmentOf(account)!.registrationId!);
}
/** 10일째의 상향: 남은 비율로 일할한 차액 크레딧. */
const UPGRADE_DAY10 = Math.floor(300 * (END0 - (T0 + 10 * DAY)) / (END0 - T0));
const eventsFor = (f: ReturnType<typeof planFixture>, paymentId: string) =>
  f.billing.outbox.filter(d => JSON.parse(d.body.toString()).paymentId === paymentId);

test('a paid report that differs from what was charged grants nothing, is refunded, and sends the cycle to the retry path', async t => {
  for (const [label, tamper, code] of [
    ['amount', { amountKrw: 1 }, 'amount-mismatch'],
    ['billing key', { billingKeyRef: 'bk-someone-else' }, 'billing-key-mismatch'],
    ['currency', { currency: 'USD' }, 'currency-mismatch'],
  ] as const) {
    const f = planFixture(t);
    await register(f);
    f.billing.tamper = tamper;
    await f.plans.refresh('acct');
    const e = f.plans.enrollmentOf('acct')!, payment = f.plans.payment(`${e.enrollmentId}:0`)!;
    assert.deepEqual({ status: payment.status, granted: payment.granted, code: payment.failureCode }, { status: 'refunded', granted: false, code }, label);
    assert.deepEqual({ status: e.status, failures: e.chargeFailures, failure: e.failureCode }, { status: 'pending', failures: 1, failure: code }, label);
    assert.equal(f.billing.refundCalls.length, 1, label); assert.equal(grants(f.wallet), 0, label); assert.equal(invariant(f.wallet).granted, 0, label);
  }
});

test('a mismatched renewal report leaves the paid plan alone, refunds, and moves the plan to past_due', async t => {
  const f = planFixture(t);
  await f.signup();
  f.at(END0); f.billing.tamper = { amountKrw: 9_999 };
  await f.plans.tick();
  const e = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: e.status, cycle: e.cycleIndex, failures: e.chargeFailures }, { status: 'past_due', cycle: 0, failures: 1 });
  assert.equal(f.plans.payment(`${e.enrollmentId}:1`)?.status, 'refunded'); assert.equal(grants(f.wallet), 1);
  f.at(END0 + DAY); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.status, 'active', 'the retry on the same card is charged correctly');
  assert.equal(grants(f.wallet), 2);
});

test('upgrade and add-on payment ids are made by the server from a hash of the account and the request, never from the raw request id', async t => {
  const f = planFixture(t);
  const e = await f.signup('one'); await f.signup('two');
  await f.plans.buyAddon('one', 'pack', 'req-same-0001'); await f.plans.buyAddon('two', 'pack', 'req-same-0001');
  f.at(T0 + 10 * DAY);
  await f.plans.changePlan('one', 'plan-l', 'req-up-0001');
  const ids = f.billing.chargeCalls.filter(id => !id.endsWith(':0'));
  assert.equal(ids.length, 3);
  assert.ok(ids.every(id => !id.includes('req-')), 'the request id is only an idempotency key');
  assert.match(addonPaymentId('one', 'req-same-0001'), /^addon-[0-9a-f]{32}$/);
  assert.notEqual(addonPaymentId('one', 'req-same-0001'), addonPaymentId('two', 'req-same-0001'));
  assert.ok(ids.includes(addonPaymentId('one', 'req-same-0001')) && ids.includes(upgradePaymentId(e.enrollmentId, 0, 'req-up-0001')));
  assert.equal(invariant(f.wallet, 'one').granted, 100 + 40 + UPGRADE_DAY10); assert.equal(invariant(f.wallet, 'two').granted, 140);
});

test('refunding a payment that was never applied does not end or change the enrollment', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(END0); f.billing.queue('lost-response'); await f.plans.tick();
  await f.plans.cancel('acct');
  const paid = eventsFor(f, `${e.enrollmentId}:1`)[0]!;
  await f.deliver(paid);
  const payment = f.plans.payment(`${e.enrollmentId}:1`)!;
  assert.deepEqual({ status: payment.status, granted: payment.granted }, { status: 'refunded', granted: false });
  const current = f.plans.enrollmentOf('acct')!;
  assert.deepEqual({ status: current.status, reason: current.endReason }, { status: 'canceled', reason: null }, 'a refund of a payment that was not applied leaves the cancel as it was');
  await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.endReason, 'canceled'); assert.equal(grants(f.wallet), 1);
});

test('a payment the PG has not seen yet is not closed as failed before the grace time, and a late success is then applied', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(T0 + 10 * DAY); f.billing.queue('delayed');
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), /PLAN_PAYMENT_PENDING/);
  const id = upgradePaymentId(e.enrollmentId, 0, 'req-up-0001');
  f.at(T0 + 10 * DAY + 9 * 60_000); await f.plans.tick();
  assert.equal(f.plans.payment(id)?.status, 'unknown', 'still inside the grace time');
  f.billing.settleDelayed(); await f.plans.tick();
  assert.equal(f.plans.payment(id)?.status, 'paid'); assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-l');
  assert.equal(grants(f.wallet), 2);
});

test('after the grace time an unseen upgrade is closed, and a success that arrives later is applied, never left charged', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(T0 + 10 * DAY); f.billing.queue('delayed');
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), /PLAN_PAYMENT_PENDING/);
  const first = upgradePaymentId(e.enrollmentId, 0, 'req-up-0001');
  f.at(T0 + 10 * DAY + 10 * 60_000); await f.plans.tick();
  assert.deepEqual({ status: f.plans.payment(first)?.status, code: f.plans.payment(first)?.failureCode }, { status: 'failed', code: 'NOT_CHARGED' });
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-s');
  f.billing.settleDelayed();
  await f.deliver(eventsFor(f, first).at(-1)!);
  assert.deepEqual({ status: f.plans.payment(first)?.status, plan: f.plans.enrollmentOf('acct')?.planId, grants: grants(f.wallet) }, { status: 'paid', plan: 'plan-l', grants: 2 });
  assert.equal(f.billing.refundCalls.length, 0);
  assert.equal(invariant(f.wallet).granted, 100 + UPGRADE_DAY10);
});

test('a late success after the cycle moved on is refunded, and a late add-on success is granted', async t => {
  const f = planFixture(t);
  const e = await f.signup();
  f.at(T0 + 10 * DAY); f.billing.queue('delayed', 'delayed');
  await assert.rejects(() => f.plans.changePlan('acct', 'plan-l', 'req-up-0001'), /PLAN_PAYMENT_PENDING/);
  await assert.rejects(() => f.plans.buyAddon('acct', 'pack', 'req-addon-0001'), /PLAN_PAYMENT_PENDING/);
  const upgrade = upgradePaymentId(e.enrollmentId, 0, 'req-up-0001'), addon = addonPaymentId('acct', 'req-addon-0001');
  f.at(T0 + 10 * DAY + 10 * 60_000); await f.plans.tick();
  assert.equal(f.plans.payment(upgrade)?.failureCode, 'NOT_CHARGED'); assert.equal(f.plans.payment(addon)?.failureCode, 'NOT_CHARGED');
  f.at(END0); await f.plans.tick();
  assert.equal(f.plans.enrollmentOf('acct')?.cycleIndex, 1);
  f.billing.settleDelayed();
  await f.deliver(eventsFor(f, upgrade).at(-1)!); await f.deliver(eventsFor(f, addon).at(-1)!);
  assert.equal(f.plans.payment(upgrade)?.status, 'refunded', 'the upgrade no longer fits the cycle, so the charge is returned');
  assert.equal(f.plans.enrollmentOf('acct')?.planId, 'plan-s');
  assert.equal(f.plans.payment(addon)?.status, 'paid'); assert.equal(f.plans.payment(addon)?.granted, true);
  assert.equal(f.billing.refundCalls.length, 1);
  assert.equal(invariant(f.wallet).granted, 100 + 100 + 40);
});
