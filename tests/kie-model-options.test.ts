import test from 'node:test';
import assert from 'node:assert/strict';
import { KIE_MODEL, kieImagePayload } from '../lib/kie/schema.ts';
import { kieSizeOptions, kieSizeValue, isKieSize } from '../lib/kie/options.ts';
import { executionTestProcess } from './_executionTestProcess.ts';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { imageRequestOptions } from '../ui/src/lib/imageOptionSupport.ts';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { summarySize } from '../ui/src/lib/generationSummary.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';

if (executionTestProcess(import.meta.url)) {
  const root = await mkdtemp(join(tmpdir(), 'imggen2-kie-options-'));
  Object.assign(process.env, { IMGGEN2_CONFIG_DIR: root, IMGGEN2_DB_PATH: join(root, 'test.db'),
    DOTENV_CONFIG_PATH: join(root, 'empty.env'), IMGGEN2_LOG_LEVEL: 'silent' });
  await writeFile(join(root, 'config.json'), '{}'); await writeFile(join(root, 'empty.env'), '');
  test.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const { resolveProviderOptions } = await import('../lib/providerOptions.ts');
// Independent expectations transcribed from the official model contract.
const all = ['auto','1:1','3:2','2:3','4:3','3:4','5:4','4:5','16:9','9:16','2:1','1:2','3:1','1:3','21:9','9:21'];
const expected = {
  '1K': all,
  '2K': ['auto','1:1','3:2','2:3','4:3','3:4','16:9','9:16','2:1','1:2','21:9'],
  '4K': ['auto','1:1','3:2','2:3','4:3','3:4','5:4','4:5','16:9','9:16','2:1','1:2','21:9'],
};
const ctx = { kieApiKey: 'not-a-real-key' } as RuntimeContext;
test('all 40 official model combinations pass existing UI → server options → payload mapping without generation', () => withJobTrackingUi(async f => {
  const { isSizePreset, parseMetadataSize, loadGenerationDefaults } = f.runtime;
  let count = 0;
  for (const [resolution, ratios] of Object.entries(expected)) for (const ratio of ratios) {
    const size = `kie:${ratio}:${resolution}`;
    const ui = imageRequestOptions('kie', KIE_MODEL, { size });
    const server = resolveProviderOptions(ctx, { provider: ui.provider, rawModel: ui.model, rawSize: ui.size });
    assert.equal(server.error, undefined);
    const input = kieSizeOptions(server.size!); assert.ok(input);
    assert.deepEqual(kieImagePayload({ prompt: 'Mapping only', ...input }), {
      model: 'gpt-image-2-text-to-image', input: { prompt: 'Mapping only', aspect_ratio: ratio, resolution },
    });
    assert.ok(isSizePreset(size)); assert.deepEqual(parseMetadataSize(size), { preset: size });
    assert.equal(summarySize(size), `${ratio} · ${resolution}`);
    f.runtime.useAppStore.getState().setSizePreset(size as import('../ui/src/types.ts').SizePreset);
    assert.equal(loadGenerationDefaults().sizePreset, size);
    count++;
  }
  assert.equal(count, 40);
  assert.equal(f.requests.length, 0);
}));
test('eight excluded combinations are blocked by server validation and cannot restore as valid options', () => withJobTrackingUi(async f => {
  const { isSizePreset } = f.runtime;
  let blocked = 0;
  for (const [resolution, allowed] of Object.entries(expected)) for (const ratio of all) {
    if (allowed.includes(ratio)) continue;
    const size = `kie:${ratio}:${resolution}`;
    assert.equal(kieSizeOptions(size), null);
    const server = resolveProviderOptions(ctx, { provider: 'kie', rawModel: KIE_MODEL, rawSize: size });
    assert.equal(server.code, 'KIE_SIZE_INVALID'); assert.equal(server.status, 400);
    assert.equal(isSizePreset(size), false);
    assert.throws(() => kieImagePayload({ prompt: 'Do not generate', aspect_ratio: ratio, resolution: resolution as '1K'|'2K'|'4K' }));
    blocked++;
  }
  assert.equal(blocked, 8);
}));
test('legacy square options remain readable and malformed provider settings are rejected', () => {
  assert.deepEqual(kieSizeOptions('2048x2048'), { aspect_ratio: '1:1', resolution: '2K' });
  assert.deepEqual(kieSizeOptions('auto'), { aspect_ratio: 'auto', resolution: '1K' });
  assert.equal(kieSizeValue('21:9', '4K'), 'kie:21:9:4K');
  for (const invalid of ['kie:7:5:1K','kie:auto:8K','kie:1:1:2k','kie:1:1:1K:extra','1536x1024','__proto__','constructor']) {
    assert.equal(isKieSize(invalid), false); assert.equal(kieSizeOptions(invalid), null);
  }
});
test('without a server key valid options still cannot start generation', () => {
  const result = resolveProviderOptions({} as RuntimeContext, { provider: 'kie', rawModel: KIE_MODEL, rawSize: 'kie:16:9:4K' });
  assert.equal(result.code, 'KIE_NOT_CONFIGURED'); assert.equal(result.status, 401);
});

test('KIE size remains encoded through defaults reload and cannot leak to another provider request', () => withJobTrackingUi(async f => {
  const store = f.runtime.useAppStore;
  store.setState({ provider: 'kie', imageModel: KIE_MODEL });
  store.getState().setSizePreset('kie:21:9:4K');
  assert.equal(store.getState().getResolvedSize(), 'kie:21:9:4K');
  assert.equal(f.runtime.loadGenerationDefaults().sizePreset, 'kie:21:9:4K');
  store.getState().setProvider('api');
  assert.equal(store.getState().sizePreset, '1024x1024');
  assert.equal(store.getState().getResolvedSize(), '1024x1024');
  assert.equal(f.requests.length, 0);
}));

}
