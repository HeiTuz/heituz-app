import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, access, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { MpwService } from '../lib/mpw/service.js';
import { buildImggen2MetadataPayload, buildImggen2Xmp, parseImggen2Xmp } from '../lib/imageMetadata.js';
import { createDeveloperMpwService } from '../lib/mpw/dev/bridge.js';

const selection = { engine: 'codex', model: 'fake-default' };
test('OFF preserves input exactly without calling an enhancer', async () => {
  const service = new MpwService({ codex: { enhance() { throw new Error('called'); } } });
  assert.equal(await service.prepare('  original request  ', false, selection), '  original request  ');
});
test('ON selects the engine/model and only returns final text', async () => {
  let received;
  const service = new MpwService({ claude: { async enhance(value) { received = value; return { finalPrompt: 'final only' }; } } });
  assert.equal(await service.prepare('CANARY original', true, { engine: 'claude', model: 'fake-claude' }), 'final only');
  assert.equal(received.model, 'fake-claude');
  assert.equal(received.input, 'CANARY original');
});
test('failure, missing connection/model, and invalid output stop without echoing input', async () => {
  const service = new MpwService({ codex: { async enhance() { throw new Error('CANARY original'); } } });
  await assert.rejects(service.prepare('CANARY original', true, selection), error => error.code === 'MPW_FAILED' && !error.message.includes('CANARY'));
  await assert.rejects(new MpwService().prepare('input', true, selection), { code: 'MPW_DISCONNECTED' });
  await assert.rejects(service.prepare('input', true, { ...selection, model: '' }), { code: 'MPW_MODEL_REQUIRED' });
  const invalid = new MpwService({ codex: { async enhance() { return { finalPrompt: '' }; } } });
  await assert.rejects(invalid.prepare('input', true, selection), { code: 'MPW_FAILED' });
});
test('cancellation rejects late completion', async () => {
  const abort = new AbortController();
  let finish;
  const service = new MpwService({ codex: { enhance() { return new Promise(resolve => { finish = resolve; }); } } });
  const result = service.prepare('input', true, selection, abort.signal);
  abort.abort();
  await assert.rejects(result, { code: 'MPW_CANCELED' });
  finish({ finalPrompt: 'late result' });
});
test('developer adapters use synthetic plugin fixtures and fake runners only; private work is removed', async () => {
  const root = await realpath(await mkdtemp('/tmp/imggen2-mpw-fixture-'));
  const works = [];
  try {
    await mkdir(join(root, 'skills/mpw'), { recursive: true });
    await writeFile(join(root, 'skills/mpw/SKILL.md'), 'SYNTHETIC instruction marker');
    for (const dir of ['.codex-plugin', '.claude-plugin']) {
      await mkdir(join(root, dir));
      await writeFile(join(root, dir, 'plugin.json'), JSON.stringify({ name: 'mpw', version: '3.3.3', license: 'MIT', skills: './skills/' }));
    }
    await writeFile(join(root, 'LICENSE'), 'MIT License\nSynthetic fixture');
    const cli = join(root, 'fake-cli');
    await writeFile(cli, 'synthetic executable never run', { mode: 0o700 });
    const check = plan => {
      works.push(plan.cwd);
      assert.equal(plan.shell, false);
      assert.ok(!plan.args.some(arg => arg.startsWith('model_providers.')));
      assert.ok(plan.args.includes('fake-default'));
      assert.ok(!JSON.stringify(plan.args).includes('CANARY'));
      assert.ok(!plan.stdin.includes('SYNTHETIC instruction marker'));
      assert.equal(plan.env.OPENAI_API_KEY, undefined);
    };
    const service = createDeveloperMpwService({ codex: { cli, pluginRoot: root }, claude: { cli, pluginRoot: root, expectedVersion: '3.3.3' } }, {
      codex: async plan => { check(plan); await writeFile(plan.args[plan.args.indexOf('--output-last-message') + 1], JSON.stringify({ finalPrompt: 'codex final' })); },
      claude: async plan => { check(plan); return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: { status: 'ready', finalPrompt: 'claude final' } }); },
    });
    assert.equal(await service.prepare('CANARY original', true, selection), 'codex final');
    assert.equal(await service.prepare('CANARY original', true, { ...selection, engine: 'claude' }), 'claude final');
    for (const work of works) await assert.rejects(access(work));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('final-only request survives original embedded metadata roundtrip', async () => {
  const service = new MpwService({ codex: { async enhance() { return { finalPrompt: 'final image prompt' }; } } });
  const finalPrompt = await service.prepare('CANARY raw input', true, selection);
  const metadata = buildImggen2MetadataPayload({ prompt: finalPrompt, userPrompt: finalPrompt, promptMode: 'direct' });
  const xmp = buildImggen2Xmp(metadata);
  assert.ok(!xmp.includes('CANARY'));
  const recovered = parseImggen2Xmp(xmp);
  assert.equal(recovered.prompt, finalPrompt);
  assert.equal(recovered.userPrompt, finalPrompt);
});
