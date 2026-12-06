import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { kieTaskOf } from '../lib/cloud/kieTask.ts';
import { kieImagePort, KIE_FILE_HOST, KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';
import { creditSupplierPort } from '../lib/cloud/creditSupplier.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { imageRequest } from '../cloud/quotes.ts';
import { falSizeRule } from '../lib/fal/size.ts';
import { fileDownload } from '../lib/fal/directPort.ts';
import { configureLogger } from '../lib/logger.ts';
import type { FalQueuePort, FalRef } from '../lib/fal/types.ts';
import type { CloudImageInput } from '../shared/cloud/jobs.ts';
import { cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';

// cloudPng 픽스처는 libpng가 읽지 못하는 PNG라서(CRC), 실제 sharp를 타는 업로드 시험은 진짜 PNG를 쓴다.
const realPng = (await sharp({ create: { width: 4, height: 4, channels: 3, background: '#39c' } }).png().toBuffer()).toString('base64');
const seedream = (over: Partial<CloudImageInput> = {}, refs = 0): CloudImageInput => ({ kind: 'image', modelId: 'seedream-5-5',
  prompt: 'seedream fixture', size: 'fal:1:1:1K', quality: 'medium', format: 'png', images: Array.from({ length: refs }, () => ({ b64: realPng })), ...over });
const KIE_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '2:3', '3:2', '21:9'];
const options = { startTimeoutSeconds: 300, lifecycleSeconds: 86400 };
const signal = () => new AbortController().signal;
const UPLOAD_OK = { code: 200, data: { downloadUrl: 'https://files.example.com/in.png' } };
const CREATE_OK = { code: 200, data: { taskId: 'task-1' } };

interface Reply { status?: number; body?: unknown; raw?: string; fails?: boolean }
interface Call { url: string; method: string; headers: Record<string, string>; body: any }
/** 가짜 KIE. URL 종류별로 응답을 정하고, 모든 호출을 기록한다. 네트워크는 쓰지 않는다. */
function fakeKie(replies: { upload?: Reply | (() => Reply); create?: Reply; record?: Reply | (() => Reply) } = {}) {
  const calls: Call[] = [];
  const pick = (reply: Reply | (() => Reply) | undefined, fallback: Reply) => typeof reply === 'function' ? reply() : reply ?? fallback;
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    const reply = url.includes('file-base64-upload') ? pick(replies.upload, { body: UPLOAD_OK })
      : url.endsWith('/createTask') ? pick(replies.create, { body: CREATE_OK })
      : url.startsWith(KIE_RECORD_INFO) ? pick(replies.record, { body: { code: 200, data: { state: 'waiting' } } }) : { status: 404 };
    if (reply.fails) throw new TypeError('connection reset');
    return new Response(reply.raw ?? JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, calls, count: (part: string) => calls.filter(call => call.url.includes(part)).length };
}
const noDownload: FalQueuePort['download'] = async () => { throw new Error('download is not used here'); };
const portOf = (kie: ReturnType<typeof fakeKie>) => kieImagePort({ apiKey: 'kie-test-key', fetch: kie.fn, download: noDownload });
async function submitOf(port: FalQueuePort, input: CloudImageInput) {
  const plan = await imageRequest(input);
  return port.submit({ ...plan, options, signal: signal() });
}
const refOf = (taskId = 'task-1'): FalRef => { const url = KIE_RECORD_INFO + encodeURIComponent(taskId);
  return { endpointId: 'bytedance/seedream/v5.5/text-to-image', requestId: taskId, statusUrl: url, responseUrl: url, cancelUrl: url }; };
const record = (data: Record<string, unknown>): Reply => ({ body: { code: 200, data } });
const success = (extra: Record<string, unknown> = {}) => record({ state: 'success', creditsConsumed: 2.5,
  resultJson: JSON.stringify({ resultUrls: ['https://files.example.com/out.png'] }), ...extra });
const rejection = (code: string, outcome: 'failed' | 'unknown') => (error: any) => error.code === code && error.outcome === outcome;

test('kieTaskOf: only Seedream 5.5 png on the KIE ratio and tier table goes to KIE', async () => {
  const rule = falSizeRule('seedream-5-5')!;
  assert.equal(rule.ratios.length > KIE_RATIOS.length, true);
  for (const ratio of rule.ratios) for (const tier of rule.tiers) for (const format of ['png', 'jpeg'] as const) for (const refs of [0, 2]) {
    const input = seedream({ size: `fal:${ratio}:${tier}`, format }, refs), plan = await imageRequest(input), task = kieTaskOf(plan.endpointId, plan.payload);
    if (!KIE_RATIOS.includes(ratio) || format !== 'png') { assert.equal(task, null, `${ratio} ${tier} ${format}`); continue; }
    assert.ok(task, `${ratio} ${tier} ${format}`);
    assert.equal(task.model, refs ? 'seedream/5-5-image-to-image' : 'seedream/5-5-text-to-image');
    assert.deepEqual(task.input, { prompt: 'seedream fixture', aspect_ratio: ratio, size: tier, output_format: 'png', nsfw_checker: true });
    assert.equal(task.images.length, refs);
  }
  for (const [prompt, expected] of [['abcd', false], ['  abcd  ', false], ['abcde', true], ['a'.repeat(5000), true], ['a'.repeat(5001), false]] as const) {
    const plan = await imageRequest(seedream({ prompt }));
    assert.equal(kieTaskOf(plan.endpointId, plan.payload) !== null, expected, `prompt ${prompt.length}`);
  }
  assert.equal(kieTaskOf('not/an-endpoint', { prompt: 'x' }), null);
});

test('submit: createTask answers map to failed only when no task can exist, otherwise unknown', async () => {
  const body = (code: number, data?: unknown): Reply => ({ body: { code, data } });
  const cases: [string, Reply, string, 'failed' | 'unknown'][] = [
    ['body 401', body(401), 'FAL_AUTH_REJECTED', 'failed'],
    ['body 402', body(402), 'FAL_ACCOUNT_LOCKED', 'failed'],
    ['body 404', body(404), 'FAL_SUBMISSION_REJECTED', 'failed'],
    ['body 422', body(422), 'FAL_SUBMISSION_REJECTED', 'failed'],
    ['body 455', body(455), 'FAL_SUBMISSION_REJECTED', 'failed'],
    ['body 429', body(429), 'FAL_RATE_LIMITED', 'failed'],
    ['body 500', body(500), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['body 433', body(433), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['body 501', body(501), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['body unknown code', body(999), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['200 without taskId', body(200, {}), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['200 with empty taskId', body(200, { taskId: '' }), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['200 with numeric taskId', body(200, { taskId: 7 }), 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['HTTP 503', { status: 503 }, 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['HTTP 404', { status: 404 }, 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['HTTP 401', { status: 401 }, 'FAL_AUTH_REJECTED', 'failed'],
    ['HTTP 403', { status: 403 }, 'FAL_AUTH_REJECTED', 'failed'],
    ['unreadable body', { raw: 'not json' }, 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
    ['network error', { fails: true }, 'FAL_SUBMISSION_UNKNOWN', 'unknown'],
  ];
  for (const [name, create, code, outcome] of cases) {
    const kie = fakeKie({ create });
    await assert.rejects(submitOf(portOf(kie), seedream()), rejection(code, outcome), name);
    assert.equal(kie.count('createTask'), 1, `${name}: sent once, never retried`);
  }
  const kie = fakeKie(), ack = await submitOf(portOf(kie), seedream());
  assert.equal(ack.requestId, 'task-1');
  assert.equal(ack.statusUrl, KIE_RECORD_INFO + 'task-1');
  assert.equal(ack.endpointId, 'bytedance/seedream/v5.5/text-to-image');
  assert.deepEqual(kie.calls[0]!.body, { model: 'seedream/5-5-text-to-image',
    input: { prompt: 'seedream fixture', aspect_ratio: '1:1', size: '1K', output_format: 'png', nsfw_checker: true } });
  for (const call of kie.calls) assert.equal(call.headers.Authorization, 'Bearer kie-test-key');
});

test('submit: a request outside the KIE table is refused before any network call', async () => {
  const kie = fakeKie();
  await assert.rejects(submitOf(portOf(kie), seedream({ format: 'jpeg' })), rejection('FAL_INPUT_UNSUPPORTED', 'failed'));
  assert.equal(kie.calls.length, 0);
});

test('submit: upload failures are failed and createTask is never called', async () => {
  const cases: [string, Reply, string][] = [
    ['upload network error', { fails: true }, 'KIE_UPLOAD_FAILED'],
    ['upload HTTP 500', { status: 500 }, 'KIE_UPLOAD_FAILED'],
    ['upload body code 500', { body: { code: 500 } }, 'KIE_UPLOAD_FAILED'],
    ['upload unreadable body', { raw: 'nope' }, 'KIE_UPLOAD_FAILED'],
    ['upload HTTP 401', { status: 401 }, 'FAL_AUTH_REJECTED'],
    ['upload body 401', { body: { code: 401 } }, 'FAL_AUTH_REJECTED'],
    ['http address', { body: { code: 200, data: { downloadUrl: 'http://files.example.com/in.png' } } }, 'KIE_UPLOAD_RESPONSE_INVALID'],
    ['private address', { body: { code: 200, data: { downloadUrl: 'https://10.0.0.1/in.png' } } }, 'KIE_UPLOAD_RESPONSE_INVALID'],
    ['address with credentials', { body: { code: 200, data: { downloadUrl: 'https://user:pw@files.example.com/in.png' } } }, 'KIE_UPLOAD_RESPONSE_INVALID'],
    ['address with port', { body: { code: 200, data: { downloadUrl: 'https://files.example.com:8443/in.png' } } }, 'KIE_UPLOAD_RESPONSE_INVALID'],
    ['no address', { body: { code: 200, data: {} } }, 'KIE_UPLOAD_RESPONSE_INVALID'],
  ];
  for (const [name, upload, code] of cases) {
    const kie = fakeKie({ upload });
    await assert.rejects(submitOf(portOf(kie), seedream({}, 2)), rejection(code, 'failed'), name);
    assert.equal(kie.count('createTask'), 0, name);
  }
  const kie = fakeKie();
  await submitOf(portOf(kie), seedream({}, 2));
  assert.equal(kie.count('file-base64-upload'), 2);
  const create = kie.calls.find(call => call.url.endsWith('/createTask'))!;
  assert.equal(create.body.model, 'seedream/5-5-image-to-image');
  assert.deepEqual(create.body.input.image_urls, ['https://files.example.com/in.png', 'https://files.example.com/in.png']);
  for (const call of kie.calls) assert.ok(/^https:\/\/(?:api\.kie\.ai|kieai\.redpandaai\.co)\//.test(call.url), call.url);
});

test('upload re-encodes the reference so its EXIF does not reach KIE', async () => {
  const marker = 'SECRET-GPS-MARK';
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c33' } }).jpeg()
    .withExif({ IFD0: { Copyright: marker } }).toBuffer();
  assert.ok(jpeg.includes(marker), 'fixture carries the marker');
  const kie = fakeKie(), input = seedream({ images: [{ b64: jpeg.toString('base64') }] });
  const plan = await imageRequest(input);
  const sent = String((plan.payload.image_urls as string[])[0]).split(',')[1]!;
  assert.ok(Buffer.from(sent, 'base64').includes(marker), 'the reference reaches the port with its EXIF');
  await portOf(kie).submit({ ...plan, options, signal: signal() });
  const uploaded = Buffer.from(kie.calls.find(call => call.url.includes('file-base64-upload'))!.body.base64Data, 'base64');
  assert.equal(uploaded.includes(marker), false);
  assert.equal((await sharp(uploaded).metadata()).exif, undefined);
});

test('upload refuses a reference whose decoded size is over the pixel limit, before createTask', async () => {
  const big = (await sharp({ create: { width: 4097, height: 4096, channels: 3, background: '#fff' } }).png({ compressionLevel: 9 }).toBuffer()).toString('base64');
  const kie = fakeKie();
  await assert.rejects(submitOf(portOf(kie), seedream({ images: [{ b64: big }] })), rejection('KIE_UPLOAD_FAILED', 'failed'));
  assert.equal(kie.count('file-base64-upload'), 0);
  assert.equal(kie.count('createTask'), 0);
});

test('status maps KIE states and holds anything it cannot read', async () => {
  const states: [string, Reply, string, string | undefined][] = [
    ['waiting', record({ state: 'waiting' }), 'IN_QUEUE', undefined],
    ['queuing', record({ state: 'queuing' }), 'IN_QUEUE', undefined],
    ['generating', record({ state: 'generating' }), 'IN_PROGRESS', undefined],
    ['success', success(), 'COMPLETED', undefined],
    ['fail uncharged', record({ state: 'fail', creditsConsumed: 0, failMsg: 'bad' }), 'COMPLETED', 'kie_failed_uncharged'],
    ['fail charged', record({ state: 'fail', creditsConsumed: 0.5 }), 'COMPLETED', 'kie_failed'],
    ['fail without credits field', record({ state: 'fail' }), 'COMPLETED', 'kie_failed'],
    ['fail with text credits', record({ state: 'fail', creditsConsumed: '0' }), 'COMPLETED', 'kie_failed'],
  ];
  for (const [name, reply, state, errorType] of states) {
    const status = await portOf(fakeKie({ record: reply })).status(refOf(), signal());
    assert.equal(status.state, state, name);
    assert.equal(status.errorType, errorType, name);
  }
  await assert.rejects(portOf(fakeKie({ record: record({ state: 'exploded' }) })).status(refOf(), signal()), rejection('FAL_STATUS_INVALID', 'unknown'));
  await assert.rejects(portOf(fakeKie({ record: { raw: 'nope' } })).status(refOf(), signal()), rejection('FAL_STATUS_INVALID', 'unknown'));
  await assert.rejects(portOf(fakeKie({ record: { body: { code: 200 } } })).status(refOf(), signal()), rejection('FAL_STATUS_INVALID', 'unknown'));
  await assert.rejects(portOf(fakeKie({ record: { status: 500 } })).status(refOf(), signal()), (error: any) => error.code === 'FAL_HTTP_ERROR' && error.httpStatus === 500);
  await assert.rejects(portOf(fakeKie({ record: { body: { code: 404 } } })).status(refOf(), signal()), (error: any) => error.code === 'FAL_HTTP_ERROR' && error.httpStatus === 404);
  await assert.rejects(portOf(fakeKie({ record: { fails: true } })).status(refOf(), signal()), TypeError);
});

test('result needs exactly one safe image address and a stated credit count', async () => {
  const ok = await portOf(fakeKie({ record: success({ creditsConsumed: 3.9 }) })).result(refOf(), signal());
  assert.deepEqual(ok.images, [{ url: 'https://files.example.com/out.png' }]);
  assert.ok(Math.abs(Number(ok.billableUnits) - 0.0195) < 1e-12); // 3.9 크레딧 x $0.005
  const bad: [string, Reply][] = [
    ['not finished', record({ state: 'generating', creditsConsumed: 1 })],
    ['two addresses', success({ resultJson: JSON.stringify({ resultUrls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'] }) })],
    ['no address', success({ resultJson: JSON.stringify({ resultUrls: [] }) })],
    ['http address', success({ resultJson: JSON.stringify({ resultUrls: ['http://a.example.com/1.png'] }) })],
    ['unreadable resultJson', success({ resultJson: 'nope' })],
    ['missing resultJson', success({ resultJson: undefined })],
    ['no creditsConsumed', success({ creditsConsumed: undefined })],
    ['negative creditsConsumed', success({ creditsConsumed: -1 })],
    ['text creditsConsumed', success({ creditsConsumed: '2.5' })],
  ];
  for (const [name, reply] of bad) {
    await assert.rejects(portOf(fakeKie({ record: reply })).result(refOf(), signal()), rejection('FAL_RESULT_INVALID', 'unknown'), name);
  }
});

test('a stored reference that is not the record address of its task is never fetched', async () => {
  const forged: FalRef[] = [
    { ...refOf(), statusUrl: 'https://evil.example.com/recordInfo?taskId=task-1' },
    { ...refOf(), statusUrl: KIE_RECORD_INFO + 'other-task' },
    { ...refOf(), statusUrl: 'https://queue.fal.run/x/requests/task-1' },
  ];
  for (const ref of forged) {
    const kie = fakeKie({ record: success() }), port = portOf(kie);
    await assert.rejects(port.status(ref, signal()), rejection('FAL_URL_REJECTED', 'unknown'));
    await assert.rejects(port.result(ref, signal()), rejection('FAL_URL_REJECTED', 'unknown'));
    assert.equal(kie.calls.length, 0);
  }
  assert.deepEqual(await portOf(fakeKie()).cancel(refOf(), signal()), { code: 'REJECTED', httpStatus: 501 });
});

/** 서버 조립: 같은 store에 공급처 합성 포트만 바꿔 끼운다. fal 쪽 다운로드는 가짜 파일 호스트로 대체한다. */
async function supplierServer(t: test.TestContext, mode: 'fal' | 'kie-first', kie: ReturnType<typeof fakeKie>, f?: Awaited<ReturnType<typeof cloudJobsFixture>>) {
  const fx = f ?? await cloudJobsFixture(t);
  const fal: FalQueuePort = { ...fx.port, download: async () => ({ bytes: new Uint8Array(cloudPng), contentType: 'image/png' }) };
  const port = creditSupplierPort({ fal, kie: kieImagePort({ apiKey: 'kie-test-key', fetch: kie.fn, download: fal.download }) }, mode);
  const jobs = new CloudJobs(fx.store, fx.wallet, fx.quotes, port, fx.now), worker = new CloudWorker(jobs);
  const create = async (attempt: string, input: CloudImageInput) => {
    const { quote } = await fx.quotes.issue('account', input);
    return jobs.create('account', { clientAttemptId: attempt, quoteId: quote.quoteId, input });
  };
  return { fx, jobs, worker, create };
}

test('kie-first: a table Seedream job runs on KIE and settles the reserved amount; fal is not called', async t => {
  const kie = fakeKie({ record: success() }), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream());
  assert.equal(job.state, 'accepted');
  const done = await s.worker.inspect('account', job.id);
  assert.equal(done.state, 'succeeded');
  assert.equal(done.chargedCredits, 7);
  assert.equal(s.fx.wallet.balance('account').spent, 7);
  assert.equal(kie.count('createTask'), 1);
  assert.equal(s.fx.queue.posts.length, 0);
});

test('kie-first: failed with zero credits releases the reservation', async t => {
  const kie = fakeKie({ record: record({ state: 'fail', creditsConsumed: 0, failMsg: 'blocked' }) }), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream()), done = await s.worker.inspect('account', job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.settlement, 'released');
  assert.equal(done.code, 'FAL_TASK_FAILED');
  assert.equal(s.fx.wallet.balance('account').held, 0);
});

test('kie-first: failed with credits consumed is held as unknown, never released', async t => {
  const kie = fakeKie({ record: record({ state: 'fail', creditsConsumed: 0.5 }) }), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream()), done = await s.worker.inspect('account', job.id);
  assert.equal(done.state, 'unknown');
  assert.equal(done.settlement, 'held');
  assert.equal(s.fx.wallet.balance('account').held, 7);
});

test('kie-first: an uncertain createTask holds the reservation and is not sent again', async t => {
  const kie = fakeKie({ create: { status: 503 } }), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream());
  assert.equal(job.state, 'unknown');
  assert.equal(job.settlement, 'held');
  assert.equal(kie.count('createTask'), 1);
});

test('kie-first: a request outside the KIE table goes to fal only', async t => {
  const kie = fakeKie(), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream({ size: 'fal:4:5:1K' }));
  assert.equal(job.state, 'accepted');
  assert.equal(s.fx.queue.posts.length, 1);
  assert.equal(kie.calls.length, 0);
});

test('switching back to fal keeps looking up KIE jobs and sends new work to fal', async t => {
  const kie = fakeKie({ record: success() }), first = await supplierServer(t, 'kie-first', kie);
  const onKie = await first.create('kie-job', seedream()), onFal = await first.create('fal-job', seedream({ size: 'fal:4:5:1K' }));
  assert.equal(kie.count('createTask'), 1);
  assert.equal(first.fx.queue.posts.length, 1);
  const back = await supplierServer(t, 'fal', kie, first.fx);
  assert.equal((await back.worker.inspect('account', onKie.id)).state, 'succeeded');
  assert.equal((await back.worker.inspect('account', onFal.id)).state, 'succeeded');
  const fresh = await back.create('new-job', seedream());
  assert.equal(fresh.state, 'accepted');
  assert.equal(kie.count('createTask'), 1);
  assert.equal(first.fx.queue.posts.length, 2);
  assert.equal(first.fx.wallet.balance('account').spent, 14);
});

test('fal mode never reaches KIE even with a KIE port present', async t => {
  const kie = fakeKie(), s = await supplierServer(t, 'fal', kie);
  await s.create('a1', seedream());
  assert.equal(s.fx.queue.posts.length, 1);
  assert.equal(kie.calls.length, 0);
});

test('a KIE job cannot be looked up when the KIE port is missing: it stays held', async t => {
  const kie = fakeKie({ record: success() }), s = await supplierServer(t, 'kie-first', kie);
  const job = await s.create('a1', seedream());
  const fx = s.fx, bare = creditSupplierPort({ fal: fx.port }, 'kie-first');
  const worker = new CloudWorker(new CloudJobs(fx.store, fx.wallet, fx.quotes, bare, fx.now));
  const held = await worker.inspect('account', job.id);
  assert.equal(held.settlement, 'held');
  assert.equal(fx.wallet.balance('account').held, 7);
});

test('a KIE result file is judged by the KIE host; a host that is not it is fetched and noted', async () => {
  const lines: string[] = [], fetched: string[] = [], keep = (line: string) => { lines.push(line); };
  configureLogger({ level: 'debug', sink: { log: keep, debug: keep, info: keep, warn: keep, error: keep } });
  try {
    const downloadImage = async (url: string) => { fetched.push(url); return { bytes: new Uint8Array([1]) }; };
    const refuse = async (): Promise<never> => { throw new Error('not used'); };
    const download = fileDownload({ fileHost: KIE_FILE_HOST, downloadImage });
    const port = creditSupplierPort({ fal: { submit: refuse, status: refuse, result: refuse, cancel: refuse, download },
      kie: kieImagePort({ apiKey: 'kie-test-key', fetch: fakeKie().fn, download }) }, 'kie-first');
    await port.download('https://tempfile.aiquickdraw.com/r/out.png', signal());
    assert.deepEqual(lines, [], 'the KIE result host is the expected one');
    await port.download('https://cdn.example.net/other.png', signal());
    await port.download('https://evil.aiquickdraw.com/out.png', signal());
    assert.equal(lines.length, 2, 'a sibling host is not the KIE host');
    assert.equal(fetched.length, 3);
    assert.equal(KIE_FILE_HOST.test('tempfile.aiquickdraw.com.evil.example'), false);
  } finally {
    configureLogger({ level: 'info' });
  }
});
