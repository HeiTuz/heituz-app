import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../config.ts';
import { createRuntimeContext } from '../server.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { CloudSession, type CloudSessionStore } from '../lib/cloud/session.ts';
import { configureCloudRuntime } from '../lib/cloud/runtime.ts';
import { CloudClientError } from '../lib/cloud/client.ts';
import { cloudCreditPlanSource } from '../lib/cloud/creditPlan.ts';
import { resolveFalPort, falConfigured } from '../lib/fal/runtime.ts';
import { assertProductLane } from '../lib/productBoundary.ts';
import { createTestRuntimeContext } from '../lib/runtimeContext.ts';
import { registerCloudSessionRoutes } from '../routes/cloudSession.ts';
import { registerCreditPlanRoutes } from '../routes/creditPlan.ts';
import { falModelIds } from '../routes/models.ts';
import { cloudSessionAnswerSchema } from '../shared/cloud/session.ts';
import { creditPlanAnswerSchema } from '../shared/cloud/plans.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { mountCloudConsent } from '../cloud/consent.ts';
import { BETA_CONSENT_VERSION, consentRecordSchema } from '../shared/cloud/consent.ts';
import { cloudJobsFixture, cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { imageRequest } from '../cloud/quotes.ts';

interface FixtureOptions {
  readonly consentFailure?: { readonly code: string; readonly status: number };
}

async function fixture(t: test.TestContext, options: FixtureOptions = {}) {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const cloud = await listenCloud(createCloudApp(auth, app => {
    if (options.consentFailure) {
      app.post('/v1/consents', (_req, res) => {
        res.status(options.consentFailure?.status ?? 500).json({ code: options.consentFailure?.code ?? 'CLOUD_INTERNAL_ERROR' });
      });
    }
    mountCloudConsent(app, auth, f.store, Date.now, false);
    mountCloudJobs(app, auth, f.jobs, f.worker);
  }));
  t.after(async () => { await cloud.close(); await idp.close(); });
  let saved: string | null = null, writes = 0, deletes = 0, opens = 0;
  const store: CloudSessionStore = {
    read: async () => saved, write: async value => { saved = value; writes++; }, delete: async () => { saved = null; deletes++; },
  };
  const session = new CloudSession(cloud.base, store, async url => { opens++; await fetch(url); });
  const ctx = createTestRuntimeContext({ distribution: 'product', cloudSession: session });
  await configureCloudRuntime(ctx, cloud.base);
  const app = express();
  app.use(express.json());
  registerCloudSessionRoutes(app, ctx);
  registerCreditPlanRoutes(app, ctx);
  const local = await listenCloud(app);
  t.after(() => local.close());
  const post = async (path: string, body = {}) => {
    const response = await fetch(local.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const login = async () => {
    const response = await post('/api/cloud/login');
    assert.equal(response.status, 200);
    const state = cloudSessionAnswerSchema.parse(response.body);
    assert.equal(state.state, 'ready');
    if (state.state !== 'ready') throw Error('fixture login failed');
    return state.accountId;
  };
  const credit = async () => creditPlanAnswerSchema.parse(await (await fetch(local.base + '/api/credit-plan')).json());
  return { ...f, cloudStore: f.store, ctx, session, store, local, cloud, post, login, credit,
    saved: () => saved, writes: () => writes, deletes: () => deletes, opens: () => opens };
}

test('local login uses the injected browser and secure store without returning the token', async t => {
  // Given
  const f = await fixture(t);
  assert.deepEqual(await f.credit(), { state: 'signedOut' });
  // When
  const accountId = await f.login();
  // Then
  assert.equal(f.opens(), 1);
  assert.equal(f.writes(), 1);
  assert.equal(JSON.parse(f.saved() ?? '{}').accountId, accountId);
  const response = await (await fetch(f.local.base + '/api/cloud/session')).json();
  assert.equal(response.accountId, accountId);
  assert.equal('token' in response, false);
  const restored = new CloudSession(f.cloud.base, f.store, async () => { throw Error('must not open'); });
  await restored.restore();
  assert.equal(restored.loggedIn(), true);
  assert.deepEqual(restored.state(), f.session.state());
});

test('logged-in product selects cloudPort and completes only the fake cloud queue', async t => {
  // Given
  const f = await fixture(t), accountId = await f.login();
  f.wallet.grantBeta(accountId, 50, 2000, 'app-grant', 'operator');
  f.ctx.falPort = f.port;
  assertProductLane(f.ctx, 'fal', 'image');
  assert.equal(falConfigured(f.ctx), true);
  // When
  const port = resolveFalPort(f.ctx);
  const ref = await port.submit({ ...await imageRequest(cloudInput),
    options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 }, signal: AbortSignal.timeout(5000) });
  // Then
  assert.equal(port, f.ctx.cloudPort);
  assert.notEqual(port, f.ctx.falPort);
  assert.equal((await port.status(ref, AbortSignal.timeout(5000))).state, 'COMPLETED');
  const result = await port.result(ref, AbortSignal.timeout(5000));
  assert.deepEqual(Buffer.from((await port.download(result.images[0]!.url, AbortSignal.timeout(5000))).bytes), cloudPng);
  assert.equal(f.queue.posts.length, 1);
  assert.equal(f.wallet.balance(accountId).spent, 7);
});

test('beta answer keeps exhausted grant history, account ID and closed payment links', async t => {
  // Given
  const f = await fixture(t), accountId = await f.login();
  f.wallet.grantBeta(accountId, 20, 2000, 'expired-grant', 'operator');
  f.at(2001);
  // When
  const answer = await f.credit();
  // Then
  assert.equal(answer.state, 'ready-beta');
  if (answer.state !== 'ready-beta') throw Error('expected beta state');
  assert.equal(answer.accountId, accountId);
  assert.equal(answer.balance.available, 0);
  assert.equal(answer.hasGrants, true);
  assert.equal(answer.paymentsOpen, false);
  for (const intent of ['subscribe', 'change', 'addon', 'cancel', 'resume']) {
    const link = await f.post('/api/credit-plan/link', { intent, planId: 'plan-s' });
    assert.equal(link.status, 409);
    assert.equal(link.body.error.code, 'CREDIT_PAYMENTS_CLOSED');
  }
});

test('logout revokes the session, erases secure storage and immediately closes the product lane', async t => {
  // Given
  const f = await fixture(t);
  await f.login();
  const token = JSON.parse(f.saved() ?? '{}').token;
  // When
  const response = await f.post('/api/cloud/logout');
  // Then
  assert.deepEqual(response.body, { state: 'signedOut' });
  assert.equal(f.saved(), null);
  assert.equal((await fetch(f.cloud.base + '/v1/session', { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  assert.throws(() => resolveFalPort(f.ctx), { code: 'PRODUCT_CREDIT_UNAVAILABLE' });
  assert.throws(() => assertProductLane(f.ctx, 'fal', 'image'), { code: 'PRODUCT_CREDIT_UNAVAILABLE' });
});

test('unconfigured product preserves unavailable state and never selects a key or direct test port', async t => {
  // Given
  const f = await cloudJobsFixture(t);
  const ctx = createTestRuntimeContext({ distribution: 'product', falPort: f.port });
  // When
  await configureCloudRuntime(ctx, '');
  // Then
  assert.equal(ctx.cloudClient, undefined);
  assert.equal(ctx.creditPlanSource, undefined);
  assert.equal(falConfigured(ctx), false);
  assert.throws(() => resolveFalPort(ctx), { code: 'PRODUCT_CREDIT_UNAVAILABLE' });
  assert.throws(() => assertProductLane(ctx, 'fal', 'image'), { code: 'PRODUCT_CREDIT_UNAVAILABLE' });
  assert.equal(resolveFalPort({ ...ctx, distribution: 'development' }), f.port);
  assert.equal(f.queue.posts.length, 0);
  const app = express();
  registerCloudSessionRoutes(app, ctx);
  registerCreditPlanRoutes(app, ctx);
  const local = await listenCloud(app);
  t.after(() => local.close());
  for (const path of ['/api/cloud/session', '/api/credit-plan']) {
    const response = await fetch(local.base + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { state: 'unavailable' });
  }
  const login = await fetch(local.base + '/api/cloud/login', { method: 'POST' });
  assert.equal(login.status, 503);
  assert.deepEqual(await login.json(), { state: 'unavailable' });
  const logout = await fetch(local.base + '/api/cloud/logout', { method: 'POST' });
  assert.equal(logout.status, 200);
  assert.deepEqual(await logout.json(), { state: 'unavailable' });
});

test('server boot injects the configured cloud session, client, source and port but drops development credentials', async t => {
  // Given
  const f = await fixture(t);
  await f.login();
  const previous = config.cloud.url;
  config.cloud.url = f.cloud.base;
  t.after(() => { config.cloud.url = previous; });
  // When
  const ctx = await createRuntimeContext({ distribution: 'product', cloudSession: f.session, falPort: f.port });
  // Then
  assert.equal(ctx.cloudClient, f.session.client);
  assert.equal(resolveFalPort(ctx), ctx.cloudPort);
  assert.ok(ctx.creditPlanSource);
  assert.equal(ctx.falPort, undefined);
});

test('cloud plan absence alone enables beta fallback; network and authorization failures remain explicit errors', async t => {
  // Given
  const f = await fixture(t);
  await f.login();
  const source = cloudCreditPlanSource(f.session.client);
  // When
  await f.cloud.close();
  // Then
  await assert.rejects(source.read(), TypeError);
  assert.deepEqual(await f.credit(), { state: 'error', code: 'CREDIT_PLAN_READ_FAILED' });
  await assert.rejects(source.checkoutUrl('any-plan'), { code: 'CREDIT_PAYMENTS_CLOSED' });
});

test('login is not published when secure storage rejects the token', async t => {
  // Given
  const f = await fixture(t);
  f.store.write = async () => { throw new CloudClientError('CLOUD_SECURE_STORE_UNAVAILABLE', 503); };
  // When
  const response = await f.post('/api/cloud/login');
  // Then
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'CLOUD_SECURE_STORE_UNAVAILABLE');
  assert.equal(f.session.loggedIn(), false);
  assert.equal(f.saved(), null);
});

test('login consent failure clears local state before the session is published', async t => {
  // Given
  const f = await fixture(t, { consentFailure: { code: 'CLOUD_CONSENT_WRITE_FAILED', status: 503 } });
  // When
  const response = await f.post('/api/cloud/login', { consentVersion: BETA_CONSENT_VERSION });
  // Then
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'CLOUD_CONSENT_WRITE_FAILED');
  assert.equal(f.writes(), 0);
  assert.equal(f.deletes(), 1);
  assert.equal(f.saved(), null);
  assert.deepEqual(f.session.state(), { state: 'signedOut' });
});

test('logout during secure persistence waits for the write and cannot resurrect login', async t => {
  // Given
  const f = await fixture(t);
  let enter = () => {}, release = () => {};
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const write = f.store.write;
  f.store.write = async value => { enter(); await blocked; await write(value); };
  const login = f.post('/api/cloud/login');
  await entered;
  // When
  const logout = f.session.logout();
  release();
  await logout;
  // Then
  assert.equal((await login).status, 502);
  assert.equal(f.saved(), null);
  assert.equal(f.session.loggedIn(), false);
  assert.throws(() => resolveFalPort(f.ctx), { code: 'PRODUCT_CREDIT_UNAVAILABLE' });
});

test('logout reports local completion when the remote session cannot be revoked', async t => {
  // Given
  const f = await fixture(t);
  await f.login();
  await f.cloud.close();
  // When
  const response = await f.post('/api/cloud/logout');
  // Then
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { state: 'signedOut', warning: 'CLOUD_REMOTE_REVOKE_FAILED' });
  assert.equal(f.saved(), null);
  assert.deepEqual(f.session.state(), { state: 'signedOut' });
});

test('logout keeps a local storage failure as a real route failure', async t => {
  // Given
  const f = await fixture(t);
  await f.login();
  f.store.delete = async () => { throw new Error('secure store delete failed'); };
  // When
  const response = await f.post('/api/cloud/logout');
  // Then
  assert.equal(response.status, 502);
  assert.deepEqual(response.body, { state: 'error', code: 'CLOUD_LOGOUT_FAILED' });
  assert.notEqual(f.saved(), null);
});

test('a sign-in that carries the current consent leaves it on the cloud account, and one without leaves nothing', async t => {
  const f = await fixture(t);
  await f.login();
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema), []);
  await f.post('/api/cloud/logout');
  const stale = await f.post('/api/cloud/login', { consentVersion: 'old' });
  assert.equal(stale.status, 200);
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema), [], 'only the current version is passed on');
  await f.post('/api/cloud/logout');
  const accepted = cloudSessionAnswerSchema.parse((await f.post('/api/cloud/login', { consentVersion: BETA_CONSENT_VERSION })).body);
  assert.ok(accepted.state === 'ready');
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema).map(record => [record.accountId, record.version]), [[accepted.accountId, BETA_CONSENT_VERSION]]);
});

test('a product build and a development build both list the fal default only', async t => {
  const f = await fixture(t);
  assert.deepEqual([...falModelIds(f.ctx)], ['seedream-5-5']);
  assert.deepEqual([...falModelIds({ ...f.ctx, distribution: 'development' })], ['seedream-5-5']);
});

test('runtime wiring refuses a cloud quote above the default policy reservation', async t => {
  const f = await fixture(t), accountId = await f.login();
  f.wallet.grantBeta(accountId, 50, 2000, 'app-grant', 'operator');
  f.pricing.price = () => ({ chargeCredits: 21, basis: 'exact' }); // nano-banana-2 1K 기본 정책 상한은 20
  await assert.rejects(resolveFalPort(f.ctx).submit({ ...await imageRequest(cloudInput),
    options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 }, signal: AbortSignal.timeout(5000) }), { code: 'CREDIT_QUOTE_EXCEEDS_ESTIMATE' });
  assert.equal(f.queue.posts.length, 0);
});

test('a signed-in session sends the current consent with its own token, and stays signed in', async t => {
  const f = await fixture(t), accountId = await f.login();
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema), []);
  const wrong = await f.post('/api/cloud/consent', { consentVersion: 'old' });
  assert.equal(wrong.status, 400);
  const sent = await f.post('/api/cloud/consent', { consentVersion: BETA_CONSENT_VERSION });
  assert.equal(sent.status, 200);
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema).map(record => [record.accountId, record.version]), [[accountId, BETA_CONSENT_VERSION]]);
  assert.equal(f.session.loggedIn(), true);
  assert.equal(f.deletes(), 0);
  assert.equal(f.opens(), 1, 'no second browser sign-in');
});

test('sending the consent while signed out is refused and records nothing', async t => {
  const f = await fixture(t);
  const sent = await f.post('/api/cloud/consent', { consentVersion: BETA_CONSENT_VERSION });
  assert.equal(sent.status, 401);
  assert.deepEqual(sent.body, { state: 'error', code: 'CLOUD_SESSION_REQUIRED' });
  assert.deepEqual(f.cloudStore.list('consent', consentRecordSchema), []);
});
