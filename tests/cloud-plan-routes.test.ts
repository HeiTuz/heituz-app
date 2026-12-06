import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { mountCloudPlans } from '../cloud/planRoutes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { planViewSchema } from '../shared/cloud/plans.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { DAY, T0, planFixture, testPolicy } from './_planFixture.ts';

/** 크레딧 플랜 HTTP 경로: 세션으로 인증하는 API와 서명으로 인증하는 webhook, 앱이 쓰는 CloudClient 두 호출. */
async function http(t: test.TestContext) {
  const f = planFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudPlans(app, auth, f.plans)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  const call = async (path: string, body?: unknown, token = session.token) => {
    const response = await fetch(new URL(path, server.base), { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = response.headers.get('content-type')?.includes('json');
    return { status: response.status, body: (json ? await response.json() : {}) as Record<string, unknown> };
  };
  const webhook = async (delivery: { headers: Record<string, string>; body: Buffer }) => {
    const response = await fetch(new URL('/v1/billing/webhook', server.base), { method: 'POST', headers: delivery.headers, body: new Uint8Array(delivery.body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { ...f, server, session, call, webhook, client: new CloudClient(server.base, () => session.token) };
}

test('a signed-in account reads the catalog, opens the checkout page, and sees an active plan once its card is registered', async t => {
  const f = await http(t), account = f.session.accountId;
  assert.equal((await f.call('/v1/plan', undefined, 'wrong-token')).status, 401);
  const empty = planViewSchema.parse((await f.call('/v1/plan')).body);
  assert.equal(empty.enrollment, null); assert.deepEqual(empty.plans, testPolicy.plans); assert.deepEqual(empty.addons, testPolicy.addons);
  const { checkoutUrl } = await f.client.checkout('plan-s');
  assert.match(checkoutUrl, /^https:\/\/pay\.example\.test\/register\/reg-/);
  assert.equal((await f.client.plan()).enrollment?.status, 'pending');
  f.billing.completeRegistration(f.plans.enrollmentOf(account)!.registrationId!);
  const view = await f.client.plan();
  assert.equal(view.enrollment?.status, 'active'); assert.equal(view.balance.available, 100); assert.equal(view.everGranted, true);
  assert.equal(f.billing.chargeCalls.length, 1);
  assert.equal((await f.call('/v1/plan/checkout', { planId: 'plan-s' })).body.code, 'PLAN_ALREADY_ENROLLED');
});

test('change, add credits and cancel answer with the new view, and replays are idempotent', async t => {
  const f = await http(t), account = f.session.accountId;
  await f.client.checkout('plan-s');
  f.billing.completeRegistration(f.plans.enrollmentOf(account)!.registrationId!);
  await f.client.plan();
  f.at(T0 + 10 * DAY);
  const up = await f.call('/v1/plan/change', { planId: 'plan-l', requestId: 'req-up-0001' });
  assert.equal(up.status, 200); assert.equal(up.body.outcome, 'applied');
  assert.equal((await f.call('/v1/plan/change', { planId: 'plan-l', requestId: 'req-up-0001' })).body.outcome, 'applied');
  assert.equal(f.billing.chargeCalls.length, 2);
  const add = await f.call('/v1/addons/purchase', { addonId: 'pack', requestId: 'req-addon-0001' });
  assert.equal(add.body.outcome, 'granted'); assert.equal(f.billing.chargeCalls.length, 3);
  const down = await f.call('/v1/plan/change', { planId: 'plan-s', requestId: 'req-down-0001' });
  assert.equal(down.body.outcome, 'scheduled');
  assert.equal(planViewSchema.parse(down.body.view).enrollment?.pendingPlanId, 'plan-s');
  f.billing.queue('decline');
  const declined = await f.call('/v1/addons/purchase', { addonId: 'pack', requestId: 'req-addon-0002' });
  assert.deepEqual({ status: declined.status, code: declined.body.code }, { status: 402, code: 'PLAN_PAYMENT_FAILED' });
  const canceled = await f.call('/v1/plan/cancel', {});
  assert.equal(canceled.body.outcome, 'canceled'); assert.equal(planViewSchema.parse(canceled.body.view).enrollment?.status, 'canceled');
  const resumed = await f.call('/v1/plan/resume', {});
  assert.equal(resumed.body.outcome, 'resumed'); assert.equal(planViewSchema.parse(resumed.body.view).enrollment?.status, 'active');
  assert.equal((await f.call('/v1/plan/resume', {})).body.outcome, 'unchanged');
  await f.call('/v1/plan/cancel', {}); f.at(T0 + 40 * DAY);
  const late = await f.call('/v1/plan/resume', {});
  assert.deepEqual({ status: late.status, code: late.body.code }, { status: 409, code: 'PLAN_RESUME_NOT_ALLOWED' });
});

test('request bodies are strict, and there is no refund route', async t => {
  const f = await http(t);
  assert.equal((await f.call('/v1/plan/checkout', { planId: 'plan-s', extra: 1 })).body.code, 'CLOUD_INPUT_INVALID');
  assert.equal((await f.call('/v1/plan/change', { planId: 'plan-l' })).status, 400);
  assert.equal((await f.call('/v1/addons/purchase', { addonId: 'pack', requestId: 'short' })).status, 400);
  for (const path of ['/v1/plan/refund', '/v1/billing/refund', '/v1/payments/refund']) {
    assert.equal((await f.call(path, {})).status, 404, path);
  }
});

test('the webhook is authenticated by signature alone: duplicates and reversed order settle the same state, forged ones are refused', async t => {
  const f = await http(t), account = f.session.accountId;
  await f.client.checkout('plan-s');
  f.billing.completeRegistration(f.plans.enrollmentOf(account)!.registrationId!);
  await f.client.plan();
  f.at(T0 + 40 * DAY); f.billing.queue('lost-response'); await f.plans.tick();
  const deliveries = [...f.billing.outbox];
  const forged = await f.webhook(f.billing.forged(deliveries[0]!));
  assert.deepEqual({ status: forged.status, code: forged.body.code }, { status: 401, code: 'WEBHOOK_SIGNATURE_INVALID' });
  for (const delivery of [...deliveries].reverse()) assert.equal((await f.webhook(delivery)).body.duplicate, false);
  for (const delivery of deliveries) assert.equal((await f.webhook(delivery)).body.duplicate, true);
  const view = await f.client.plan();
  assert.equal(view.enrollment?.cycleIndex, 1); assert.equal(view.balance.granted, 200);
  const noBody = await fetch(new URL('/v1/billing/webhook', f.server.base), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(noBody.status, 400);
});
