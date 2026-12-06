import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKieClient, KieError } from '../lib/kie/client.ts';
import { createFileKieTaskStore } from '../lib/kie/taskStore.ts';
import { kieImagePayload } from '../lib/kie/schema.ts';
import { createKieAdapter } from '../lib/providers/adapters/kie.ts';
import { getProviderSurfaceSupport } from '../lib/providers/derive.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'imggen2-kie-mock-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const calls: Array<{ url: string; method: string; headers: Headers }> = [];
  const queue: Array<Response | Error> = [];
  const transport: typeof fetch = async (input, init) => {
    const url = String(input); assert.ok(url.startsWith('https://api.kie.ai/') || url.startsWith('https://fixture.invalid/'));
    calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
    const next = queue.shift(); assert.ok(next, 'Unexpected mock network request');
    if (next instanceof Error) throw next; return next;
  };
  const store = createFileKieTaskStore(root);
  return { root, calls, queue, client: createKieClient({ apiKey: 'fixture-only-key', fetch: transport, store }),
    reopen: () => createKieClient({ apiKey: 'fixture-only-key', fetch: transport, store: createFileKieTaskStore(root) }) };
}
const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const accepted = () => json({ code: 200, data: { taskId: 'fixture-task-1' } });
const success = () => json({ code: 200, data: { taskId: 'fixture-task-1', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/image.png'] }) } });

test('KIE task survives reopen; query and download retries never submit a second task or send CDN a key', async t => {
  const f = await fixture(t); f.queue.push(accepted());
  const adapter = createKieAdapter({} as RuntimeContext, f.client);
  assert.deepEqual(adapter.validateAuth(), { ok: true });
  await adapter.submit('fixture-request', { prompt: 'synthetic image' });
  const reopened = f.reopen();
  const repeat = await reopened.submit('fixture-request', { prompt: 'synthetic image' });
  assert.equal(repeat.taskId, 'fixture-task-1');
  f.queue.push(new Error('fixture status outage')); await assert.rejects(reopened.query('fixture-request'));
  f.queue.push(success()); await reopened.query('fixture-request');
  f.queue.push(new Response('failure', { status: 503 })); await assert.rejects(reopened.download('fixture-request'));
  const pixels = new Uint8Array([1, 2, 3, 4]);
  f.queue.push(new Response(pixels, { headers: { 'content-type': 'image/png' } }));
  assert.deepEqual(await reopened.download('fixture-request'), pixels);
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1);
  assert.ok(f.calls.filter(c => c.url.startsWith('https://fixture.invalid')).every(c => !c.headers.has('Authorization')));
  const files = await readdir(f.root); assert.equal(files.length, 1);
  const receipt = await readFile(join(f.root, files[0]), 'utf8');
  assert.ok(!receipt.includes('fixture-only-key')); assert.ok(!receipt.includes('synthetic image'));
});
test('submission transport unknown remains unknown across reopen and cannot auto resubmit', async t => {
  const f = await fixture(t); f.queue.push(new Error('fixture network lost after submit'));
  await assert.rejects(f.client.submit('unknown', { prompt: 'synthetic' }), error => error instanceof KieError && error.code === 'KIE_SUBMISSION_UNKNOWN');
  await assert.rejects(f.reopen().submit('unknown', { prompt: 'synthetic' }), /KIE_SUBMISSION_UNKNOWN/);
  assert.equal(f.calls.length, 1);
});
test('HTTP 200 body rejection fails and replay cannot submit again', async t => {
  const f = await fixture(t); f.queue.push(json({ code: 401, msg: 'untrusted fixture-only-key echo' }));
  await assert.rejects(f.client.submit('body-error', { prompt: 'synthetic' }), /KIE_SUBMISSION_FAILED/);
  await assert.rejects(f.reopen().submit('body-error', { prompt: 'synthetic' }), /KIE_SUBMISSION_FAILED/);
  assert.equal(f.calls.length, 1);
});
test('HTTP 200 missing task ID is unknown, and changed input cannot replay a reserved request', async t => {
  const f = await fixture(t); f.queue.push(json({ code: 200, data: {} }));
  await assert.rejects(f.client.submit('malformed', { prompt: 'synthetic' }), /KIE_SUBMISSION_UNKNOWN/);
  await assert.rejects(f.reopen().submit('malformed', { prompt: 'different' }), /KIE_REQUEST_CONFLICT/);
  assert.equal(f.calls.length, 1);
});
test('query body errors and mismatched task cannot replace the durable receipt', async t => {
  const f = await fixture(t); f.queue.push(accepted()); await f.client.submit('query', { prompt: 'synthetic' });
  f.queue.push(json({ code: 422 })); await assert.rejects(f.client.query('query'), /KIE_BODY_ERROR/);
  f.queue.push(json({ code: 200, data: { taskId: 'other-task', state: 'success' } }));
  await assert.rejects(f.client.query('query'), /KIE_TASK_MISMATCH/);
  const saved = JSON.parse(await readFile(join(f.root, (await readdir(f.root))[0]), 'utf8'));
  assert.equal(saved.taskId, 'fixture-task-1'); assert.equal(saved.status, 'accepted');
});
test('official GPT Image 2 option restrictions reject before reserving or posting', async t => {
  const f = await fixture(t);
  assert.throws(() => kieImagePayload({ prompt: 'x', aspect_ratio: '5:4', resolution: '2K' }));
  assert.throws(() => kieImagePayload({ prompt: 'x', aspect_ratio: '3:1', resolution: '4K' }));
  assert.throws(() => kieImagePayload({ prompt: 'x', background: 'transparent', resolution: '4K' }));
  await assert.rejects(f.client.submit('invalid', { prompt: '', aspect_ratio: 'unknown' }));
  assert.equal(f.calls.length, 0); assert.deepEqual(await readdir(f.root), []);
  assert.equal(kieImagePayload({ prompt: 'x', resolution: '1K', background: 'transparent' }).model, 'gpt-image-2-text-to-image');
});
test('default KIE adapter is locked and cannot fall back to Codex or create a live request', async () => {
  const adapter = createKieAdapter({} as RuntimeContext);
  assert.equal(adapter.validateAuth().ok, false);
  assert.equal(getProviderSurfaceSupport('kie', 'generate')?.supported, true);
  assert.equal(adapter.listModels()[0].id, 'gpt-image-2-text-to-image');
  assert.throws(() => adapter.submit('unconfigured', { prompt: 'x' }), /KIE_NOT_CONFIGURED/);
  assert.equal(adapter.normalizeError(new KieError('KIE_SUBMISSION_UNKNOWN')).retryable, false);
});
