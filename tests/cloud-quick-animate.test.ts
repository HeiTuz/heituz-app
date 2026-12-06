import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudQuotes, buildJobPlan, falCloudPricing, QUICK_ANIMATE_PROMPT } from '../cloud/quotes.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { getJob } from '../cloud/jobStore.ts';
import { readResult } from '../cloud/results.ts';
import { buildDevelopmentPolicy, developmentPrice } from '../lib/credits/developmentPolicy.ts';
import { kieTaskOf } from '../lib/cloud/kieTask.ts';
import { kieImagePort } from '../lib/cloud/kieImagePort.ts';
import { downloadGrokImageUrl } from '../lib/grokImageDownload.ts';
import { cloudJobInputSchema, type CloudQuickAnimateInput } from '../shared/cloud/jobs.ts';
import { cloudPng } from './_cloudJobsFixture.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';

const betaPolicy = () => buildDevelopmentPolicy(JSON.parse(readFileSync('cloud/config/beta-pricing.json', 'utf8')));
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(4), Buffer.from('mp42isom', 'ascii')]);
const input: CloudQuickAnimateInput = { kind: 'video', modelId: 'gemini-omni-flash-1-2', preset: 'quick-animate', durationSeconds: 4,
  resolution: '720p', images: [{ b64: cloudPng.toString('base64') }] };
const legacyH3Input: CloudQuickAnimateInput = { kind: 'video', modelId: 'minimax-h3', preset: 'quick-animate', durationSeconds: 4,
  resolution: '768p', images: [{ b64: cloudPng.toString('base64') }] };
const legacyGrokInput: CloudQuickAnimateInput = { kind: 'video', modelId: 'grok-imagine-lite', preset: 'quick-animate', durationSeconds: 6,
  resolution: '480p', images: [{ b64: cloudPng.toString('base64') }] };
const grok720Input: CloudQuickAnimateInput = { kind: 'video', modelId: 'grok-imagine-lite', preset: 'quick-animate', durationSeconds: 6,
  resolution: '720p', images: [{ b64: cloudPng.toString('base64') }] };

function videoPort(file: Buffer, posts: unknown[] = []): FalQueuePort {
  const url = 'https://tempfile.aiquickdraw.com/out.mp4';
  return {
    async submit(request) { posts.push(request); return { endpointId: request.endpointId, requestId: 'task-1', statusUrl: url, responseUrl: url, cancelUrl: url, urlsDerived: false }; },
    async status() { return { state: 'COMPLETED' }; },
    async result() { return { images: [{ url }], billableUnits: null }; },
    async download() { return { bytes: new Uint8Array(file), contentType: 'application/octet-stream' }; },
    async cancel() { return { code: 'REJECTED', httpStatus: 501 }; },
  };
}

function harness(t: test.TestContext, file: Buffer, moderationCalls: string[] = []) {
  const db = new Database(':memory:'), store = createCloudStore(db), posts: unknown[] = [];
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => 1000 });
  const quotes = new CloudQuotes(store, wallet, falCloudPricing(betaPolicy()), () => 1000, 100_000);
  const moderation = {
    async checkInput() { moderationCalls.push('input'); return { outcome: 'allow' as const, minorRisk: false, scene: 'fixture' }; },
    async checkOutput() { moderationCalls.push('output'); return { outcome: 'allow' as const, minorRisk: false, scene: 'fixture' }; },
  };
  const jobs = new CloudJobs(store, wallet, quotes, videoPort(file, posts), () => 1000, 86400, { moderation });
  wallet.grantBeta('account', 100, 5000, 'beta', 'operator');
  t.after(() => { if (db.open) db.close(); });
  return { store, wallet, quotes, jobs, worker: new CloudWorker(jobs), posts };
}

test('current Grok 6s 720p prices to 4 credits and legacy Gemini Omni 4s / H3 / Grok 480p stay valid', () => {
  const omni = developmentPrice(betaPolicy(), { modelId: 'gemini-omni-flash-1-2', resolution: '720p', outputDurationMs: 4000 });
  assert.equal(omni.amountMicros, 180_000);
  assert.equal(omni.chargeCredits, 4);
  const h3 = developmentPrice(betaPolicy(), { modelId: 'minimax-h3', resolution: '768p', outputDurationMs: 4000 });
  assert.equal(h3.amountMicros, 180_000);
  assert.equal(h3.chargeCredits, 4);
  const grok = developmentPrice(betaPolicy(), { modelId: 'grok-imagine-lite', resolution: '480p', outputDurationMs: 6000 });
  assert.equal(grok.amountMicros, 72_000);
  assert.equal(grok.chargeCredits, 2);
  const grok720 = developmentPrice(betaPolicy(), { modelId: 'grok-imagine-lite', resolution: '720p', outputDurationMs: 6000 });
  assert.equal(grok720.amountMicros, 135_000);
  assert.equal(grok720.chargeCredits, 4);
});

test('the video input contract accepts current Grok 6s 720p and legacy Gemini Omni 4s / H3 / Grok 480p only', () => {
  assert.ok(cloudJobInputSchema.safeParse(input).success);
  assert.ok(cloudJobInputSchema.safeParse(legacyH3Input).success);
  assert.ok(cloudJobInputSchema.safeParse(legacyGrokInput).success);
  assert.ok(cloudJobInputSchema.safeParse(grok720Input).success);
  for (const bad of [
    { ...input, durationSeconds: 6 },
    { ...input, resolution: '768p' },
    { ...legacyH3Input, durationSeconds: 6 },
    { ...legacyH3Input, resolution: '720p' },
    { ...legacyGrokInput, durationSeconds: 4 },
    { ...legacyGrokInput, resolution: '768p' },
    { ...input, images: [] },
    { ...input, images: [input.images[0], input.images[0]] },
    { ...input, prompt: 'free text' },
    { ...input, preset: 'other' },
  ]) {
    assert.equal(cloudJobInputSchema.safeParse(bad).success, false);
  }
});

test('the plan uses the fixed server prompt and maps current Grok 720p and legacy Gemini Omni (first_frame_url + aspect_ratio auto) / H3 / Grok 480p', async () => {
  const plan = await buildJobPlan(input), task = kieTaskOf(plan.endpointId, plan.payload);
  assert.equal(plan.payload.prompt, QUICK_ANIMATE_PROMPT);
  assert.ok(task);
  assert.equal(task.model, 'google/gemini-omni-flash-1-2');
  assert.equal(task.imageField, 'first_frame_url');
  assert.deepEqual(task.input, { prompt: QUICK_ANIMATE_PROMPT, duration: 4, resolution: '720p', aspect_ratio: 'auto' });
  assert.equal(task.images.length, 1);
  assert.equal(kieTaskOf(plan.endpointId, { ...plan.payload, duration: 6 }), null);
  assert.equal(kieTaskOf(plan.endpointId, { ...plan.payload, resolution: '1080p' }), null);
  assert.equal(kieTaskOf(plan.endpointId, { ...plan.payload, aspect_ratio: '16:9' }), null);

  // Verify kieImagePort sends first_frame_url and aspect_ratio auto on createTask.
  let postedBody: Record<string, unknown> | null = null;
  const mockFetch = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes('file-base64-upload')) {
      return new Response(JSON.stringify({ code: 200, data: { downloadUrl: 'https://tempfile.redpandaai.co/frame.png' } }), { status: 200 });
    }
    postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 200, data: { taskId: 'omni-task-1' } }), { status: 200 });
  }) as typeof fetch;
  const port = kieImagePort({ apiKey: 'test-key', fetch: mockFetch, reencode: async b64 => b64, download: async () => ({ bytes: new Uint8Array(), contentType: 'video/mp4' }) });
  await port.submit({ endpointId: plan.endpointId, payload: plan.payload, options: { startTimeoutSeconds: 30, lifecycleSeconds: 86400 }, signal: new AbortController().signal });
  assert.deepEqual(postedBody, {
    model: 'google/gemini-omni-flash-1-2',
    input: {
      prompt: QUICK_ANIMATE_PROMPT, duration: 4, resolution: '720p', aspect_ratio: 'auto',
      first_frame_url: 'https://tempfile.redpandaai.co/frame.png',
    },
  });

  const h3Plan = await buildJobPlan(legacyH3Input), h3Task = kieTaskOf(h3Plan.endpointId, h3Plan.payload);
  assert.ok(h3Task);
  assert.equal(h3Task.model, 'minimax-h3/image-to-video');
  assert.deepEqual(h3Task.input, { prompt: QUICK_ANIMATE_PROMPT, duration: 4, resolution: '768P' });

  const grokPlan = await buildJobPlan(legacyGrokInput), grokTask = kieTaskOf(grokPlan.endpointId, grokPlan.payload);
  assert.ok(grokTask);
  assert.equal(grokTask.model, 'grok-imagine/image-to-video');
  assert.deepEqual(grokTask.input, { prompt: QUICK_ANIMATE_PROMPT, duration: '6', mode: 'normal', resolution: '480p' });

  const grok720Plan = await buildJobPlan(grok720Input), grok720Task = kieTaskOf(grok720Plan.endpointId, grok720Plan.payload);
  assert.ok(grok720Task);
  assert.equal(grok720Task.model, 'grok-imagine/image-to-video');
  assert.deepEqual(grok720Task.input, { prompt: QUICK_ANIMATE_PROMPT, duration: '6', mode: 'normal', resolution: '720p' });
});

test('video quote is exact 4 credits, records kind and reports trialAvailable', async t => {
  const f = harness(t, MP4), { quote, balance } = await f.quotes.issue('account', grok720Input);
  assert.equal(quote.chargeCredits, 4);
  assert.equal(quote.basis, 'exact');
  assert.equal(typeof balance.trialAvailable, 'number');
  assert.equal(f.store.get('quote', quote.quoteId, (await import('../cloud/quotes.ts')).storedQuoteSchema)?.kind, 'video');
});

test('a video job stores an MP4, skips output moderation and settles 4 credits', async t => {
  const calls: string[] = [], f = harness(t, MP4, calls), { quote } = await f.quotes.issue('account', grok720Input);
  const created = await f.jobs.create('account', { clientAttemptId: 'qa-1', quoteId: quote.quoteId, input: grok720Input });
  assert.equal(getJob(f.store, 'account', created.id).kind, 'video');
  const view = await f.worker.inspect('account', created.id);
  assert.equal(view.state, 'succeeded');
  assert.equal(view.chargedCredits, 4);
  const result = readResult(f.store, created.id)!;
  assert.equal(result.contentType, 'video/mp4');
  assert.deepEqual([...result.bytes], [...MP4]);
  assert.deepEqual(calls, ['input']);
  assert.equal((f.posts[0] as { endpointId: string }).endpointId, 'grok-imagine/image-to-video');
});

test('a video job whose download is not MP4 is not accepted', async t => {
  const f = harness(t, cloudPng), { quote } = await f.quotes.issue('account', grok720Input);
  const created = await f.jobs.create('account', { clientAttemptId: 'qa-2', quoteId: quote.quoteId, input: grok720Input });
  const view = await f.worker.inspect('account', created.id);
  assert.notEqual(view.state, 'succeeded');
  assert.equal(readResult(f.store, created.id), undefined);
});

test('a quote cannot be spent on a different media kind', async t => {
  const f = harness(t, MP4), { quote } = await f.quotes.issue('account', grok720Input);
  const image = { kind: 'image' as const, modelId: 'seedream-5-5' as const, prompt: 'hello image', size: 'fal:1:1:1K',
    quality: 'medium' as const, format: 'png' as const, images: [] };
  await assert.rejects(f.jobs.create('account', { clientAttemptId: 'qa-3', quoteId: quote.quoteId, input: image }), /QUOTE_INVALID/);
});

test('download names an MP4 without a content-type header', async t => {
  const server = http.createServer((_req, res) => { res.removeHeader('content-type'); res.writeHead(200); res.end(MP4); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const downloaded = await downloadGrokImageUrl(`${origin}/out.mp4`, undefined, 5000, { trustedProxyOrigin: origin });
  assert.equal(downloaded.mime, 'video/mp4');
  assert.equal(downloaded.buffer.length, MP4.length);
});
