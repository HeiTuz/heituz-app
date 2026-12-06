import Database from 'better-sqlite3';
import { createCreditStore } from '../lib/credits/store.ts';
import { createMockCreditService } from '../lib/credits/service.ts';
import { createDbKieTaskStore } from '../lib/kie/dbTaskStore.ts';
import { createKieClient } from '../lib/kie/client.ts';
import type { KieImageInput } from '../lib/kie/schema.ts';
import type { CreditJob, InternalMapping, ProviderEvidence, FixturePricing, MockCreditProvider } from '../lib/credits/types.ts';
export const input = { modelId: 'fixture-image', prompt: 'Synthetic fixture, no real generation', options: { aspectRatio: '1:1', resolution: '1K' } };
export const pricing: FixturePricing = { fixtureOnly: true, version: 'TEST-NOT-A-SALES-PRICE',
  rates: { 'fixture-image': { '["1:1","1K",null]': 7 } } };
export const mapping: InternalMapping = { providerId: 'kie', providerModelId: 'gpt-image-2-text-to-image',
  mappingVersion: 'fixture-mapping-v1', providerCost: { currency: 'USD', amountMicros: 987654 } };
export function creditFixture(path: string) {
  const db = new Database(path);
  db.pragma('journal_mode = WAL'); db.exec('CREATE TABLE IF NOT EXISTS _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const store = createCreditStore(db), receiptStore = createDbKieTaskStore(db);
  let creates = 0, queries = 0, throws = false, remote: 'accepted' | 'success' | 'failed' = 'accepted', time = 1_000;
  const client = createKieClient({ apiKey: 'synthetic-mock-only', store: receiptStore,
    fetch: async (url, init) => {
      if (init?.method === 'POST') {
        creates++; if (throws) throw Error('SYNTHETIC_UNKNOWN');
        return Response.json({ code: 200, data: { taskId: `fixture-task-${creates}` } });
      }
      queries++; if (!String(url).includes('recordInfo')) throw Error('UNEXPECTED_MOCK_PATH');
      return Response.json({ code: 200, data: { taskId: 'fixture-task-1', state: remote === 'accepted' ? 'waiting' : remote === 'failed' ? 'fail' : 'success',
        resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/synthetic.png'] }), failCode: 'SYNTHETIC_FAILURE' } });
    } });
  async function inspect(job: CreditJob): Promise<ProviderEvidence> {
    const stored = await receiptStore.read(job.requestId);
    if (!stored?.taskId) return { binding: job.binding, state: 'unknown', charge: 'unknown' };
    const receipt = await client.resume(job.requestId);
    return { binding: { ...job.binding, taskId: receipt.taskId! },
      state: receipt.status === 'success' ? 'success' : receipt.status === 'failed' ? 'failed' : 'accepted',
      charge: receipt.status === 'success' ? 'charged' : receipt.status === 'failed' ? 'not-charged' : 'unknown' };
  }
  const provider: MockCreditProvider = { mockOnly: true, inspect, submit: async job => {
    const providerInput = { prompt: job.input.prompt, aspect_ratio: job.input.options.aspectRatio,
      resolution: job.input.options.resolution, ...(job.input.options.background ? { background: job.input.options.background } : {}) } as KieImageInput;
    const receipt = await client.submit(job.requestId, providerInput);
    return { binding: { ...job.binding, taskId: receipt.taskId! }, state: 'accepted', charge: 'unknown' };
  } };
  const mappings = { 'fixture-image': structuredClone(mapping) }, providers: Record<string, MockCreditProvider> = { kie: provider };
  const service = () => createMockCreditService({ store, pricing: structuredClone(pricing), mappings, providers, now: () => time, quoteTtlMs: 100 });
  if (!store.wallet('fixture-account')) store.putWallet('fixture-account', { available: 30, held: 0, spent: 0 });
  return { db, store, service, receiptStore, mappings, providers, provider,
    counters: () => ({ creates, queries }), advance: () => { time += 1_000; },
    unknown: () => { throws = true; }, remote: (state: typeof remote) => { remote = state; } };
}
export type CreditFixture = ReturnType<typeof creditFixture>;
