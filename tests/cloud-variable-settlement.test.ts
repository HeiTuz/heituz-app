import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudQuotes, falCloudPricing, type CloudPricing } from '../cloud/quotes.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';
import { cloudInput, cloudPng } from './_cloudJobsFixture.ts';

/** Seedream is a fixed price, so the token-billed (provisional) quote is made by wrapping the pricing: same charge, basis provisional. */
function fixture(t: test.TestContext, billableUnits: string | null, provisional: boolean) {
  const db = new Database(':memory:'), store = createCloudStore(db), now = () => 1000;
  t.after(() => db.close());
  const wallet = createWallet(store, { compensationTtlMs: 1000, now });
  const fixed = falCloudPricing(buildDevelopmentPolicy(JSON.parse(readFileSync('cloud/config/beta-pricing.json', 'utf8'))));
  const pricing: CloudPricing = provisional
    ? { ...fixed, price: input => { const base = fixed.price(input); return { ...base, chargeCredits: Math.max(2, base.chargeCredits), basis: 'provisional' }; } }
    : fixed;
  const quotes = new CloudQuotes(store, wallet, pricing, now, 100);
  const ref = { endpointId: 'fixture', requestId: 'request', statusUrl: 'https://fixture.invalid/status',
    responseUrl: 'https://fixture.invalid/result', cancelUrl: 'https://fixture.invalid/cancel', urlsDerived: false };
  const port: FalQueuePort = {
    submit: async () => ref,
    status: async () => ({ state: 'COMPLETED' }),
    result: async () => ({ images: [{ url: 'https://fixture.invalid/image' }], billableUnits }),
    download: async () => ({ bytes: cloudPng, contentType: 'image/png' }),
    cancel: async () => ({ code: 'ALREADY_COMPLETED', httpStatus: 200 }),
  };
  const jobs = new CloudJobs(store, wallet, quotes, port, now);
  wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  return { wallet, pricing, quotes, jobs };
}

test('성공 작업은 수집 및 저장 결과 복구에서 실제 청구액을 예약금 이내로 정산하고 고정가를 유지한다', async t => {
  const cases = [
    { provisional: true, billableUnits: '0.01', discounted: true },
    { provisional: true, billableUnits: '5', discounted: false },
    { provisional: true, billableUnits: null, discounted: false },
    { provisional: false, billableUnits: '0.01', discounted: false },
  ] as const;
  for (const path of ['collect', 'stored'] as const) {
    for (const entry of cases) {
      const f = fixture(t, entry.billableUnits, entry.provisional), start = f.wallet.balance('account').available;
      const input = { ...cloudInput, size: '1024x1024' };
      const { quote } = await f.quotes.issue('account', input);
      const job = await f.jobs.create('account', { clientAttemptId: 'attempt', quoteId: quote.quoteId, input });
      assert.equal(job.chargeCredits, quote.chargeCredits);
      assert.equal(f.wallet.balance('account').held, job.chargeCredits);
      if (path === 'stored') {
        const interrupted = new CloudWorker(f.jobs, () => { throw new Error('fixture interruption'); });
        await assert.rejects(interrupted.inspect('account', job.id), /fixture interruption/);
      }
      const settled = await new CloudWorker(f.jobs).inspect('account', job.id);
      const expected = entry.discounted ? f.pricing.actualCredits?.('0.01') : quote.chargeCredits;
      assert.equal(settled.state, 'succeeded');
      assert.equal(settled.chargedCredits, expected, `${path}: ${entry.provisional ? 'provisional' : 'fixed'} ${entry.billableUnits}`);
      assert.ok(settled.chargedCredits !== null);
      if (entry.discounted) assert.ok(settled.chargedCredits < job.chargeCredits);
      assert.equal(f.wallet.balance('account').available, start - settled.chargedCredits);
      assert.equal(f.wallet.balance('account').held, 0);
    }
  }
});
