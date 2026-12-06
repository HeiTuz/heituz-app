import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudJobsFixture, cloudInput } from './_cloudJobsFixture.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp, bearer } from '../cloud/app.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

test('lost desktop POST response is recovered by authenticated attempt GET without a second POST', async t => {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  let cloudPosts = 0;
  const app = createCloudApp(auth, app => {
    app.post('/v1/jobs', async (req, res) => {
      cloudPosts++;
      await f.jobs.create(auth.account(bearer(req.headers.authorization)), req.body);
      res.destroy();
    });
    mountCloudJobs(app, auth, f.jobs, f.worker);
  });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, 50, 2000, 'beta', 'operator');
  const client = new CloudClient(server.base, () => session.token), { quote } = await client.quote(cloudInput);
  await assert.rejects(client.submit({ clientAttemptId: 'lost-cloud-response', quoteId: quote.quoteId, input: cloudInput }));
  const recovered = await client.byAttempt('lost-cloud-response');
  assert.equal(recovered.state, 'accepted');
  assert.equal((await client.inspect(recovered.id)).state, 'succeeded');
  assert.equal((await client.balance()).spent, 7);
  assert.equal(cloudPosts, 1);
  assert.equal(f.queue.posts.length, 1);
});
