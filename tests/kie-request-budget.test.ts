import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createKieClient, KieError } from '../lib/kie/client.ts';
import type { KieReceipt, KieTaskStore } from '../lib/kie/taskStore.ts';
import { executeKieImage } from '../lib/kie/execution.ts';
import type { ImageExecutionRequest } from '../lib/providers/execution/types.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';

/**
 * The KIE request's time budget: it is counted from createTask on, and it still ends a createTask that never answers, which stays a submission in doubt.
 * The time is the subject here, so these use real timers (tens of milliseconds); nothing else waits on a clock. They were pinned through the layer
 * decomposition's executor while that ran on KIE; it runs on fal now, and the budget is KIE's own for the image tasks that stay.
 */
const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#e33' } }).png().toBuffer();

function memoryStore(options: { reserveDelayMs?: number } = {}): KieTaskStore & { rows: Map<string, KieReceipt> } {
  const rows = new Map<string, KieReceipt>();
  return { rows, read: async (id) => structuredClone(rows.get(id) ?? null), write: async (receipt) => { rows.set(receipt.requestId, structuredClone(receipt)); },
    reserve: async (receipt) => {
      // The slow step before createTask: it answers only once a timer of the budget's own length, started after the request began, has gone off.
      if (options.reserveDelayMs) await new Promise<void>((resolve) => AbortSignal.timeout(options.reserveDelayMs!).addEventListener('abort', () => resolve(), { once: true }));
      if (rows.has(receipt.requestId)) return false;
      rows.set(receipt.requestId, structuredClone(receipt));
      return true;
    } };
}
const fakeFetch = (createTask: (init?: RequestInit) => Promise<Response> | Response) => (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/createTask')) return createTask(init);
  if (url.includes('recordInfo')) return Response.json({ code: 200, data: { taskId: 'task-1', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/out.png'] }) } });
  throw new Error(`unexpected call ${url}`);
}) as typeof fetch;
const request = (requestId: string): ImageExecutionRequest => ({ surface: 'classic', provider: 'kie', requestId, signal: new AbortController().signal, prompt: 'a harbour',
  references: [], options: { model: 'gpt-image-2-text-to-image', size: 'kie:1:1:1K' } }) as unknown as ImageExecutionRequest;
const accepted = () => Response.json({ code: 200, data: { taskId: 'task-1' } });

test('the request\'s time budget starts at createTask: a step before it that outlasts the budget does not cost the accepted task its polling', async () => {
  const budget = 200;
  const client = createKieClient({ apiKey: 'fixture-only-key', fetch: fakeFetch(accepted), store: memoryStore({ reserveDelayMs: budget }), downloadImage: async () => png });
  const result = await executeKieImage({ kiePollDelayMs: 0, kieRequestBudgetMs: budget } as RuntimeContext, client, request('budget-1'));
  assert.equal(result.b64, png.toString('base64'));
});

test('the time budget still ends a createTask that never answers, and that stays a submission in doubt', async () => {
  const store = memoryStore();
  const hanging = fakeFetch((init) => new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })));
  const client = createKieClient({ apiKey: 'fixture-only-key', fetch: hanging, store });
  await assert.rejects(executeKieImage({ kiePollDelayMs: 0, kieRequestBudgetMs: 30 } as RuntimeContext, client, request('budget-2')),
    (error: KieError) => error.code === 'KIE_SUBMISSION_UNKNOWN' && error.outcome === undefined);
  assert.equal(store.rows.get('budget-2')!.status, 'unknown');
});
