import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { executionTestProcess } from './_executionTestProcess.ts';
import { openRouteHarness } from './_executionRouteHarness.ts';
import { imageRequestOptions } from '../ui/src/lib/imageOptionSupport.ts';
import { KIE_MODEL } from '../lib/kie/schema.ts';

const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } });
if (executionTestProcess(import.meta.url)) test('UI options → real generation/job ledger → KIE task query → normal local image/history storage', async () => {
  const harness = await openRouteHarness();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  try {
    let polls = 0;
    await harness.run('classic', { context: { kieApiKey: 'fixture-only-key', kiePollDelayMs: 0 }, upstream(call) {
      if (call.url.endsWith('/createTask')) return json({ taskId: 'fixture-task' });
      if (call.url.includes('/recordInfo?taskId=fixture-task')) return json({ taskId: 'fixture-task', state: ++polls === 1 ? 'generating' : 'success',
        resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/result.png'] }) });
      assert.equal(call.url, 'https://fixture.invalid/result.png');
      assert.equal(call.headers.has('authorization'), false);
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const options = imageRequestOptions('kie', KIE_MODEL, { size: '2048x2048', quality: 'high', webSearchEnabled: true });
      assert.deepEqual(options, { provider: 'kie', model: KIE_MODEL, size: '2048x2048' });
      const response = await f.post({ ...options, prompt: 'A blue square, synthetic fixture', mode: 'direct' });
      assert.equal(response.status, 200, await response.clone().text());
      const result = await response.json(); await f.waitSettled();
      assert.equal(f.calls.filter(c => c.method === 'POST').length, 1);
      assert.equal(polls, 2);
      const submitted = JSON.parse(f.calls[0].body);
      assert.equal(submitted.model, KIE_MODEL);
      assert.equal(submitted.input.resolution, '2K'); assert.equal(submitted.input.aspect_ratio, '1:1');
      assert.ok(submitted.input.prompt.includes('A blue square'));
      assert.equal(result.actualPrompt, submitted.input.prompt);
      const filename = result.filename ?? result.images?.[0]?.filename;
      assert.ok(filename, JSON.stringify(result));
      assert.equal((await sharp(await readFile(join(f.generatedDir, filename))).metadata()).width, 8);
      const meta = JSON.parse(await readFile(join(f.generatedDir, filename + '.json'), 'utf8'));
      assert.equal(meta.actualPrompt, submitted.input.prompt);
      const { listHistoryRows } = await import('../lib/historyList.ts');
      const history = await listHistoryRows(f.generatedDir);
      assert.equal(history.find(item => item.filename === filename)?.actualPrompt, submitted.input.prompt);
      const { listTerminalJobs } = await import('../lib/inflight.ts');
      assert.equal((listTerminalJobs().find(job => job.requestId === f.requestId)?.meta.kie as { taskId: string }).taskId, 'fixture-task');
      const { getDb } = await import('../lib/db.ts');
      const rows = getDb().prepare("SELECT value FROM _meta WHERE key LIKE 'provider.kie.%'").all() as { value: string }[];
      const receipt = JSON.parse(rows.at(-1)!.value);
      assert.equal(receipt.taskId, 'fixture-task'); assert.equal(receipt.status, 'success');
      assert.ok(!rows.some(row => row.value.includes('fixture-only-key')));
      const { createDbKieTaskStore } = await import('../lib/kie/dbTaskStore.ts');
      const { createKieClient } = await import('../lib/kie/client.ts');
      const client = createKieClient({ apiKey: 'fixture-only-key', fetch: globalThis.fetch, store: createDbKieTaskStore() });
      await client.submit(f.requestId, submitted.input);
      assert.equal(f.calls.filter(c => c.method === 'POST').length, 1, 'reopening known task cannot submit again');
    });
    await harness.run('classic', { upstream: () => { throw new Error('Missing key must never call a provider'); } }, async f => {
      const response = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Keep this prompt' });
      assert.equal(response.status, 401); assert.equal((await response.json()).code, 'KIE_NOT_CONFIGURED');
      assert.equal(f.calls.length, 0);
    });
    await verifyUnknown(harness);
    for (const surface of ['node', 'multimode'] as const) await harness.run(surface, { context: { kieApiKey: 'fixture-only-key' }, upstream: () => { throw Error('Unsupported surface cannot call KIE'); } }, async f => {
      const response = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Retain draft', parentNodeId: 'not-loaded', async: true });
      assert.equal(response.status, 400);
      const value = await response.json(); assert.equal(value.code ?? value.error?.code, surface === 'node' ? 'KIE_REF_UNSUPPORTED' : 'KIE_SURFACE_UNSUPPORTED');
      assert.equal(f.calls.length, 0);
    });
    await harness.run('classic', { context: { kieApiKey: 'fixture-only-key' }, upstream: () => { throw Error('Invalid options cannot call KIE'); } }, async f => {
      for (const input of [{ n: 2 }, { size: '1536x1024' }, { model: 'not-a-kie-model' }]) {
        const response = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Retain draft', ...input });
        assert.equal(response.status, 400);
      }
      assert.equal(f.calls.length, 0);
    });
  } finally { await harness.close(); }
});

async function verifyUnknown(harness: Awaited<ReturnType<typeof openRouteHarness>>) {
  await harness.run('classic', { context: { kieApiKey: 'fixture-only-key' }, upstream: () => json({}) }, async f => {
    const response = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Unknown submission fixture', size: '1024x1024' });
    assert.equal(response.status, 500); assert.equal((await response.json()).code, 'KIE_SUBMISSION_UNKNOWN');
    await f.waitSettled();
    const { closeDb } = await import('../lib/db.ts'); closeDb();
    const { createDbKieTaskStore } = await import('../lib/kie/dbTaskStore.ts');
    const store = createDbKieTaskStore();
    assert.equal((await store.read(f.requestId))?.status, 'unknown');
    const { createKieClient } = await import('../lib/kie/client.ts');
    const client = createKieClient({ apiKey: 'fixture-only-key', fetch: globalThis.fetch, store });
    const submitted = JSON.parse(f.calls[0].body);
    await assert.rejects(client.submit(f.requestId, submitted.input), { code: 'KIE_SUBMISSION_UNKNOWN' });
    assert.equal(f.calls.filter(c => c.method === 'POST').length, 1);
  });
}
