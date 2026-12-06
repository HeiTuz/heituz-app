import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCloud } from '../cloud/main.ts';
import { getJob } from '../cloud/jobStore.ts';
import { runGrantBeta } from '../cloud/ops/grant-beta.ts';
import { cloudInput, cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';

/**
 * 베타 돈 경로 end-to-end: 기기 세션 -> 운영자 CLI 지급 -> 견적 -> 예약(job submit) -> 가짜 fal 큐 왕복
 * -> reconcile -> 확정. 모든 호출은 loopback 가짜 포트만 쓰고 고정 sleep이 없다.
 */
const GRANT = 100, PRICE = 7, ACCOUNT = 'beta-account', TOKEN = 'beta-device-session';
const env = { IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture-client', IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: '0' };
type Cloud = Awaited<ReturnType<typeof startCloud>>;

function baseOf(cloud: Cloud) {
  const address = cloud.server.address();
  if (!address || typeof address === 'string') throw Error('missing loopback');
  return `http://127.0.0.1:${address.port}`;
}
function client(cloud: Cloud) {
  const base = baseOf(cloud);
  return async (path: string, method = 'GET', body?: unknown) => fetch(`${base}${path}`, { method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function runCli(argv: string[]) {
  const lines: string[] = [];
  runGrantBeta(argv, { out: line => lines.push(line), err: () => undefined }, {});
  return JSON.parse(lines.join('\n'));
}
/** 어느 단계에서든 available + reserved + spent == granted 이고 만료분은 0이어야 한다. */
async function balance(call: ReturnType<typeof client>, expected: { available: number; held: number; spent: number }) {
  const b = await (await call('/v1/wallet')).json();
  assert.equal(b.available + b.held + b.spent, b.granted, `ledger invariant ${JSON.stringify(b)}`);
  assert.equal(b.granted, GRANT);
  assert.equal(b.expired, 0);
  assert.deepEqual({ available: b.available, held: b.held, spent: b.spent }, expected);
}
async function submit(call: ReturnType<typeof client>, attempt: string) {
  const { quote } = await (await call('/v1/quotes', 'POST', cloudInput)).json();
  assert.equal(quote.chargeCredits, PRICE);
  const request = { clientAttemptId: attempt, quoteId: quote.quoteId, input: cloudInput };
  const response = await call('/v1/jobs', 'POST', request);
  assert.equal(response.status, 200);
  return { job: await response.json(), request };
}
const reconcile = async (call: ReturnType<typeof client>, id: string) =>
  (await call(`/v1/jobs/${id}/reconcile`, 'POST', {})).json();
const requestIdOf = (cloud: Cloud, id: string) => {
  const ref = getJob(cloud.store, ACCOUNT, id).ref;
  assert.ok(ref);
  return ref.requestId;
};

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-beta-flow-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const f = await cloudJobsFixture(t);
  const dbPath = join(dir, 'cloud.sqlite');
  const cloud = await startCloud({ ...env, IMGGEN2_CLOUD_DB_PATH: dbPath }, { falPort: f.port, pricing: f.pricing, now: f.now });
  t.after(() => cloud.close());
  // 로그인 결과와 같은 기록: 신원 -> accountId, 기기 세션 토큰 해시 -> 세션. (OIDC 왕복은 cloud-auth 시험이 맡는다.)
  cloud.store.put('identity', JSON.stringify(['https://accounts.google.com', 'beta-subject']), ACCOUNT);
  cloud.store.put('device-session', createHash('sha256').update(TOKEN).digest('base64url'), { accountId: ACCOUNT, expiresAt: 1e12 });
  return { f, cloud, dbPath, call: client(cloud) };
}

function operatorGrant(dbPath: string) {
  const accounts = runCli(['accounts', '--db', dbPath]);
  assert.deepEqual(accounts.map((a: { accountId: string }) => a.accountId), [ACCOUNT]);
  const args = ['grant', '--db', dbPath, '--account', ACCOUNT, '--amount', String(GRANT),
    '--expires-at', '2031-01-01T00:00:00Z', '--key', 'beta-e2e', '--operator', 'op-1'];
  assert.equal(runCli(args).replayed, false);
  assert.equal(runCli(args).replayed, true); // 같은 키 재실행은 잔액을 다시 바꾸지 않는다.
}

async function successPath(s: Awaited<ReturnType<typeof setup>>) {
  const { f, cloud, call } = s;
  const { job, request } = await submit(call, 'attempt-success');
  assert.equal(job.state, 'accepted');
  await balance(call, { available: GRANT - PRICE, held: PRICE, spent: 0 });
  const done = await reconcile(call, job.id);
  assert.equal(done.state, 'succeeded');
  assert.equal(done.settlement, 'committed');
  await balance(call, { available: GRANT - PRICE, held: 0, spent: PRICE });
  assert.equal((await reconcile(call, job.id)).state, 'succeeded'); // 두 번째 reconcile은 재차감하지 않는다.
  const result = await call(`/v1/jobs/${job.id}/result`);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), cloudPng);
  // 같은 clientAttemptId 재전송: 같은 job, 큐 POST 1회, 잔액 불변.
  const again = await call('/v1/jobs', 'POST', request);
  assert.equal((await again.json()).id, job.id);
  assert.equal(f.queue.posts.length, 1);
  assert.equal(cloud.wallet.ledger(ACCOUNT).filter(e => e.kind === 'commit').length, 1);
  await balance(call, { available: GRANT - PRICE, held: 0, spent: PRICE });
}

async function chargeableFailure(s: Awaited<ReturnType<typeof setup>>) {
  const { f, cloud, call } = s;
  f.queue.failure = { errorType: 'bad_request', error: 'fixture' };
  const posts = f.queue.posts.length;
  const { request } = await submit(call, 'attempt-chargeable');
  const responses = await Promise.all([1, 2, 3].map(() => call('/v1/jobs', 'POST', request))); // 동시 중복
  const ids = new Set((await Promise.all(responses.map(r => r.json()))).map(j => j.id));
  assert.equal(ids.size, 1);
  assert.equal(f.queue.posts.length, posts + 1);
  const [id] = [...ids] as string[];
  await balance(call, { available: GRANT - 2 * PRICE, held: PRICE, spent: PRICE });
  const held = await reconcile(call, id!);
  assert.equal(held.settlement, 'held'); // 청구 가능성이 있으면 증거 전에는 풀지 않는다.
  await balance(call, { available: GRANT - 2 * PRICE, held: PRICE, spent: PRICE });
  const evidence = { evidenceId: 'ev-charged', requestId: requestIdOf(cloud, id!), charge: 'charged' as const, credits: PRICE };
  const settled = cloud.worker.applyBilling(ACCOUNT, id!, evidence);
  assert.equal(settled.settlement, 'committed');
  assert.equal(cloud.worker.applyBilling(ACCOUNT, id!, evidence).chargedCredits, PRICE); // 증거 재적용도 한 번만.
  await balance(call, { available: GRANT - 2 * PRICE, held: 0, spent: 2 * PRICE });
}

async function nonBilledFailure(s: Awaited<ReturnType<typeof setup>>) {
  const { f, call } = s;
  f.queue.failure = { errorType: 'internal_error', error: 'fixture' };
  const { job } = await submit(call, 'attempt-unbilled');
  await balance(call, { available: GRANT - 3 * PRICE, held: PRICE, spent: 2 * PRICE });
  const released = await reconcile(call, job.id);
  assert.equal(released.state, 'failed');
  assert.equal(released.settlement, 'released');
  assert.equal(released.chargedCredits, 0);
  await balance(call, { available: GRANT - 2 * PRICE, held: 0, spent: 2 * PRICE });
  await reconcile(call, job.id);
  await balance(call, { available: GRANT - 2 * PRICE, held: 0, spent: 2 * PRICE });
}

async function unknownHolds(s: Awaited<ReturnType<typeof setup>>) {
  const { f, cloud, call } = s;
  f.queue.failure = { errorType: 'unrecognized_type', error: 'fixture' };
  const { job } = await submit(call, 'attempt-unknown');
  const unknown = await reconcile(call, job.id);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.settlement, 'held');
  await cloud.sweeper.run();
  await reconcile(call, job.id);
  const evidence = { evidenceId: 'ev-unknown', requestId: requestIdOf(cloud, job.id), charge: 'unknown' as const };
  assert.equal(cloud.worker.applyBilling(ACCOUNT, job.id, evidence).settlement, 'held'); // 증거도 불명이면 계속 보류.
  await balance(call, { available: GRANT - 3 * PRICE, held: PRICE, spent: 2 * PRICE });
}

test('beta money path: grant, quote, reserve, fake fal round trip, settle exactly once', async t => {
  const s = await setup(t);
  assert.equal(((await (await s.call('/v1/wallet')).json()) as { granted: number }).granted, 0); // 지급 전에는 지갑이 비어 있다.
  operatorGrant(s.dbPath);
  await balance(s.call, { available: GRANT, held: 0, spent: 0 });
  await successPath(s);
  await chargeableFailure(s);
  await nonBilledFailure(s);
  await unknownHolds(s);
  assert.equal(s.f.queue.posts.length, 4); // 시도마다 fal POST는 정확히 한 번.
});
