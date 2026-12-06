import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { assembleCloud } from '../cloud/main.ts';
import { cloudCreditPlanSource } from '../lib/cloud/creditPlan.ts';
import { CloudSession } from '../lib/cloud/session.ts';
import { registerCreditPlanRoutes } from '../routes/creditPlan.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.ts';
import { creditPlanAnswerSchema } from '../shared/cloud/plans.ts';
import { creditConsentMissing } from '../ui/src/lib/creditPlanModel.ts';
import { listenCloud } from './_cloudFixtures.ts';

const accountId = 'consent-account', token = 'fixture-device-token';

async function setup(t: test.TestContext, required: boolean) {
  const cloud = assembleCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
    IMGGEN2_CLOUD_REQUIRE_CONSENT: required ? '1' : '0',
  }, { now: () => 1000 });
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId, expiresAt: 2000 });
  const server = await listenCloud(cloud.app);
  t.after(async () => { await server.close(); cloud.db.close(); });
  const session = new CloudSession(server.base, {
    read: async () => JSON.stringify({ accountId, token, expiresAt: 2000 }), write: async () => {}, delete: async () => {},
  }, async () => {}, () => 1000);
  await session.restore();
  const localApp = express();
  registerCreditPlanRoutes(localApp, { creditPlanSource: cloudCreditPlanSource(session.client), cloudSession: session });
  const local = await listenCloud(localApp);
  t.after(() => local.close());
  const answer = async () => creditPlanAnswerSchema.parse(await (await fetch(`${local.base}/api/credit-plan`)).json());
  return { cloud, server, answer };
}

test('with consent required the wallet and the local credit plan say whether the current version is accepted', async t => {
  const { server, answer } = await setup(t, true);
  const before = await answer();
  assert.ok(before.state === 'ready-beta');
  assert.equal(before.consentCurrent, false);
  assert.equal(creditConsentMissing(before), true);
  const accepted = await fetch(`${server.base}/v1/consents`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ version: BETA_CONSENT_VERSION }) });
  assert.equal(accepted.status, 200);
  const after = await answer();
  assert.ok(after.state === 'ready-beta');
  assert.equal(after.consentCurrent, true);
  assert.equal(creditConsentMissing(after), false);
});

test('a server that does not require consent says nothing, so the app never reads it as missing', async t => {
  const { answer } = await setup(t, false);
  const got = await answer();
  assert.ok(got.state === 'ready-beta');
  assert.equal('consentCurrent' in got, false);
  assert.equal(creditConsentMissing(got), false);
  assert.equal(creditConsentMissing(null), false);
});
