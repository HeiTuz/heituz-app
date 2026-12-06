import Database from 'better-sqlite3';
import type test from 'node:test';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudQuotes, type CloudPricing } from '../cloud/quotes.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { FakeFalQueue } from './_fakeFalQueue.ts';
import type { CloudImageInput } from '../shared/cloud/jobs.ts';

export const cloudInput: CloudImageInput = { kind: 'image', modelId: 'seedream-5-5', prompt: 'fixture image',
  size: 'fal:1:1:1K', quality: 'medium', format: 'png', images: [] };
export const cloudPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
export async function cloudJobsFixture(t: test.TestContext, path = ':memory:') {
  let time = 1000;
  const db = new Database(path), store = createCloudStore(db);
  const queue = await FakeFalQueue.start(cloudPng);
  queue.completeAfter = 0;
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86400_000, now: () => time });
  const pricing: CloudPricing = { version: 'fixture-v1', price: () => ({ chargeCredits: 7, basis: 'exact' }) };
  const quotes = new CloudQuotes(store, wallet, pricing, () => time, 100);
  const port = queue.port();
  const jobs = new CloudJobs(store, wallet, quotes, port, () => time);
  const worker = new CloudWorker(jobs);
  wallet.grantBeta('account', 100, 2000, 'beta', 'operator');
  t.after(async () => { await queue.close(); if (db.open) db.close(); });
  async function submit(clientAttemptId = 'attempt-1', input = cloudInput) {
    const { quote } = await quotes.issue('account', input);
    return jobs.create('account', { clientAttemptId, quoteId: quote.quoteId, input });
  }
  return { db, store, queue, wallet, quotes, pricing, port, jobs, worker, submit,
    now: () => time, at(value: number) { time = value; } };
}
