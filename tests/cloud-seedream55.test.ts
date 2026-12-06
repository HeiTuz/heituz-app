import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudInputFromFal } from '../lib/cloud/falInput.ts';
import { falCloudPricing, imageRequest } from '../cloud/quotes.ts';
import { falReservationCredits } from '../lib/credits/falPriceCatalog.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { cloudImageInputSchema, type CloudImageInput } from '../shared/cloud/jobs.ts';
import { cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';

const betaPolicy = buildDevelopmentPolicy({ plans: [{ id: 'beta', grossPriceKrw: 165_000, baseCredits: 10_000, bonusCredits: 0 }] });
const b64 = cloudPng.toString('base64');
const input = (size: string, refs: number): CloudImageInput => ({ kind: 'image', modelId: 'seedream-5-5', prompt: 'seedream fixture',
  size, quality: 'medium', format: 'png', images: Array.from({ length: refs }, () => ({ b64 })) });

test('seedream 5.5 payloads are restored to the same cloud input', async () => {
  for (const tier of ['1K', '1.5K', '2K']) for (const ratio of ['1:1', '9:16', '4:1', '16:1']) for (const refs of [0, 2]) {
    const original = input(`fal:${ratio}:${tier}`, refs), plan = await imageRequest(original);
    assert.equal(plan.endpointId, `bytedance/seedream/v5.5/${refs ? 'edit' : 'text-to-image'}`);
    const restored = cloudInputFromFal(plan.endpointId, plan.payload);
    assert.equal(restored.modelId, 'seedream-5-5');
    assert.equal(restored.size, original.size);
    assert.equal(restored.images.length, refs);
  }
});

test('server price follows the app reservation and grows with every reference', () => {
  const pricing = falCloudPricing(buildDevelopmentPolicy());
  const measured = [0, 1, 2].map(refs => pricing.price(input('fal:1:1:1K', refs)));
  assert.deepEqual(measured.map(p => p.chargeCredits), [8, 11, 14]); // 2026-11-19 dev-build quotes
  assert.ok(measured.every(p => p.basis === 'exact'));
  for (const policy of [buildDevelopmentPolicy(), betaPolicy]) {
    const priced = falCloudPricing(policy);
    for (const tier of ['1K', '1.5K', '2K']) {
      let previous = 0;
      for (let refs = 0; refs <= 10; refs++) {
        const request = input(`fal:1:1:${tier}`, refs), { chargeCredits } = priced.price(request);
        assert.equal(chargeCredits, falReservationCredits(policy, { model: 'seedream-5-5', size: request.size, quality: request.quality,
          inputImages: refs, promptChars: request.prompt.length }));
        assert.ok(chargeCredits > previous);
        previous = chargeCredits;
      }
    }
  }
});

test('more than ten references are rejected by the cloud schema', () => {
  assert.equal(cloudImageInputSchema.safeParse(input('fal:1:1:1K', 10)).success, true);
  assert.equal(cloudImageInputSchema.safeParse(input('fal:1:1:1K', 11)).success, false);
});

test('ten maximum-size references with a long prompt fit the server request body limit', async () => {
  const images = Array.from({ length: 10 }, () => ({ b64: 'A'.repeat(1_000_000) }));
  await imageRequest({ ...input('fal:1:1:1K', 0), prompt: 'p'.repeat(5000), images });
});

test('eleven references end as a failed FalError, not a schema error', () => {
  const payload = { prompt: 'x', output_format: 'png', image_size: { width: 1024, height: 1024 }, image_urls: Array.from({ length: 11 }, () => `data:image/png;base64,${b64}`) };
  assert.throws(() => cloudInputFromFal('bytedance/seedream/v5.5/edit', payload), (e: any) => e.name === 'FalError' && e.outcome === 'failed');
});

test('seedream 5.5 job with two references reserves 14 and posts to the edit endpoint', async t => {
  const f = await cloudJobsFixture(t);
  f.pricing.price = falCloudPricing(buildDevelopmentPolicy()).price;
  await f.submit('seedream-attempt', input('fal:1:1:1K', 2));
  assert.equal(f.queue.posts.length, 1);
  assert.equal(f.queue.posts[0]!.endpoint, 'bytedance/seedream/v5.5/edit');
  assert.equal((f.queue.posts[0]!.body as { image_urls: unknown[] }).image_urls.length, 2);
  assert.equal(f.wallet.balance('account').held, 14);
});
