import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { grantDailyFree } from '../cloud/dailyFree.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { startCloud } from '../cloud/main.ts';
import { CloudQuotes, type CloudPricing } from '../cloud/quotes.ts';
import { readResult } from '../cloud/results.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import {
  HEITUZ_SOFTWARE,
  TRAINED_ALGORITHMIC_MEDIA,
  applyResultPostProcess,
  readAiMetadata,
  shouldApplyWatermark,
} from '../cloud/watermark.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { hasGenerationMetadata } from '../mobile/app/generationMetadata.ts';
import { cloudInput, cloudPng } from './_cloudJobsFixture.ts';
import { FakeFalQueue } from './_fakeFalQueue.ts';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function makeSolidImage(format: 'png' | 'jpeg', rgb: { r: number; g: number; b: number }, width = 200, height = 200) {
  const base = sharp({ create: { width, height, channels: 3, background: rgb } });
  return new Uint8Array(await (format === 'png' ? base.png() : base.jpeg({ quality: 95 })).toBuffer());
}

async function cornerMaxDiff(beforeBytes: Uint8Array, afterBytes: Uint8Array, region: 'top-left' | 'bottom-right') {
  const [a, b] = await Promise.all([
    sharp(beforeBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(afterBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  assert.equal(a.info.width, b.info.width);
  assert.equal(a.info.height, b.info.height);
  const { width, height } = a.info;
  const x0 = region === 'top-left' ? 0 : Math.floor(width * 0.7);
  const x1 = region === 'top-left' ? Math.floor(width * 0.3) : width;
  const y0 = region === 'top-left' ? 0 : Math.floor(height * 0.7);
  const y1 = region === 'top-left' ? Math.floor(height * 0.3) : height;
  let maxDiff = 0;
  let changed = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 4;
      const diff = Math.max(
        Math.abs(a.data[idx]! - b.data[idx]!),
        Math.abs(a.data[idx + 1]! - b.data[idx + 1]!),
        Math.abs(a.data[idx + 2]! - b.data[idx + 2]!),
      );
      if (diff > 0) changed += 1;
      if (diff > maxDiff) maxDiff = diff;
    }
  }
  return { maxDiff, changed };
}

async function rawRgba(bytes: Uint8Array) {
  return sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

test('shouldApplyWatermark evaluates all 4 combinations of settledWithTrial and activeSubscriber', () => {
  assert.equal(shouldApplyWatermark({ settledWithTrial: true, activeSubscriber: false }), true);
  assert.equal(shouldApplyWatermark({ settledWithTrial: true, activeSubscriber: true }), false);
  assert.equal(shouldApplyWatermark({ settledWithTrial: false, activeSubscriber: false }), false);
  assert.equal(shouldApplyWatermark({ settledWithTrial: false, activeSubscriber: true }), false);
});

for (const format of ['png', 'jpeg'] as const) {
  for (const tone of [
    { name: 'light', rgb: { r: 255, g: 255, b: 255 } },
    { name: 'dark', rgb: { r: 0, g: 0, b: 0 } },
  ] as const) {
    test(`${format.toUpperCase()} (${tone.name}): watermark=true composites bottom-right Bunny mark, preserves top-left, embeds AI metadata`, async () => {
      const src = await makeSolidImage(format, tone.rgb);
      const out = await applyResultPostProcess(src, `image/${format}`, { watermark: true });

      assert.equal(out.watermarked, true);
      assert.equal(out.aiMetadataEmbedded, true);
      assert.equal(out.contentType, `image/${format}`);
      assert.equal(out.size, out.bytes.byteLength);
      assert.equal(out.sha256, sha256Hex(out.bytes));

      const topLeft = await cornerMaxDiff(src, out.bytes, 'top-left');
      const bottomRight = await cornerMaxDiff(src, out.bytes, 'bottom-right');
      assert.ok(topLeft.maxDiff <= (format === 'png' ? 0 : 2), `unexpected top-left delta: ${topLeft.maxDiff}`);
      assert.ok(bottomRight.changed > 20 && bottomRight.maxDiff >= 20,
        `expected visible watermark on ${tone.name} ${format}, got changed=${bottomRight.changed} maxDiff=${bottomRight.maxDiff}`);

      const ai = readAiMetadata(out.bytes, out.contentType);
      assert.equal(ai.format, format);
      assert.equal(ai.hasXmp, true);
      assert.equal(ai.digitalSourceType, TRAINED_ALGORITHMIC_MEDIA);
      assert.equal(ai.software, HEITUZ_SOFTWARE);
      assert.equal(ai.isAiGenerated, true);
      assert.equal(hasGenerationMetadata(out.bytes, format), true);

      const sharpMeta = await sharp(out.bytes).metadata();
      assert.ok(sharpMeta.xmpAsString?.includes(TRAINED_ALGORITHMIC_MEDIA));
      assert.ok(sharpMeta.exif);
    });

    test(`${format.toUpperCase()} (${tone.name}): watermark=false keeps pixels bit-identical while embedding AI metadata`, async () => {
      const src = await makeSolidImage(format, tone.rgb);
      const out = await applyResultPostProcess(src, `image/${format}`, { watermark: false });

      assert.equal(out.watermarked, false);
      assert.equal(out.aiMetadataEmbedded, true);
      assert.equal(out.size, out.bytes.byteLength);
      assert.equal(out.sha256, sha256Hex(out.bytes));

      const [beforePixels, afterPixels] = await Promise.all([rawRgba(src), rawRgba(out.bytes)]);
      assert.deepEqual(afterPixels.data, beforePixels.data);

      const ai = readAiMetadata(out.bytes, out.contentType);
      assert.equal(ai.format, format);
      assert.equal(ai.hasXmp, true);
      assert.equal(ai.digitalSourceType, TRAINED_ALGORITHMIC_MEDIA);
      assert.equal(ai.software, HEITUZ_SOFTWARE);
      assert.equal(ai.isAiGenerated, true);
      assert.equal(hasGenerationMetadata(out.bytes, format), true);
    });
  }

  test(`${format.toUpperCase()}: AI metadata survives re-encoding through sharp pipeline`, async () => {
    const src = await makeSolidImage(format, { r: 90, g: 120, b: 180 });
    const first = await applyResultPostProcess(src, `image/${format}`, { watermark: false });
    assert.equal(readAiMetadata(first.bytes, first.contentType).isAiGenerated, true);

    const second = await applyResultPostProcess(first.bytes, first.contentType, { watermark: true });
    const ai = readAiMetadata(second.bytes, second.contentType);
    assert.equal(ai.isAiGenerated, true);
    assert.equal(ai.digitalSourceType, TRAINED_ALGORITHMIC_MEDIA);
    assert.equal(ai.software, HEITUZ_SOFTWARE);
    assert.equal(hasGenerationMetadata(second.bytes, format), true);
  });
}

test('applyResultPostProcess handles custom markSvgPath, non-square/tiny images, and synthetic fixture passthrough', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-wm-svg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const customSvg = join(dir, 'mark.svg');
  writeFileSync(customSvg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="currentColor"><rect width="10" height="10"/></svg>');

  const rect = await makeSolidImage('png', { r: 20, g: 20, b: 20 }, 160, 320);
  const rectOut = await applyResultPostProcess(rect, 'image/png', { watermark: true, markSvgPath: customSvg });
  assert.equal(rectOut.watermarked, true);
  assert.ok((await cornerMaxDiff(rect, rectOut.bytes, 'bottom-right')).maxDiff >= 100);

  const tiny = await makeSolidImage('png', { r: 0, g: 0, b: 0 }, 4, 4);
  const tinyOut = await applyResultPostProcess(tiny, 'image/png', { watermark: true, markSvgPath: customSvg });
  assert.equal(tinyOut.watermarked, true);
  assert.equal(readAiMetadata(tinyOut.bytes, 'image/png').isAiGenerated, true);

  const syntheticOut = await applyResultPostProcess(cloudPng, 'image/png', { watermark: true });
  assert.equal(syntheticOut.watermarked, false);
  assert.equal(syntheticOut.aiMetadataEmbedded, false);
  assert.deepEqual(Buffer.from(syntheticOut.bytes), cloudPng);
  assert.equal(syntheticOut.sha256, sha256Hex(cloudPng));

  const nonImg = Buffer.from('not an image');
  const nonImgOut = await applyResultPostProcess(nonImg, 'text/plain', { watermark: true });
  assert.equal(nonImgOut.watermarked, false);
  assert.deepEqual(Buffer.from(nonImgOut.bytes), nonImg);
  assert.equal(readAiMetadata(nonImg).isAiGenerated, false);
});

async function workerTestEnv(t: test.TestContext, sourceBytes: Uint8Array, subscribers: ReadonlySet<string>) {
  const nowMs = Date.parse('2026-11-29T12:00:00+09:00');
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = createCloudStore(db);
  const queue = await FakeFalQueue.start(Buffer.from(sourceBytes));
  queue.completeAfter = 0;
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => nowMs });
  const pricing: CloudPricing = { version: 'wm-v1', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const quotes = new CloudQuotes(store, wallet, pricing, () => nowMs, 60_000);
  const jobs = new CloudJobs(store, wallet, quotes, queue.port(), () => nowMs);
  const worker = new CloudWorker(jobs, undefined, { isActiveSubscriber: id => subscribers.has(id) });
  return { store, wallet, quotes, jobs, worker, nowMs };
}

test('CloudWorker + Wallet + Results marks non-subscriber trial, skips subscriber trial and paid jobs', async t => {
  const srcPng = await makeSolidImage('png', { r: 245, g: 245, b: 245 });
  const env = await workerTestEnv(t, srcPng, new Set(['acct-sub']));

  // 1) Non-subscriber settled with trial (daily free) -> watermarked: true
  grantDailyFree(env.store, env.wallet, 'acct-free', { now: () => env.nowMs });
  const qFree = await env.quotes.issue('acct-free', cloudInput);
  const jFree = await env.jobs.create('acct-free', { clientAttemptId: 'free-1', quoteId: qFree.quote.quoteId, input: cloudInput });
  assert.equal((await env.worker.inspect('acct-free', jFree.id)).state, 'succeeded');
  const freeRes = readResult(env.store, jFree.id);
  assert.ok(freeRes);
  assert.equal(freeRes.watermarked, true);
  assert.equal(freeRes.size, freeRes.bytes.byteLength);
  assert.equal(freeRes.hash, sha256Hex(freeRes.bytes));
  assert.ok((await cornerMaxDiff(srcPng, freeRes.bytes, 'bottom-right')).maxDiff >= 20);
  assert.equal((await cornerMaxDiff(srcPng, freeRes.bytes, 'top-left')).maxDiff, 0);
  assert.equal(readAiMetadata(freeRes.bytes, freeRes.contentType).isAiGenerated, true);

  // 2) Active subscriber settled with trial -> watermarked: false, pixels unmodified, AI metadata present
  grantDailyFree(env.store, env.wallet, 'acct-sub', { now: () => env.nowMs });
  const qSub = await env.quotes.issue('acct-sub', cloudInput);
  const jSub = await env.jobs.create('acct-sub', { clientAttemptId: 'sub-1', quoteId: qSub.quote.quoteId, input: cloudInput });
  assert.equal((await env.worker.inspect('acct-sub', jSub.id)).state, 'succeeded');
  const subRes = readResult(env.store, jSub.id);
  assert.ok(subRes);
  assert.equal(subRes.watermarked, false);
  assert.deepEqual((await rawRgba(subRes.bytes)).data, (await rawRgba(srcPng)).data);
  assert.equal(readAiMetadata(subRes.bytes, subRes.contentType).isAiGenerated, true);

  // 3) Paid (addon and plan_cycle) jobs for non-subscriber -> watermarked: false, pixels unmodified, AI metadata present
  env.wallet.grant({ accountId: 'acct-addon', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: env.nowMs + 86400_000, idempotencyKey: 'add-1' });
  const qAddon = await env.quotes.issue('acct-addon', cloudInput);
  const jAddon = await env.jobs.create('acct-addon', { clientAttemptId: 'addon-1', quoteId: qAddon.quote.quoteId, input: cloudInput });
  assert.equal((await env.worker.inspect('acct-addon', jAddon.id)).state, 'succeeded');
  const addonRes = readResult(env.store, jAddon.id);
  assert.ok(addonRes);
  assert.equal(addonRes.watermarked, false);
  assert.deepEqual((await rawRgba(addonRes.bytes)).data, (await rawRgba(srcPng)).data);
  assert.equal(readAiMetadata(addonRes.bytes, addonRes.contentType).isAiGenerated, true);

  env.wallet.grant({ accountId: 'acct-plan', source: 'plan_cycle', reason: 'plan:basic', operatorId: null, amount: 20, expiresAt: env.nowMs + 86400_000, idempotencyKey: 'plan-1' });
  const qPlan = await env.quotes.issue('acct-plan', cloudInput);
  const jPlan = await env.jobs.create('acct-plan', { clientAttemptId: 'plan-1', quoteId: qPlan.quote.quoteId, input: cloudInput });
  assert.equal((await env.worker.inspect('acct-plan', jPlan.id)).state, 'succeeded');
  const planRes = readResult(env.store, jPlan.id);
  assert.ok(planRes);
  assert.equal(planRes.watermarked, false);
  assert.deepEqual((await rawRgba(planRes.bytes)).data, (await rawRgba(srcPng)).data);
  assert.equal(readAiMetadata(planRes.bytes, planRes.contentType).isAiGenerated, true);
});

test('Mixed trial+addon non-subscriber job applies watermark, while skipTrial paid job does not', async t => {
  const srcJpeg = await makeSolidImage('jpeg', { r: 25, g: 25, b: 25 });
  const env = await workerTestEnv(t, srcJpeg, new Set());
  const port = env.jobs.port;
  port.download = async () => ({ bytes: srcJpeg, contentType: 'image/jpeg' });

  grantDailyFree(env.store, env.wallet, 'acct-mix', { dailyCredits: 4, now: () => env.nowMs });
  env.wallet.grant({ accountId: 'acct-mix', source: 'addon', reason: 'pack', operatorId: null, amount: 20, expiresAt: env.nowMs + 86400_000, idempotencyKey: 'mix-addon' });

  const qSkip = await env.quotes.issue('acct-mix', cloudInput);
  const jSkip = await env.jobs.create('acct-mix', { clientAttemptId: 'skip-trial', quoteId: qSkip.quote.quoteId, input: cloudInput, skipTrial: true });
  await env.worker.inspect('acct-mix', jSkip.id);
  const skipRes = readResult(env.store, jSkip.id);
  assert.equal(skipRes?.watermarked, false);
  assert.deepEqual((await rawRgba(skipRes!.bytes)).data, (await rawRgba(srcJpeg)).data);
  assert.equal(readAiMetadata(skipRes!.bytes, skipRes!.contentType).isAiGenerated, true);

  const qMix = await env.quotes.issue('acct-mix', cloudInput);
  const jMix = await env.jobs.create('acct-mix', { clientAttemptId: 'mix-trial', quoteId: qMix.quote.quoteId, input: cloudInput });
  await env.worker.inspect('acct-mix', jMix.id);
  const mixRes = readResult(env.store, jMix.id);
  assert.equal(mixRes?.watermarked, true);
  assert.ok((await cornerMaxDiff(srcJpeg, mixRes!.bytes, 'bottom-right')).maxDiff >= 20);
  assert.equal(readAiMetadata(mixRes!.bytes, mixRes!.contentType).isAiGenerated, true);
});

test('startCloud wires applyResultPostProcess by default end-to-end over HTTP', async t => {
  const srcPng = await makeSolidImage('png', { r: 10, g: 10, b: 10 });
  const nowMs = Date.parse('2026-11-29T12:00:00+09:00');
  const queue = await FakeFalQueue.start(Buffer.from(srcPng));
  queue.completeAfter = 0;
  const pricing: CloudPricing = { version: 'http-wm-v1', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const cloud = await startCloud(
    { IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fixture', IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: '0' },
    { falPort: queue.port(), pricing, now: () => nowMs },
  );
  t.after(() => cloud.close());
  const token = 'wm-tok';
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'), { accountId: 'acct-http', expiresAt: nowMs + 86400_000 });
  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const call = (path: string, method = 'GET', body?: unknown) => fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  assert.equal((await call('/v1/wallet/daily-free', 'POST')).status, 200);
  const { quote } = await (await call('/v1/quotes', 'POST', cloudInput)).json();
  const job = await (await call('/v1/jobs', 'POST', { clientAttemptId: 'http-wm-1', quoteId: quote.quoteId, input: cloudInput })).json();
  assert.equal((await (await call(`/v1/jobs/${job.id}/reconcile`, 'POST', {})).json()).state, 'succeeded');

  const httpBytes = Buffer.from(await (await call(`/v1/jobs/${job.id}/result`)).arrayBuffer());
  const stored = readResult(cloud.store, job.id);
  assert.equal(stored?.watermarked, true);
  assert.deepEqual(httpBytes, stored?.bytes);
  assert.equal(readAiMetadata(httpBytes, 'image/png').isAiGenerated, true);
  assert.ok((await cornerMaxDiff(srcPng, httpBytes, 'bottom-right')).maxDiff >= 100);
});
