import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudQuotes, falCloudPricing, type CloudPricing } from '../cloud/quotes.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { readResult } from '../cloud/results.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';
import { cloudInput, cloudPng } from './_cloudJobsFixture.ts';

test('CLD-01 증거 저장 실패는 불완전한 결과를 게시하지 않고 지갑 장애 뒤에도 실청구로 복구한다', async t => {
  const db = new Database(':memory:'), store = createCloudStore(db), now = () => 1000;
  t.after(() => db.close());
  const wallet = createWallet(store, { compensationTtlMs: 1000, now });
  const fixed = falCloudPricing(buildDevelopmentPolicy(JSON.parse(readFileSync('cloud/config/beta-pricing.json', 'utf8'))));
  // A provisional quote (settled by the real charge) is made by wrapping the fixed Seedream price.
  const pricing: CloudPricing = { ...fixed, price: input => { const base = fixed.price(input); return { ...base, chargeCredits: Math.max(2, base.chargeCredits), basis: 'provisional' }; } };
  const quotes = new CloudQuotes(store, wallet, pricing, now, 100);
  const ref = { endpointId: 'fixture', requestId: 'request', statusUrl: 'https://fixture.invalid/status',
    responseUrl: 'https://fixture.invalid/result', cancelUrl: 'https://fixture.invalid/cancel', urlsDerived: false };
  let posts = 0, lookups = 0;
  const port: FalQueuePort = {
    submit: async () => { posts++; return ref; },
    status: async () => { lookups++; return { state: 'COMPLETED' }; },
    result: async () => ({ images: [{ url: 'https://fixture.invalid/image' }], billableUnits: '0.01' }),
    download: async () => ({ bytes: cloudPng, contentType: 'image/png' }),
    cancel: async () => ({ code: 'ALREADY_COMPLETED', httpStatus: 200 }),
  };
  const jobs = new CloudJobs(store, wallet, quotes, port, now);
  wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  const input = { ...cloudInput, size: '1024x1024' };
  const { quote } = await quotes.issue('account', input);
  const job = await jobs.create('account', { clientAttemptId: 'evidence-failure', quoteId: quote.quoteId, input });
  const reserved = quote.chargeCredits, actual = pricing.actualCredits?.('0.01');
  assert.ok(actual !== undefined && actual !== null && actual < reserved);
  db.exec("CREATE TRIGGER fail_evidence BEFORE INSERT ON cloud_records WHEN NEW.scope='fal-result-evidence' BEGIN SELECT RAISE(ABORT,'evidence disk failure'); END");
  await assert.rejects(new CloudWorker(jobs).inspect('account', job.id), /evidence disk failure/);
  assert.equal(readResult(store, job.id), undefined);
  assert.equal(wallet.balance('account').held, reserved);
  db.exec("DROP TRIGGER fail_evidence; CREATE TRIGGER fail_commit BEFORE INSERT ON cloud_records WHEN NEW.scope='wallet-entry' AND json_extract(NEW.value,'$.kind')='commit' BEGIN SELECT RAISE(ABORT,'wallet disk failure'); END");
  await assert.rejects(new CloudWorker(jobs).inspect('account', job.id), /wallet disk failure/);
  assert.deepEqual(readResult(store, job.id)?.bytes, cloudPng);
  db.exec('DROP TRIGGER fail_commit');
  for (let i = 0; i < 2; i++) {
    const settled = await new CloudWorker(jobs).inspect('account', job.id);
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.chargedCredits, actual);
  }
  assert.equal(wallet.balance('account').available, 100 - actual);
  assert.equal(wallet.balance('account').held, 0);
  assert.equal(posts, 1);
  assert.equal(lookups, 2);
});
