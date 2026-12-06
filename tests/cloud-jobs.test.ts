import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp } from '../cloud/app.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { cloudPort } from '../lib/fal/cloudPort.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { bindCloudPlan, requireCloudPlan } from '../lib/cloud/plan.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudJobsFixture, cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { imageRequest } from '../cloud/quotes.ts';

test('same clientAttemptId concurrently reserves and POSTs once; changed input conflicts', async t => {
  const f = await cloudJobsFixture(t), { quote } = await f.quotes.issue('account', cloudInput);
  const request = { clientAttemptId: 'same', quoteId: quote.quoteId, input: cloudInput };
  const jobs = await Promise.all(Array.from({ length: 8 }, () => f.jobs.create('account', request)));
  assert.equal(new Set(jobs.map(j => j.id)).size, 1); assert.equal(f.queue.posts.length, 1);
  assert.equal(f.wallet.balance('account').held, 7);
  await assert.rejects(f.jobs.create('account', { ...request, input: { ...cloudInput, prompt: 'different' } }), /ATTEMPT_CONFLICT/);
  await assert.rejects(f.jobs.create('other', request), /QUOTE_INVALID/);
});
test('expired quotes refresh only at the same economic contract; drift is rejected before POST', async t => {
  const f = await cloudJobsFixture(t), { quote } = await f.quotes.issue('account', cloudInput);
  f.at(1101);
  const job = await f.jobs.create('account', { clientAttemptId: 'a', quoteId: quote.quoteId, input: cloudInput });
  assert.equal(job.state, 'accepted');
  const other = await f.quotes.issue('account', cloudInput);
  f.pricing.price = () => ({ chargeCredits: 8, basis: 'exact' });
  f.at(1202);
  await assert.rejects(f.jobs.create('account', { clientAttemptId: 'b', quoteId: other.quote.quoteId, input: cloudInput }), /QUOTE_CHANGED/);
  assert.equal(f.queue.posts.length, 1); assert.equal(f.wallet.balance('account').held, 7);
});
test('cloud plan hash excludes quote identity/time but binds price/version/input and checks balance', async t => {
  const f = await cloudJobsFixture(t), { quote } = await f.quotes.issue('account', cloudInput);
  const plan = { planHash: 'local' }, first = bindCloudPlan(plan, { step: quote }, 100);
  const refreshed = bindCloudPlan(plan, { step: { ...quote, quoteId: 'fresh', expiresAt: 99999 } }, 100);
  assert.equal(first.planHash, refreshed.planHash);
  const changed = bindCloudPlan(plan, { step: { ...quote, chargeCredits: 8 } }, 100);
  assert.throws(() => requireCloudPlan(first.planHash, changed), /PLAN_CHANGED/);
  assert.throws(() => bindCloudPlan(plan, { step: quote }, 6), /INSUFFICIENT/);
});
test('used quotes and a balance consumed by another device stop before a new POST', async t => {
  const f = await cloudJobsFixture(t), { quote } = await f.quotes.issue('account', cloudInput);
  await f.jobs.create('account', { clientAttemptId: 'first', quoteId: quote.quoteId, input: cloudInput });
  await assert.rejects(f.jobs.create('account', { clientAttemptId: 'second', quoteId: quote.quoteId, input: cloudInput }), /QUOTE_USED/);
  const other = await f.quotes.issue('account', cloudInput);
  f.wallet.reserve('account', 'another-device', 93);
  await assert.rejects(f.jobs.create('account', { clientAttemptId: 'third', quoteId: other.quote.quoteId, input: cloudInput }), /INSUFFICIENT/);
  assert.throws(() => f.jobs.byAttempt('account', 'third'), /NOT_FOUND/);
  assert.equal(f.queue.posts.length, 1);
});
test('cloudPort refuses changed execution payload before contacting cloud or fal', async t => {
  const f = await cloudJobsFixture(t), { quote } = await f.quotes.issue('account', cloudInput);
  const port = cloudPort(new CloudClient('http://127.0.0.1:1', () => 'fixture'),
    { clientAttemptId: 'changed', quoteId: quote.quoteId, input: cloudInput });
  const plan = await imageRequest({ ...cloudInput, prompt: 'not the approved prompt' });
  await assert.rejects(port.submit({ ...plan, options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 },
    signal: AbortSignal.timeout(5000) }), /differs from the approved cloud quote/);
  assert.equal(f.wallet.balance('account').held, 0);
  assert.equal(f.queue.posts.length, 0);
});
test('HTTP cloudPort roundtrip keeps provider IDs, keys and endpoint URLs on the server', async t => {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  const download = f.port.download;
  f.port.download = async (url, signal) => ({ ...await download(url, signal), contentType: 'text/html' });
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudJobs(app, auth, f.jobs, f.worker)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, 50, 2000, 'grant', 'operator');
  const client = new CloudClient(server.base, () => session.token), { quote } = await client.quote(cloudInput);
  const port = cloudPort(client, { clientAttemptId: 'http-attempt', quoteId: quote.quoteId, input: cloudInput });
  const ref = await port.submit({ ...await imageRequest(cloudInput), options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 },
    signal: AbortSignal.timeout(5000) });
  assert.equal((await port.status(ref, AbortSignal.timeout(5000))).state, 'COMPLETED');
  const result = await port.result(ref, AbortSignal.timeout(5000));
  const file = await port.download(result.images[0]!.url, AbortSignal.timeout(5000));
  assert.deepEqual(Buffer.from(file.bytes), cloudPng);
  assert.equal(file.contentType, 'image/png');
  const response = await client.request(result.images[0]!.url);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const publicJob = await client.byAttempt('http-attempt');
  assert.equal(publicJob.settlement, 'committed');
  assert.ok(!JSON.stringify({ ref, result, publicJob }).includes('server-only-fixture-key'));
  assert.ok(!JSON.stringify({ ref, result, publicJob }).includes([...f.queue.requests.keys()][0]!));
  assert.ok(!JSON.stringify({ ref, result, publicJob }).includes('fal-ai/'));
  assert.equal(f.queue.posts.length, 1);
  const foreign = await fetch(`${server.base}/v1/jobs/${ref.requestId}`);
  assert.equal(foreign.status, 401);
  await assert.rejects(client.request('https://untrusted.invalid/'), /CLOUD_ORIGIN_INVALID/);
});
