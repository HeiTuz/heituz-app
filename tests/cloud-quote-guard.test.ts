import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp } from '../cloud/app.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { cloudPort } from '../lib/fal/cloudPort.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { falCloudPricing, imageRequest } from '../cloud/quotes.ts';
import { falReservationCredits } from '../lib/credits/falPriceCatalog.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudJobsFixture, cloudInput } from './_cloudJobsFixture.ts';
import type { CloudImageInput } from '../shared/cloud/jobs.ts';

const betaPolicy = buildDevelopmentPolicy({ plans: [{ id: 'beta', grossPriceKrw: 165_000, baseCredits: 10_000, bonusCredits: 0 }] });

test('reservation formula is the one the cloud prices with, under both policies', () => {
  let compared = 0;
  const sizes = ['fal:1:1:1K', 'fal:1:1:2K', 'fal:16:9:4K'];
  for (const policy of [buildDevelopmentPolicy(), betaPolicy]) {
    const pricing = falCloudPricing(policy);
    for (const modelId of ['seedream-5-5'] as const) {
      for (const size of sizes) for (const quality of ['low', 'medium', 'high'] as const) {
        const input: CloudImageInput = { ...cloudInput, modelId, size, quality };
        let expected: number;
        try { expected = pricing.price(input).chargeCredits; } catch { continue; } // 그 모델이 모르는 칸은 견적도 거절한다
        compared++;
        assert.equal(falReservationCredits(policy, { model: modelId, size, quality, inputImages: 0, promptChars: input.prompt.length }), expected);
      }
    }
  }
  assert.ok(compared >= 6);
});

async function guarded(t: test.TestContext, ceiling: ((input: CloudImageInput) => number) | undefined, price: number, balance = 50) {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  f.pricing.price = () => ({ chargeCredits: price, basis: 'exact' });
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudJobs(app, auth, f.jobs, f.worker)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, balance, 2000, 'grant', 'operator');
  const client = new CloudClient(server.base, () => session.token);
  const quote = client.quote.bind(client);
  let quotes = 0;
  client.quote = async (...args) => { quotes++; return quote(...args); };
  const submit = async () => cloudPort(client, undefined, ceiling).submit({ ...await imageRequest(cloudInput),
    options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 }, signal: AbortSignal.timeout(5000) });
  return { ...f, accountId: session.accountId, submit, quotes: () => quotes };
}

test('quote at the ceiling is submitted', async t => {
  const f = await guarded(t, () => 7, 7);
  await f.submit();
  assert.equal(f.queue.posts.length, 1);
});
test('quote above the ceiling fails before any job, reservation or fal POST', async t => {
  const f = await guarded(t, () => 7, 8);
  await assert.rejects(f.submit(), { code: 'CREDIT_QUOTE_EXCEEDS_ESTIMATE', outcome: 'failed' });
  assert.equal(f.queue.posts.length, 0);
  assert.equal(f.wallet.balance(f.accountId).held, 0);
  assert.throws(() => f.jobs.byAttempt(f.accountId, 'any'), /NOT_FOUND/);
});
test('balance below the quote fails before the job', async t => {
  const f = await guarded(t, () => 100, 7, 5);
  await assert.rejects(f.submit(), { code: 'CREDIT_INSUFFICIENT_BALANCE', outcome: 'failed' });
  assert.equal(f.queue.posts.length, 0);
});
test('a ceiling that throws or is missing fails closed without asking the cloud for a quote', async t => {
  const broken = await guarded(t, () => { throw Error('policy unreadable'); }, 7);
  await assert.rejects(broken.submit(), { code: 'CREDIT_ESTIMATE_UNAVAILABLE', outcome: 'failed' });
  assert.equal(broken.quotes(), 0);
  const missing = await guarded(t, undefined, 7);
  await assert.rejects(missing.submit(), { code: 'CREDIT_ESTIMATE_UNAVAILABLE', outcome: 'failed' });
  assert.equal(missing.quotes(), 0);
  assert.equal(missing.queue.posts.length, 0);
});
