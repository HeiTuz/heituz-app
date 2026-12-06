import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';
import { assembleCloud, startCloud } from '../cloud/main.ts';
import { jobSchema } from '../cloud/jobStore.ts';
import { cloudInput, cloudJobsFixture } from './_cloudJobsFixture.ts';
import { createCloudSweeper } from '../cloud/sweeper.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';
import { configureLogger } from '../lib/logger.ts';

const env = { IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client',
  IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: '0',
  IMGGEN2_CLOUD_AUTH_RATE_LIMIT: '2' };
const authInput = { redirectUri: 'http://127.0.0.1:4444/callback', codeChallenge: 'a'.repeat(43) };
const post = (base: string, path: string, body: string, token?: string) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body,
});
function baseOf(server: Awaited<ReturnType<typeof startCloud>>['server']) {
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing loopback');
  return `http://127.0.0.1:${address.port}`;
}
test('assembled beta boots with fake fal and exposes health, DB readiness, no payment and auth throttling', async t => {
  const f = await cloudJobsFixture(t);
  const cloud = await startCloud(env, { falPort: f.port, pricing: f.pricing });
  t.after(() => cloud.close());
  const base = baseOf(cloud.server);
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { app: 'imggen2-cloud', schema: 1 });
  assert.deepEqual(await (await fetch(`${base}/ready`)).json(), { ready: true });
  for (const path of ['/v1/plan', '/v1/plan/checkout', '/v1/addons/purchase', '/v1/billing/webhook']) {
    assert.equal((await post(base, path, '{}')).status, 404);
  }
  assert.equal((await post(base, '/v1/auth/start', JSON.stringify(authInput))).status, 200);
  assert.equal((await post(base, '/v1/auth/start', JSON.stringify(authInput))).status, 200);
  const limited = await post(base, '/v1/auth/start', JSON.stringify(authInput));
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { code: 'CLOUD_AUTH_RATE_LIMITED' });
  assert.equal(cloud.store.list('auth-flow', z.unknown()).length, 2);
  assert.equal(f.queue.posts.length, 0);
});
test('assembled job route uses fake fal and sweeper completes without submitting again', async t => {
  const f = await cloudJobsFixture(t);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const cloud = await startCloud(env, { falPort: f.port, pricing: f.pricing, now: f.now });
  t.after(() => cloud.close());
  const token = 'fixture-session';
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId: 'account', expiresAt: 2000 });
  cloud.wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  const base = baseOf(cloud.server);
  const quoted = await post(base, '/v1/quotes', JSON.stringify(cloudInput), token);
  const { quote } = await quoted.json();
  const submitted = await post(base, '/v1/jobs', JSON.stringify({ clientAttemptId: 'http', quoteId: quote.quoteId, input: cloudInput }), token);
  const job = await submitted.json();
  assert.equal(job.state, 'accepted');
  t.mock.timers.tick(cloud.config.IMGGEN2_CLOUD_SWEEP_INTERVAL_MS);
  await cloud.sweeper.drain();
  assert.equal(cloud.jobs.status('account', job.id).state, 'succeeded');
  assert.equal(cloud.wallet.balance('account').spent, 7);
  assert.equal(f.queue.posts.length, 1);
});
test('boot recovery releases unsent reservations and holds uncertain submissions without POST', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-boot-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const f = await cloudJobsFixture(t);
  const config = { ...env, IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite') };
  const before = assembleCloud(config, { falPort: f.port, pricing: f.pricing, now: f.now });
  before.wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  const accepted = await f.submit();
  const template = f.store.list('job', jobSchema).find(job => job.id === accepted.id);
  assert.ok(template);
  for (const state of ['reserved', 'submitting'] as const) {
    before.wallet.reserve('account', state, 7);
    before.store.put('job', state, { ...template, id: state, ref: null, state });
  }
  before.db.close();
  const after = assembleCloud(config, { falPort: f.port, pricing: f.pricing, now: f.now });
  t.after(() => after.db.close());
  assert.equal(after.jobs.status('account', 'reserved').settlement, 'released');
  assert.equal(after.jobs.status('account', 'submitting').state, 'unknown');
  assert.equal(after.wallet.balance('account').held, 7);
  assert.equal(f.queue.posts.length, 1);
});
test('sweeper skips closed and unsent jobs and guards overlapping inspection rounds', async t => {
  const f = await cloudJobsFixture(t), accepted = await f.submit();
  const template = f.store.list('job', jobSchema).find(job => job.id === accepted.id);
  assert.ok(template);
  for (const state of ['reserved', 'submitting', 'succeeded', 'failed'] as const) {
    f.store.put('job', state, { ...template, id: state, state });
  }
  f.store.put('job', 'ended', { ...template, id: 'ended', state: 'unknown', lookupEnded: true });
  let release: (() => void) | undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const inspected: string[] = [];
  const sweeper = createCloudSweeper(f.store, { async inspect(_account, id) {
    inspected.push(id); await held; return accepted;
  } });
  const first = sweeper.run(), overlap = sweeper.run();
  assert.equal(first, overlap);
  assert.deepEqual(inspected, [accepted.id]);
  release?.();
  await first;
  assert.equal(f.queue.posts.length, 1);
});
/** 공급처 선택: 기본값 fal은 KIE 키가 있어도 KIE로 보내지 않고, kie-first는 KIE 표에 맞는 Seedream만 KIE로 보낸다. */
for (const [supplier, expectKie] of [[undefined, 0], ['fal', 0], ['kie-first', 1]] as const) {
  test(`credit supplier ${supplier ?? 'default'} sends a table Seedream job to ${expectKie ? 'KIE' : 'fal'}`, async t => {
    const f = await cloudJobsFixture(t);
    let kieSubmits = 0;
    const kie: FalQueuePort = { ...f.port, async submit(input) { kieSubmits++; return f.port.submit(input); } };
    const cloud = assembleCloud({ ...env, IMGGEN2_CLOUD_KIE_KEY: 'kie-key', ...(supplier ? { IMGGEN2_CLOUD_CREDIT_SUPPLIER: supplier } : {}) },
      { falPort: f.port, kieImagePort: kie, pricing: f.pricing, now: f.now });
    t.after(() => cloud.db.close());
    assert.equal(cloud.config.IMGGEN2_CLOUD_CREDIT_SUPPLIER, supplier ?? 'fal');
    cloud.wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
    const input = { ...cloudInput, modelId: 'seedream-5-5' as const };
    const { quote } = await cloud.quotes.issue('account', input);
    await cloud.jobs.create('account', { clientAttemptId: 'supplier', quoteId: quote.quoteId, input });
    assert.equal(kieSubmits, expectKie);
    assert.equal(f.queue.posts.length, 1); // 가짜 KIE 포트가 fal 큐로 위임하므로 어느 쪽이든 큐에는 한 번 닿는다.
  });
}
test('supplier env rejects a value that is neither fal nor kie-first', () => {
  assert.throws(() => assembleCloud({ ...env, IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie' }));
});
test('with fal off and a KIE key, an open KIE job is inspected through KIE, a table-fit submit goes to KIE and anything else is refused and released', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-kie-off-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const f = await cloudJobsFixture(t);
  const config = { ...env, IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite') };
  const before = assembleCloud(config, { falPort: f.port, pricing: f.pricing, now: f.now });
  before.wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  const accepted = await f.submit();
  const template = f.store.list('job', jobSchema).find(job => job.id === accepted.id);
  assert.ok(template?.ref);
  before.wallet.reserve('account', 'kie-job', 7);
  before.store.put('job', 'kie-job', { ...template, id: 'kie-job', ref: { ...template.ref, statusUrl: `${KIE_RECORD_INFO}t1` } });
  before.db.close();
  let kieStatus = 0, kieSubmits = 0;
  // KIE 가 끝난 작업을 돌려주고, 결과 파일은 fal 이 닫혀 있어도 KIE 포트로 받아져야 한다.
  const kie: FalQueuePort = { ...f.port, async status() { kieStatus++; return { state: 'COMPLETED' }; },
    async result() { return { images: [{ url: 'https://tempfile.aiquickdraw.com/r/kie.png' }], billableUnits: null }; },
    async submit(input) { kieSubmits++; return f.port.submit(input); } };
  const after = assembleCloud({ ...config, IMGGEN2_CLOUD_KIE_KEY: 'kie-key', IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie-first' },
    { kieImagePort: kie, pricing: f.pricing, now: f.now });
  t.after(() => after.db.close());
  const inspected = await after.worker.inspect('account', 'kie-job');
  assert.equal(kieStatus, 1);
  assert.equal(inspected.state, 'succeeded');
  assert.equal(inspected.settlement, 'committed');
  const postsBefore = f.queue.posts.length;
  const fit = { ...cloudInput, modelId: 'seedream-5-5' as const };
  const { quote } = await after.quotes.issue('account', fit);
  const created = await after.jobs.create('account', { clientAttemptId: 'fit', quoteId: quote.quoteId, input: fit });
  assert.equal(created.state, 'accepted');
  assert.equal(kieSubmits, 1);
  const outside = { ...cloudInput, size: 'fal:5:4:1K' };
  const quoted = await after.quotes.issue('account', outside);
  const refused = await after.jobs.create('account', { clientAttemptId: 'outside', quoteId: quoted.quote.quoteId, input: outside });
  assert.equal(refused.state, 'failed');
  assert.equal(refused.settlement, 'released');
  assert.equal(kieSubmits, 1);
  assert.equal(f.queue.posts.length, postsBefore + 1, 'only the KIE stub (which forwards to the fixture queue) posted');
});
test('a stale IMGGEN2_CLOUD_FAL_ENABLED and IMGGEN2_CLOUD_FAL_KEY in the env are ignored: no fal transport is built, 503 is answered and the network is untouched', async t => {
  const prior = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; throw Error('NETWORK_FORBIDDEN'); }) as typeof fetch;
  t.after(() => { globalThis.fetch = prior; });
  const cloud = await startCloud({ ...env, IMGGEN2_CLOUD_FAL_ENABLED: '1', IMGGEN2_CLOUD_FAL_KEY: 'stale-key' });
  t.after(() => cloud.close());
  globalThis.fetch = prior;
  const response = await post(baseOf(cloud.server), '/v1/jobs', '{}');
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { code: 'CLOUD_FAL_DISABLED' });
  assert.equal(calls, 0);
});
for (const [key, expectWarn] of [[undefined, 1], ['kie-key', 0]] as const) {
  test(`kie-first ${key ? 'with' : 'without'} a KIE key ${expectWarn ? 'logs one warning' : 'logs nothing'}`, async t => {
    const f = await cloudJobsFixture(t);
    const logs: { code: string }[] = [];
    const cloud = assembleCloud({ ...env, IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie-first', ...(key ? { IMGGEN2_CLOUD_KIE_KEY: key } : {}) },
      { falPort: f.port, pricing: f.pricing, now: f.now, log: entry => logs.push(entry) });
    t.after(() => cloud.db.close());
    assert.equal(logs.length, expectWarn);
    if (expectWarn) assert.equal(logs[0]?.code, 'CLOUD_KIE_FIRST_WITHOUT_KEY');
  });
}
/** KIE 결과 파일 다운로드는 KIE 호스트를 기대 호스트로 삼아야 한다. fal 호스트 기준으로 배선되면 경고가 찍힌다. */
test('assembleCloud wires the KIE download to the KIE file host', async t => {
  const lines: string[] = [];
  const keep = (line: string) => { lines.push(line); };
  configureLogger({ level: 'debug', sink: { log: keep, debug: keep, info: keep, warn: keep, error: keep } });
  t.after(() => configureLogger({ level: 'info' }));
  const cloud = assembleCloud({ ...env, IMGGEN2_CLOUD_KIE_KEY: 'kie-key', IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie-first' });
  t.after(() => cloud.db.close());
  const canceled = new AbortController();
  canceled.abort(); // 취소된 신호라 네트워크에 닿기 전에 끝나고, 호스트 점검은 그 앞에서 이뤄진다.
  await assert.rejects(cloud.jobs.port.download('https://tempfile.aiquickdraw.com/out.png', canceled.signal));
  assert.deepEqual(lines, []);
});
