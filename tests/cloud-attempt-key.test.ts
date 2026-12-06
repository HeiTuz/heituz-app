import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp } from '../cloud/app.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { imageRequest } from '../cloud/quotes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { cloudPort } from '../lib/fal/cloudPort.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudJobsFixture, cloudInput } from './_cloudJobsFixture.ts';
import { falSetup, runFal, type FalSetup } from './_falHarness.ts';

test('the same engine attempt submitted twice is one cloud job and one hold; another attempt is another job', async t => {
  const f = await cloudJobsFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudJobs(app, auth, f.jobs, f.worker)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, 50, 2000, 'grant', 'operator');
  const port = cloudPort(new CloudClient(server.base, () => session.token), undefined, () => 7);
  const send = async (attemptId: string) => port.submit({ ...await imageRequest(cloudInput), attemptId,
    options: { startTimeoutSeconds: 300, lifecycleSeconds: 86400 }, signal: AbortSignal.timeout(5000) });
  const first = await send('att_A'), again = await send('att_A'), other = await send('att_B');
  assert.equal(again.requestId, first.requestId);
  assert.notEqual(other.requestId, first.requestId);
  assert.equal(f.jobs.byAttempt(session.accountId, 'att_A').id, first.requestId);
  assert.equal(f.jobs.byAttempt(session.accountId, 'att_B').id, other.requestId);
  assert.equal(f.queue.posts.length, 2);
  assert.equal(f.wallet.balance(session.accountId).held, 14);
});

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });

test("the engine hands each attempt's own id to the port, and a new run is a new attempt id", async () => {
  const seen: Array<string | undefined> = [];
  const s = await falSetup();
  setups.push(s);
  const memory = s.fake.port();
  const spy: FalQueuePort = { ...memory, submit: input => { seen.push(input.attemptId); return memory.submit(input); } };
  s.fx.ctx.falPort = spy;
  const sess = s.session();
  const first = await runFal(s.fx, sess, 'attempt-key-a');
  const second = await runFal(s.fx, sess, 'attempt-key-b');
  assert.deepEqual(seen, [first.attempt!.id, second.attempt!.id]);
  assert.notEqual(first.attempt!.id, second.attempt!.id);
});
