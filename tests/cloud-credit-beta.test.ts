import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { assembleCloud } from '../cloud/main.ts';
import { createCloudApp } from '../cloud/app.ts';
import { CloudMpw } from '../cloud/mpw.ts';
import { mountCloudMpw } from '../cloud/mpwRoutes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { cloudCreditPlanSource } from '../lib/cloud/creditPlan.ts';
import { CloudSession } from '../lib/cloud/session.ts';
import { PINNED_MPW } from '../lib/mpw/pinned.ts';
import { registerCreditPlanRoutes } from '../routes/creditPlan.ts';
import { creditPlanAnswerSchema } from '../shared/cloud/plans.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.ts';
import { listenCloud } from './_cloudFixtures.ts';
import { cloudInput, cloudJobsFixture } from './_cloudJobsFixture.ts';

const accountId = 'beta-account', token = 'fixture-device-token';
const cases = [
  { name: 'unset', list: undefined, access: undefined, allowed: true },
  { name: 'registered', list: ' other-account, beta-account, ,beta-account ', access: true, allowed: true },
  { name: 'unregistered', list: 'other-account', access: false, allowed: false },
  { name: 'empty', list: '', access: false, allowed: false },
] as const;

async function fixture(t: test.TestContext, list: string | undefined) {
  const f = await cloudJobsFixture(t);
  const cloud = assembleCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
    IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100',
    ...(list === undefined ? {} : { IMGGEN2_CLOUD_CREDIT_BETA_ACCOUNTS: list }),
  }, { falPort: f.port, pricing: f.pricing, now: f.now });
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId, expiresAt: 2000 });
  const server = await listenCloud(cloud.app);
  t.after(async () => { await server.close(); cloud.db.close(); });
  const call = (path: string, method = 'GET', body?: unknown) => fetch(`${server.base}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { f, cloud, server, call };
}

for (const row of cases) {
  test(`credit beta ${row.name}: session access, first grant and local credit answer agree`, async t => {
    const { cloud, server, call } = await fixture(t, row.list);
    const response = await call('/v1/session');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accountId, ...(row.access === undefined ? {} : { creditAccess: row.access }) });
    for (let i = 0; i < 2; i++) assert.equal((await call('/v1/consents', 'POST', { version: BETA_CONSENT_VERSION })).status, 200);
    assert.equal(cloud.wallet.balance(accountId).granted, row.allowed ? 100 : 0);
    const session = new CloudSession(server.base, {
      read: async () => JSON.stringify({ accountId, token, expiresAt: 2000 }), write: async () => {}, delete: async () => {},
    }, async () => {}, cloud.jobs.now);
    await session.restore();
    const localApp = express();
    registerCreditPlanRoutes(localApp, { creditPlanSource: cloudCreditPlanSource(session.client), cloudSession: session });
    const local = await listenCloud(localApp);
    t.after(() => local.close());
    const answer = creditPlanAnswerSchema.parse(await (await fetch(`${local.base}/api/credit-plan`)).json());
    assert.equal(answer.state, 'ready-beta');
    assert.ok(answer.state === 'ready-beta');
    assert.equal(answer.accountId, accountId);
    assert.equal(answer.creditAccess, row.access);
    assert.equal(answer.balance.granted, row.allowed ? 100 : 0);
  });

  test(`credit beta ${row.name}: quote and job reach fake fal only when allowed`, async t => {
    const { cloud, f, call } = await fixture(t, row.list);
    cloud.wallet.grantBeta(accountId, 100, 2000, 'existing', 'operator');
    const quoted = await call('/v1/quotes', 'POST', cloudInput);
    assert.equal(quoted.status, row.allowed ? 200 : 403);
    if (!row.allowed) {
      assert.deepEqual(await quoted.json(), { code: 'CLOUD_CREDIT_BETA_REQUIRED' });
      for (const path of ['/v1/jobs', '/V1/QUOTES/', '/V1/JOBS/']) {
        const denied = await call(path, 'POST', cloudInput);
        assert.equal(denied.status, 403);
        assert.deepEqual(await denied.json(), { code: 'CLOUD_CREDIT_BETA_REQUIRED' });
      }
      assert.equal(cloud.wallet.balance(accountId).held, 0);
      assert.equal(f.queue.posts.length, 0);
      return;
    }
    const { quote } = await quoted.json();
    const submitted = await call('/v1/jobs', 'POST', { clientAttemptId: 'beta-attempt', quoteId: quote.quoteId, input: cloudInput });
    assert.equal(submitted.status, 200);
    assert.equal((await submitted.json()).state, 'accepted');
    assert.equal(f.queue.posts.length, 1);
  });
}

async function mpwFixture(t: test.TestContext, list: string | undefined) {
  const f = await fixture(t, list), directory = await mkdtemp(join(tmpdir(), 'credit-beta-mpw-'));
  let invocations = 0;
  const mpw = new CloudMpw(f.cloud.store, f.cloud.wallet, { invoke: async () => {
    invocations++;
    return { content: JSON.stringify({ status: 'ready', finalPrompt: 'A detailed image prompt with adjusted composition.' }), inputTokens: 100, outputTokens: 50 };
  } }, { version: 'fixture-v1', modelId: 'fixture-text', inputTokenMicros: 1, outputTokenMicros: 4,
    usdMicrosPerCredit: 100, referenceMaxTokens: 2048, maxOutputTokens: 1024 }, { directory, now: f.f.now });
  const server = await listenCloud(createCloudApp(f.cloud.auth, app => mountCloudMpw(app, f.cloud.auth, mpw), { log: () => {} }));
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const client = new CloudClient(server.base, () => token);
  f.cloud.wallet.grantBeta(accountId, 10000, 2000, 'existing', 'operator');
  return { ...f, client, invocations: () => invocations };
}

for (const row of cases) {
  test(`credit beta ${row.name}: MPW mutations are guarded, reads remain available`, async t => {
    const f = await mpwFixture(t, row.list);
    const input = { input: 'A harbour', references: [], version: PINNED_MPW.version, manifestSha256: PINNED_MPW.manifestSha256 };
    if (!row.allowed) {
      for (const path of ['/v1/mpw/quotes', '/v1/mpw/jobs', '/v1/mpw/jobs/existing/reconcile', '/V1/MPW/JOBS/']) {
        await assert.rejects(f.client.request(path, 'POST', input), { code: 'CLOUD_CREDIT_BETA_REQUIRED', status: 403 });
      }
      await assert.rejects(f.client.request('/v1/mpw/jobs/existing'), error =>
        error instanceof Error && 'status' in error && error.status === 404);
      assert.equal(f.invocations(), 0);
      assert.equal(f.cloud.wallet.balance(accountId).held, 0);
      return;
    }
    const { quote } = await (await f.client.request('/v1/mpw/quotes', 'POST', input)).json();
    const job = await (await f.client.request('/v1/mpw/jobs', 'POST', { input, quoteId: quote.quoteId, clientAttemptId: 'mpw-beta' })).json();
    assert.equal(job.state, 'succeeded');
    assert.equal((await (await f.client.request(`/v1/mpw/jobs/${job.id}/reconcile`, 'POST')).json()).state, 'succeeded');
    assert.equal(f.invocations(), 1);
  });
}
