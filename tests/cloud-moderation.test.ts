import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { backupCloudDb } from '../cloud/backup.ts';
import { verifyCloudBackup } from '../cloud/backupVerify.ts';
import { grantDailyFree } from '../cloud/dailyFree.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { getJob, jobSchema } from '../cloud/jobStore.ts';
import { startCloud } from '../cloud/main.ts';
import {
  enforceModeration, kieModerationPort,
  type ModerationDecision, type ModerationPort,
} from '../cloud/moderation.ts';
import { CloudQuotes, type CloudPricing } from '../cloud/quotes.ts';
import { readResult } from '../cloud/results.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { kieImagePort, KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';
import { kieTaskOf } from '../lib/cloud/kieTask.ts';
import { jobFailure, submissionFailure } from '../lib/fal/failure.ts';
import { FalHttpError } from '../lib/fal/types.ts';
import type { CloudImageInput } from '../shared/cloud/jobs.ts';
import { cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { FakeFalQueue } from './_fakeFalQueue.ts';

const PNG_B64 = cloudPng.toString('base64');
const kstMs = (iso: string) => Date.parse(iso);

function tempDbDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

function mockModerationFetch(handlers: {
  upload?: () => Response | Promise<Response>;
  create?: (body: Record<string, unknown>) => Response | Promise<Response>;
  record?: () => Response | Promise<Response>;
}) {
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ url: String(url), ...(parsedBody ? { body: parsedBody } : {}) });
    if (String(url).includes('file-base64-upload')) {
      return handlers.upload ? handlers.upload()
        : new Response(JSON.stringify({ code: 200, data: { downloadUrl: 'https://files.example.com/mod.png' } }), { status: 200 });
    }
    if (String(url).endsWith('/createTask')) {
      return handlers.create ? handlers.create(parsedBody ?? {})
        : new Response(JSON.stringify({ code: 200, data: { taskId: 'mod-task-1' } }), { status: 200 });
    }
    if (String(url).startsWith(KIE_RECORD_INFO)) {
      return handlers.record ? handlers.record()
        : new Response(JSON.stringify({ code: 200, data: { state: 'success', resultJson: JSON.stringify({ decision: 'allow' }) } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function moderationEnv(t: test.TestContext, moderation: ModerationPort, dbPath = ':memory:') {
  let nowMs = kstMs('2026-11-29T12:00:00+09:00');
  const db = new Database(dbPath);
  t.after(() => { if (db.open) db.close(); });
  const store = createCloudStore(db);
  const queue = await FakeFalQueue.start(cloudPng);
  queue.completeAfter = 0;
  t.after(() => queue.close());
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  const pricing: CloudPricing = { version: 'mod-v1', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const quotes = new CloudQuotes(store, wallet, pricing, () => nowMs, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, queue.port(), () => nowMs, 86400, { moderation });
  const worker = new CloudWorker(jobs, undefined, { postProcessResult: null });
  const submit = async (accountId: string, attemptId: string, input: CloudImageInput = cloudInput) => {
    const { quote } = await quotes.issue(accountId, input);
    return jobs.create(accountId, { clientAttemptId: attemptId, quoteId: quote.quoteId, input });
  };
  return { db, store, queue, wallet, quotes, jobs, worker, submit, now: () => nowMs, at: (v: number) => { nowMs = v; } };
}

test('SV-11: kieTaskOf enables nsfw_checker: true for text-to-image and image-to-image', () => {
  const t2i = kieTaskOf('bytedance/seedream/v5.5/text-to-image', {
    prompt: 'studio portrait', output_format: 'png', image_size: { width: 1024, height: 1024 },
  });
  assert.equal(t2i?.input.nsfw_checker, true);
  const i2i = kieTaskOf('bytedance/seedream/v5.5/edit', {
    prompt: 'studio portrait', output_format: 'png', image_size: { width: 1024, height: 1024 },
    image_urls: [`data:image/png;base64,${PNG_B64}`],
  });
  assert.equal(i2i?.input.nsfw_checker, true);
});

test('SV-12: kieModerationPort defaults to social scene and preserves minorRisk for SV-26', async () => {
  const allowMock = mockModerationFetch({
    record: () => new Response(JSON.stringify({
      code: 200,
      data: { state: 'success', resultJson: JSON.stringify({ decision: 'allow', minor_risk: true }) },
    })),
  });
  const port = kieModerationPort({ apiKey: 'kie-key', fetchImpl: allowMock.fetchImpl, pollIntervalMs: 0, now: () => 1234 });
  assert.deepEqual(await port.checkInput({ prompt: 'no images', images: [], accountId: 'a', jobId: 'j1' }),
    { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: 1234 });
  assert.equal(allowMock.calls.length, 0);

  const imgAllow = await port.checkInput({ prompt: 'portrait', images: [{ b64: PNG_B64 }], accountId: 'a', jobId: 'j2' });
  assert.deepEqual(imgAllow, { outcome: 'allow', minorRisk: true, scene: 'social', checkedAt: 1234 });
  assert.equal(allowMock.calls.find(c => c.url.endsWith('/createTask'))?.body?.model, 'kie/nsfw-moderation');
  assert.deepEqual(allowMock.calls.find(c => c.url.endsWith('/createTask'))?.body?.input,
    { image_url: 'https://files.example.com/mod.png', scene: 'social' });
  assert.equal(enforceModeration(imgAllow).allowed, true);
  assert.equal(enforceModeration(imgAllow).minorRisk, true);
  const sv26Block = enforceModeration(imgAllow, { rejectMinorRisk: true });
  assert.deepEqual(sv26Block, {
    allowed: false, outcome: 'reject', code: 'CONTENT_POLICY_REJECTED', reason: 'minor_risk', minorRisk: true, scene: 'social',
  });
});

test('SV-12: kieModerationPort maps polled reject with categories/minorRisk and fails closed on errors', async () => {
  let polls = 0;
  const rejectMock = mockModerationFetch({
    record: () => (++polls === 1
      ? new Response(JSON.stringify({ code: 200, data: { state: 'waiting' } }))
      : new Response(JSON.stringify({
        code: 200,
        data: { state: 'success', resultJson: JSON.stringify({ blocked: true, reason: 'explicit content', categories: ['sexual', 'nudity'], faces: [{ age: 14, minor_risk: true }] }) },
      }))),
  });
  const rejectPort = kieModerationPort({ apiKey: 'kie-key', scene: 'strict', fetchImpl: rejectMock.fetchImpl, pollIntervalMs: 0, now: () => 2000 });
  const outDecision = await rejectPort.checkOutput({
    bytes: cloudPng, contentType: 'image/png', imageUrl: 'https://tempfile.aiquickdraw.com/r/out.png', accountId: 'a', jobId: 'j3',
  });
  assert.equal(rejectMock.calls.some(c => c.url.includes('file-base64-upload')), false);
  assert.deepEqual(outDecision, {
    outcome: 'reject', reason: 'explicit content', categories: ['sexual', 'nudity'], minorRisk: true, scene: 'strict', checkedAt: 2000,
  });
  assert.deepEqual(enforceModeration(outDecision), {
    allowed: false, outcome: 'reject', code: 'CONTENT_POLICY_REJECTED', reason: 'explicit content',
    categories: ['sexual', 'nudity'], minorRisk: true, scene: 'strict',
  });

  const errorCases: Array<[string, typeof fetch]> = [
    ['HTTP 500', (async () => new Response('boom', { status: 500 })) as typeof fetch],
    ['network error', (async () => { throw new TypeError('socket hang up'); }) as typeof fetch],
    ['task fail', mockModerationFetch({ record: () => new Response(JSON.stringify({ code: 200, data: { state: 'fail', failMsg: 'down' } })) }).fetchImpl],
    ['missing verdict', mockModerationFetch({ record: () => new Response(JSON.stringify({ code: 200, data: { state: 'success', resultJson: '{}' } })) }).fetchImpl],
  ];
  for (const [label, fetchImpl] of errorCases) {
    const errPort = kieModerationPort({ apiKey: 'kie-key', fetchImpl, pollIntervalMs: 0, now: () => 3000 });
    const d: ModerationDecision = await errPort.checkOutput({ bytes: cloudPng, contentType: 'image/png', accountId: 'a', jobId: 'j4' });
    assert.equal(d.outcome, 'error', label);
    assert.equal(enforceModeration(d).allowed, false, label);
    assert.equal((enforceModeration(d) as { code?: string }).code, 'MODERATION_UNAVAILABLE', label);
  }
});

test('SV-13: input reject and input error fail closed before upstream submit and release wallet hold (0 charge)', async t => {
  const dir = tempDbDir(t, 'cloud-mod-input-');
  const dbPath = join(dir, 'cloud.sqlite');
  let mode: 'reject' | 'error' | 'throw' = 'reject';
  let checkCalls = 0;
  const modPort: ModerationPort = {
    async checkInput() {
      checkCalls += 1;
      if (mode === 'reject') return { outcome: 'reject', reason: 'nsfw input', categories: ['nudity'], minorRisk: true, scene: 'social', checkedAt: 5000 };
      if (mode === 'throw') throw new Error('moderation crashed');
      return { outcome: 'error', message: 'timeout', scene: 'social', checkedAt: 5001 };
    },
    async checkOutput() { return { outcome: 'allow' }; },
  };
  const env = await moderationEnv(t, modPort, dbPath);
  env.wallet.grant({ accountId: 'acct', source: 'addon', reason: 'pack', operatorId: null, amount: 50, expiresAt: env.now() + 86400_000, idempotencyKey: 'p1' });

  const inputWithImage: CloudImageInput = { ...cloudInput, images: [{ b64: PNG_B64 }] };
  const { quote } = await env.quotes.issue('acct', inputWithImage);
  const parallel = await Promise.all([1, 2, 3].map(() =>
    env.jobs.create('acct', { clientAttemptId: 'att-in-reject', quoteId: quote.quoteId, input: inputWithImage })));
  assert.equal(new Set(parallel.map(j => j.id)).size, 1);
  assert.equal(checkCalls, 1);
  const rejected = parallel[0]!;
  assert.deepEqual([rejected.state, rejected.settlement, rejected.chargedCredits, rejected.code, rejected.resultReady],
    ['failed', 'released', 0, 'CONTENT_POLICY_REJECTED', false]);
  const storedRejected = env.store.get('job', rejected.id, jobSchema);
  assert.equal(storedRejected?.moderation?.input?.outcome, 'reject');
  assert.equal(storedRejected?.moderation?.input?.minorRisk, true);
  assert.deepEqual(storedRejected?.moderation?.input?.imageHashes, [createHash('sha256').update(cloudPng).digest('hex')]);
  assert.equal(JSON.stringify(storedRejected).includes(PNG_B64), false);

  mode = 'error';
  const errored = await env.submit('acct', 'att-in-error', inputWithImage);
  assert.deepEqual([errored.state, errored.settlement, errored.chargedCredits, errored.code], ['failed', 'released', 0, 'MODERATION_UNAVAILABLE']);
  mode = 'throw';
  const thrown = await env.submit('acct', 'att-in-throw', inputWithImage);
  assert.deepEqual([thrown.state, thrown.settlement, thrown.chargedCredits, thrown.code], ['failed', 'released', 0, 'MODERATION_UNAVAILABLE']);
  assert.equal(env.queue.posts.length, 0);
  assert.equal(env.wallet.balance('acct').available, 50);
  assert.equal(verifyCloudBackup((await backupCloudDb(env.db, join(dir, 'backups'))).filePath).accounts, 1);
});

test('SV-13: upstream KIE and fal policy failures classify as CONTENT_POLICY_REJECTED with accurate settlement', async t => {
  let createBody: Record<string, unknown> = { code: 200, data: { taskId: 'kie-p-1' } };
  let replyData: Record<string, unknown> = { state: 'fail', creditsConsumed: 0, failCode: 'NSFW', failMsg: 'NSFW content detected' };
  const fakeFetch = (async (url: string) => new Response(JSON.stringify(
    url.endsWith('/createTask') ? createBody : { code: 200, data: replyData }))) as typeof fetch;
  const port = kieImagePort({ apiKey: 'kie-key', fetch: fakeFetch, download: async () => ({ bytes: cloudPng, contentType: 'image/png' }) });

  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => 10_000 });
  wallet.grant({ accountId: 'acct', source: 'addon', reason: 'pack', operatorId: null, amount: 50, expiresAt: 100_000, idempotencyKey: 'g1' });
  const quotes = new CloudQuotes(store, wallet, { version: 'kie-p', price: () => ({ chargeCredits: 7, basis: 'exact' }) }, () => 10_000, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, port, () => 10_000);
  const worker = new CloudWorker(jobs);

  const q1 = await quotes.issue('acct', cloudInput);
  const j1 = await jobs.create('acct', { clientAttemptId: 'kie-uncharged', quoteId: q1.quote.quoteId, input: cloudInput });
  const r1 = await worker.inspect('acct', j1.id);
  assert.deepEqual([r1.state, r1.settlement, r1.chargedCredits, r1.code], ['failed', 'released', 0, 'CONTENT_POLICY_REJECTED']);

  replyData = { state: 'fail', creditsConsumed: 0.5, failCode: '451', failMsg: 'safety filter triggered' };
  const q2 = await quotes.issue('acct', cloudInput);
  const j2 = await jobs.create('acct', { clientAttemptId: 'kie-charged', quoteId: q2.quote.quoteId, input: cloudInput });
  const r2 = await worker.inspect('acct', j2.id);
  assert.deepEqual([r2.state, r2.settlement, r2.code], ['unknown', 'held', 'CONTENT_POLICY_REJECTED']);
  const settled2 = worker.applyBilling('acct', j2.id, { evidenceId: 'ev-charged', requestId: getJob(store, 'acct', j2.id).ref!.requestId, charge: 'charged', credits: 7 });
  assert.deepEqual([settled2.state, settled2.settlement, settled2.chargedCredits, settled2.code], ['failed', 'committed', 7, 'CONTENT_POLICY_REJECTED']);

  createBody = { code: 422, msg: 'NSFW prompt rejected' };
  const q3 = await quotes.issue('acct', cloudInput);
  const r3 = await jobs.create('acct', { clientAttemptId: 'kie-submit-policy', quoteId: q3.quote.quoteId, input: cloudInput });
  assert.deepEqual([r3.state, r3.settlement, r3.chargedCredits, r3.code], ['failed', 'released', 0, 'CONTENT_POLICY_REJECTED']);
  assert.equal(wallet.balance('acct').spent, 7);

  assert.equal(submissionFailure(new FalHttpError(422, 'submit', 'nsfw content blocked')).code, 'CONTENT_POLICY_REJECTED');
  assert.equal(jobFailure({ errorType: 'content_policy_violation', error: 'policy' }).error.code, 'FAL_CONTENT_POLICY');
  assert.equal(jobFailure({ errorType: 'kie_failed_uncharged', error: 'blocked' }).error.code, 'FAL_TASK_FAILED');
  assert.equal(jobFailure({ errorType: 'kie_failed', error: 'unknown failure' }).error.code, 'FAL_TASK_FAILED_OTHER');
});

test('SV-13: output reject blocks storage, commits supplier charge, and regrants trial share per D-재지급', async t => {
  const dir = tempDbDir(t, 'cloud-mod-out-rej-');
  const modPort: ModerationPort = {
    async checkInput() { return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: 100 }; },
    async checkOutput() { return { outcome: 'reject', reason: 'nsfw output', categories: ['nudity'], scene: 'social', checkedAt: 200 }; },
  };
  const env = await moderationEnv(t, modPort, join(dir, 'cloud.sqlite'));

  env.wallet.grant({ accountId: 'acct-paid', source: 'addon', reason: 'pack', operatorId: null, amount: 30, expiresAt: env.now() + 86400_000, idempotencyKey: 'addon-1' });
  const jPaid = await env.submit('acct-paid', 'paid-out-reject');
  const rPaid = await env.worker.inspect('acct-paid', jPaid.id);
  assert.deepEqual([rPaid.state, rPaid.settlement, rPaid.chargedCredits, rPaid.code, rPaid.resultReady],
    ['failed', 'committed', 7, 'CONTENT_POLICY_REJECTED', false]);
  assert.equal(readResult(env.store, jPaid.id), undefined);
  assert.equal(env.wallet.balance('acct-paid').spent, 7);
  assert.equal((await env.worker.inspect('acct-paid', jPaid.id)).code, 'CONTENT_POLICY_REJECTED');
  assert.equal(env.wallet.balance('acct-paid').spent, 7);

  // Mixed trial (4) + addon (20) -> only the 4 trial credits used in the blocked job are regranted.
  grantDailyFree(env.store, env.wallet, 'acct-mix', { dailyCredits: 4, now: env.now });
  env.wallet.grant({ accountId: 'acct-mix', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: env.now() + 86400_000, idempotencyKey: 'mix-1' });
  const jMix = await env.submit('acct-mix', 'mix-out-reject');
  const rMix = await env.worker.inspect('acct-mix', jMix.id);
  assert.deepEqual([rMix.state, rMix.settlement, rMix.chargedCredits, rMix.code], ['failed', 'committed', 7, 'CONTENT_POLICY_REJECTED']);
  assert.equal(readResult(env.store, jMix.id), undefined);
  assert.equal(env.wallet.trialAvailable('acct-mix'), 4);
  assert.equal(env.wallet.balance('acct-mix').available, 21);

  assert.equal(verifyCloudBackup((await backupCloudDb(env.db, join(dir, 'backups'))).filePath).accounts, 2);
});

test('SV-13: output error fails closed with MODERATION_UNAVAILABLE, no stored image, and 0 charge even on early charge race', async t => {
  const dir = tempDbDir(t, 'cloud-mod-out-err-');
  let mode: 'error' | 'throw' = 'error';
  const modPort: ModerationPort = {
    async checkInput() { return { outcome: 'allow' }; },
    async checkOutput() {
      if (mode === 'throw') throw new Error('moderation offline');
      return { outcome: 'error', message: 'moderation 503', scene: 'social', checkedAt: 201 };
    },
  };
  const env = await moderationEnv(t, modPort, join(dir, 'cloud.sqlite'));
  env.wallet.grant({ accountId: 'acct-err', source: 'addon', reason: 'pack', operatorId: null, amount: 30, expiresAt: env.now() + 86400_000, idempotencyKey: 'addon-2' });

  const jErr = await env.submit('acct-err', 'out-error');
  const rErr = await env.worker.inspect('acct-err', jErr.id);
  assert.deepEqual([rErr.state, rErr.settlement, rErr.chargedCredits, rErr.code, rErr.resultReady],
    ['failed', 'released', 0, 'MODERATION_UNAVAILABLE', false]);
  assert.equal(readResult(env.store, jErr.id), undefined);

  mode = 'throw';
  const jRace = await env.submit('acct-err', 'out-throw-race');
  const reqId = getJob(env.store, 'acct-err', jRace.id).ref!.requestId;
  env.worker.applyBilling('acct-err', jRace.id, { evidenceId: 'early-charge', requestId: reqId, charge: 'charged', credits: 7 });
  const rRace = await env.worker.inspect('acct-err', jRace.id);
  assert.deepEqual([rRace.state, rRace.settlement, rRace.chargedCredits, rRace.code, rRace.resultReady],
    ['failed', 'released', 0, 'MODERATION_UNAVAILABLE', false]);
  assert.equal(readResult(env.store, jRace.id), undefined);
  assert.deepEqual({ available: env.wallet.balance('acct-err').available, spent: env.wallet.balance('acct-err').spent, held: env.wallet.balance('acct-err').held },
    { available: 30, spent: 0, held: 0 });
  assert.equal(verifyCloudBackup((await backupCloudDb(env.db, join(dir, 'backups'))).filePath).accounts, 1);
});

test('SV-12/13: startCloud wires IMGGEN2_CLOUD_MODERATION_ENABLED=1 (fail-closed without key & HTTP result blocking)', async t => {
  const queue = await FakeFalQueue.start(cloudPng);
  queue.completeAfter = 0;
  t.after(() => queue.close());
  const pricing: CloudPricing = { version: 'http-mod', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const logs: Array<{ code: string; path: string }> = [];
  const noKeyCloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture',
    IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_MODERATION_ENABLED: '1',
  }, { falPort: queue.port(), pricing, log: entry => logs.push(entry) });
  t.after(() => noKeyCloud.close());
  assert.equal(logs.some(e => e.code === 'CLOUD_MODERATION_WITHOUT_KEY'), true);
  noKeyCloud.wallet.grantBeta('acct-no-key', 50, Date.now() + 86400_000, 'g1', 'op');
  const qNoKey = await noKeyCloud.quotes.issue('acct-no-key', cloudInput);
  const jNoKey = await noKeyCloud.jobs.create('acct-no-key', { clientAttemptId: 'no-key', quoteId: qNoKey.quote.quoteId, input: cloudInput });
  assert.deepEqual([jNoKey.state, jNoKey.settlement, jNoKey.code], ['failed', 'released', 'MODERATION_UNAVAILABLE']);
  assert.equal(queue.posts.length, 0);

  const cloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture',
    IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_MODERATION_ENABLED: '1',
  }, {
    falPort: queue.port(), pricing,
    moderation: { async checkInput() { return { outcome: 'allow' }; }, async checkOutput() { return { outcome: 'reject', reason: 'nsfw output' }; } },
  });
  t.after(() => cloud.close());
  const token = 'mod-http-tok';
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId: 'acct-http', expiresAt: Date.now() + 86400_000 });
  cloud.wallet.grant({ accountId: 'acct-http', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: Date.now() + 86400_000, idempotencyKey: 'http-g' });
  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const call = (path: string, method = 'GET', body?: unknown) => fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const { quote } = await (await call('/v1/quotes', 'POST', cloudInput)).json();
  const created = await (await call('/v1/jobs', 'POST', { clientAttemptId: 'http-out-rej', quoteId: quote.quoteId, input: cloudInput })).json();
  assert.equal(created.state, 'accepted');
  const reconciled = await (await call(`/v1/jobs/${created.id}/reconcile`, 'POST', {})).json();
  assert.deepEqual([reconciled.state, reconciled.settlement, reconciled.code, reconciled.resultReady],
    ['failed', 'committed', 'CONTENT_POLICY_REJECTED', false]);
  const resFile = await call(`/v1/jobs/${created.id}/result`);
  assert.equal(resFile.status, 409);
  assert.deepEqual(await resFile.json(), { code: 'CLOUD_RESULT_NOT_READY' });
});
