import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp } from '../cloud/app.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { CloudClient, CloudClientError } from '../lib/cloud/client.ts';
import { cloudPort } from '../lib/fal/cloudPort.ts';
import { submissionFailure } from '../lib/fal/failure.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { imageRequest } from '../cloud/quotes.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudJobsFixture, cloudInput } from './_cloudJobsFixture.ts';

const options = { startTimeoutSeconds: 300, lifecycleSeconds: 86400 };
const request = { clientAttemptId: 'attempt-x', quoteId: 'quote-x', input: cloudInput };
const submit = async (client: CloudClient) => cloudPort(client, request).submit({ ...await imageRequest(cloudInput), options, signal: AbortSignal.timeout(5000) });
/** 엔진이 하는 대로 포트의 오류를 제출 오류로 분류한 결과. */
const classify = async (client: CloudClient) => submissionFailure(await submit(client).then(() => assert.fail('submit should throw'), error => error));
const refusing = (status: number, code: string) => {
  const client = new CloudClient('http://127.0.0.1:1', () => 'session');
  client.submit = async () => { throw new CloudClientError(code, status); };
  return client;
};

test('coded 4xx refusals and the 503s that precede job creation are failed and keep the server code', async () => {
  for (const [status, code] of [[409, 'CREDIT_INSUFFICIENT_BALANCE'], [409, 'CREDIT_QUOTE_CHANGED'],
    [403, 'CLOUD_CREDIT_BETA_REQUIRED'], [401, 'CLOUD_SESSION_REQUIRED'], [503, 'CLOUD_FAL_DISABLED'], [503, 'CREDIT_POLICY_NOT_CONFIGURED']] as const) {
    const failure = await classify(refusing(status, code));
    assert.equal(failure.outcome, 'failed', `${status} ${code}`);
    assert.equal(failure.code, code);
  }
});
test('a quote refused with a coded 4xx is failed too', async () => {
  const client = new CloudClient('http://127.0.0.1:1', () => 'session');
  client.quote = async () => { throw new CloudClientError('CLOUD_CREDIT_BETA_REQUIRED', 403); };
  const failure = submissionFailure(await cloudPort(client, undefined, () => 7).submit({ ...await imageRequest(cloudInput), options, signal: AbortSignal.timeout(5000) })
    .then(() => assert.fail('submit should throw'), error => error));
  assert.deepEqual([failure.outcome, failure.code], ['failed', 'CLOUD_CREDIT_BETA_REQUIRED']);
});
test('a quote refused as CLOUD_INPUT_INVALID (an old server, ten references) is failed, not unknown', async () => {
  const client = new CloudClient('http://127.0.0.1:1', () => 'session');
  client.quote = async () => { throw new CloudClientError('CLOUD_INPUT_INVALID', 400); };
  const images = Array.from({ length: 10 }, () => ({ b64: 'A'.repeat(1_000_000) }));
  const failure = submissionFailure(await cloudPort(client, undefined, () => 99).submit({ ...await imageRequest({ ...cloudInput, images }), options, signal: AbortSignal.timeout(5000) })
    .then(() => assert.fail('submit should throw'), error => error));
  assert.deepEqual([failure.outcome, failure.code], ['failed', 'CLOUD_INPUT_INVALID']);
});
test('5xx, other 503s and an ambiguous 400 stay unknown', async () => {
  for (const [status, code] of [[500, 'CLOUD_INTERNAL_ERROR'], [502, 'CLOUD_INTERNAL_ERROR'], [503, 'CLOUD_DB_NOT_READY'], [400, 'CLOUD_INPUT_INVALID']] as const) {
    const failure = await classify(refusing(status, code));
    assert.deepEqual([failure.outcome, failure.code], ['unknown', 'FAL_SUBMISSION_UNKNOWN'], `${status} ${code}`);
  }
});
test('no answer at all (connection refused) and an unreadable error body stay unknown', async t => {
  assert.equal((await classify(new CloudClient('http://127.0.0.1:1', () => 'session'))).outcome, 'unknown');
  const server = createServer((_req, res) => { res.statusCode = 409; res.end('<html>proxy says no</html>'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const failure = await classify(new CloudClient(`http://127.0.0.1:${address.port}`, () => 'session'));
  assert.deepEqual([failure.outcome, failure.code], ['unknown', 'FAL_SUBMISSION_UNKNOWN']);
});
test('a real insufficient-balance refusal from the cloud is failed and sends nothing to fal', async t => {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudJobs(app, auth, f.jobs, f.worker)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, 10, 2000, 'grant', 'operator');
  const port = cloudPort(new CloudClient(server.base, () => session.token), undefined, () => 7);
  const send = async () => port.submit({ ...await imageRequest(cloudInput), options, signal: AbortSignal.timeout(5000) });
  await send();
  const failure = submissionFailure(await send().then(() => assert.fail('second submit should be refused'), error => error));
  assert.deepEqual([failure.outcome, failure.code], ['failed', 'CREDIT_INSUFFICIENT_BALANCE']);
  assert.equal(f.queue.posts.length, 1);
});
