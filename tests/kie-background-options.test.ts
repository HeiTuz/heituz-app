import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { executionTestProcess } from './_executionTestProcess.ts';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { imageRequestOptions } from '../ui/src/lib/imageOptionSupport.ts';
import { KIE_MODEL, kieImagePayload } from '../lib/kie/schema.ts';
import { kieSizeOptions, kieSizeValue, isKieSize } from '../lib/kie/options.ts';
import { createKieClient } from '../lib/kie/client.ts';
import type { KieReceipt, KieTaskStore } from '../lib/kie/taskStore.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';
if (executionTestProcess(import.meta.url)) {
  const root = await mkdtemp(join(tmpdir(), 'imggen2-kie-background-'));
  Object.assign(process.env, { IMGGEN2_CONFIG_DIR: root, IMGGEN2_DB_PATH: join(root, 'test.db'), DOTENV_CONFIG_PATH: join(root, 'empty.env'), IMGGEN2_LOG_LEVEL: 'silent' });
  await writeFile(join(root, 'config.json'), '{}'); await writeFile(join(root, 'empty.env'), '');
  test.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const { resolveProviderOptions } = await import('../lib/providerOptions.ts');
  const ctx = { kieApiKey: 'synthetic-fixture-only' } as RuntimeContext;
  const backgrounds = ['auto', 'opaque', 'transparent'] as const;
  const ratios = ['auto','1:1','3:2','2:3','4:3','3:4','5:4','4:5','16:9','9:16','2:1','1:2','3:1','1:3','21:9','9:21'];
  test('48 documented 1K background combinations map UI/defaults/metadata → server → network-free mock payload', () => withJobTrackingUi(async f => {
    const receipts = new Map<string, KieReceipt>(), payloads: unknown[] = [];
    const store: KieTaskStore = { read: async id => receipts.get(id) ?? null,
      reserve: async receipt => { receipts.set(receipt.requestId, receipt); return true; },
      write: async receipt => { receipts.set(receipt.requestId, receipt); } };
    const client = createKieClient({ apiKey: 'synthetic-fixture-only', store, fetch: async (url, init) => {
      assert.equal(String(url), 'https://api.kie.ai/api/v1/jobs/createTask');
      payloads.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ code: 200, data: { taskId: 'mapping-only' } }));
    } });
    for (const ratio of ratios) for (const background of backgrounds) {
      const size = `kie:${ratio}:1K:${background}`;
      const ui = imageRequestOptions('kie', KIE_MODEL, { size });
      const server = resolveProviderOptions(ctx, { provider: ui.provider, rawModel: ui.model, rawSize: ui.size });
      assert.equal(server.error, undefined); const options = kieSizeOptions(server.size!); assert.ok(options);
      await client.submit(`mapping-${payloads.length}`, { prompt: 'Request mapping only', ...options });
      assert.deepEqual(payloads.at(-1), { model: 'gpt-image-2-text-to-image', input: {
        prompt: 'Request mapping only', aspect_ratio: ratio, resolution: '1K', background } });
      assert.equal(f.runtime.isSizePreset(size), true); assert.deepEqual(f.runtime.parseMetadataSize(size), { preset: size });
      f.runtime.useAppStore.getState().setSizePreset(size as import('../ui/src/types.ts').SizePreset);
      assert.equal(f.runtime.loadGenerationDefaults().sizePreset, size);
    }
    assert.equal(payloads.length, 48); assert.equal(f.requests.length, 0);
  }));
  test('96 non-1K background combinations and undocumented values reject before transport', () => {
    for (const resolution of ['2K', '4K'] as const) for (const ratio of ratios) for (const background of backgrounds) {
      const size = `kie:${ratio}:${resolution}:${background}`;
      assert.equal(kieSizeOptions(size), null); assert.equal(isKieSize(size), false);
      const server = resolveProviderOptions(ctx, { provider: 'kie', rawModel: KIE_MODEL, rawSize: size });
      assert.equal(server.code, 'KIE_SIZE_INVALID'); assert.equal(server.status, 400);
      assert.throws(() => kieImagePayload({ prompt: 'Do not generate', aspect_ratio: ratio, resolution, background }));
      assert.throws(() => kieSizeValue('1:1', resolution, background));
    }
    for (const size of ['kie:1:1:1K:white','kie:1:1:1K:TRANSPARENT','kie:1:1:1K:transparent:extra']) assert.equal(kieSizeOptions(size), null);
  });
  test('omission differs from explicit auto and background never leaks to another provider/model', () => withJobTrackingUi(async f => {
    const base = kieSizeOptions('kie:16:9:1K')!;
    assert.equal(Object.hasOwn(base, 'background'), false);
    assert.equal(Object.hasOwn(kieImagePayload({ prompt: 'Mapping', ...base }).input, 'background'), false);
    assert.equal(kieSizeOptions('kie:16:9:1K:auto')?.background, 'auto');
    const store = f.runtime.useAppStore;
    store.setState({ provider: 'kie', imageModel: KIE_MODEL });
    store.getState().setSizePreset('kie:16:9:1K:transparent');
    store.getState().setImageModel('gpt-5.4');
    assert.notEqual(store.getState().provider, 'kie'); assert.equal(store.getState().getResolvedSize(), '1024x1024');
    for (const provider of ['api','oauth','gemini-api'] as const) {
      const request = imageRequestOptions(provider, undefined, { size: 'kie:16:9:1K:transparent' });
      assert.equal(Object.hasOwn(request, 'size'), false); assert.equal(Object.hasOwn(request, 'background'), false);
    }
    store.getState().setProvider('kie'); store.getState().setSizePreset('kie:16:9:1K:opaque');
    store.getState().setProvider('api'); assert.equal(store.getState().sizePreset, '1024x1024');
    assert.equal(f.requests.length, 0);
  }));
}
