import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { mkdtemp, mkdir, writeFile, readFile, rm, access, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { writeMpwFixtureBundle } from './_mpwBundleFixture.mjs';

// Test current TS sources without emitting JS or touching the main's build/UI.
const work = await mkdtemp(resolve('tests/.mpw-reference-fixture-'));
const previousConfig = process.env.IMGGEN2_CONFIG_DIR;
process.env.IMGGEN2_CONFIG_DIR = join(work, 'empty-config');
const modules = ['./lib/mpw/service.ts', './lib/mpw/references.ts', './lib/mpw/legacy-http.ts', './lib/mpw/imggen2-enhancer.ts',
  './lib/mpw/local-claude.ts', './lib/mpw/installed-policy.ts', './lib/promptBuilder/transport.ts', './routes/mpw.ts'];
await build({ stdin: { contents: modules.map(file => `export * from ${JSON.stringify(file)};`).join('\n'), resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', outfile: join(work, 'backend.mjs'), packages: 'external', logLevel: 'silent',
  plugins: [{ name: 'current-ts', setup(builder) { builder.onResolve({ filter: /\.js$/ }, args => {
    if (!args.path.startsWith('.')) return;
    const ts = resolve(args.importer ? dirname(args.importer) : args.resolveDir, args.path.replace(/\.js$/, '.ts'));
    if (existsSync(ts)) return { path: ts };
  }); } }] });
const api = await import(pathToFileURL(join(work, 'backend.mjs')).href);
stop();
test.after(async () => { if (previousConfig === undefined) delete process.env.IMGGEN2_CONFIG_DIR; else process.env.IMGGEN2_CONFIG_DIR = previousConfig; await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0d8AAAAASUVORK5CYII=';
const refs = (n = 2) => Array.from({ length: n }, (_, index) => ({ dataUrl: png, role: index ? 'style-reference' : 'edit-target', name: `Image_${index + 1}` }));
const policy = async () => 'SYNTHETIC POLICY';
const envelope = (final = 'A faithful mug photograph.', notes = 'MPW_READY_EN') => `Brief Intent Summary:\nMug\nFinal Prompt - Korean:\n머그 사진\nFinal Prompt - English:\n${final}\nNotes:\n${notes}`;
function http({ grokAuth = true, grokReady = true, codexReady = true, reply } = {}) {
  const calls = [];
  return { calls, fetch: async (path, init = {}) => {
    calls.push({ path, init });
    if (path.endsWith('/config')) return Response.json({ backend: 'oauth', model: 'test-codex', options: { models: { oauth: ['test-codex'], grok: ['test-grok'] } } });
    if (path === '/api/oauth/status') return Response.json({ status: codexReady ? 'ready' : 'failed', auth: { loggedIn: codexReady }, grokAuth: { loggedIn: grokAuth } });
    if (path === '/api/grok/status') return Response.json({ status: grokReady ? 'ready' : 'disconnected' });
    assert.equal(path, '/api/prompt-builder/chat');
    const body = JSON.parse(init.body);
    return reply ? reply(body, init) : Response.json({ backend: body.backend, model: body.model, message: { content: envelope() } });
  } };
}

test('strict refs preserve duplicate order/roles and reject malformed, oversized or excess input before any call', async () => {
  assert.deepEqual(api.validateMpwReferences(refs()), refs());
  let calls = 0;
  const service = new api.MpwService({ codex: { supportsReferences: true, async enhance() { calls++; return { finalPrompt: 'Final' }; } } });
  const bad = [null, new Array(1), ['https://example.test/ref.png'], refs(7), [{ ...refs(1)[0], dataUrl: 'data:image/png;base64,NOT_IMAGE' }],
    [{ ...refs(1)[0], dataUrl: png.replace('image/png', 'image/jpeg') }], [{ ...refs(1)[0], role: '' }], [{ ...refs(1)[0], extra: true }],
    [{ ...refs(1)[0], dataUrl: 'data:image/png;base64,' + 'A'.repeat(Math.ceil(api.MAX_MPW_REFERENCE_BYTES / 3) * 4 + 4) }]];
  for (const references of bad) await assert.rejects(service.prepare('raw', true, { engine: 'codex', model: 'test' }, undefined, references), { code: 'MPW_INVALID_REFERENCE' });
  assert.equal(calls, 0);
  const legacy = http();
  await assert.rejects(api.prepareLegacyMpw({ input: 'raw', engine: 'codex', references: refs(6) }, legacy.fetch, policy, new AbortController().signal), { code: 'MPW_INVALID_REFERENCE' });
  assert.equal(legacy.calls.length, 0);
});

test('image-only preparation forwards analysis task; unsupported adapters stop instead of silently dropping refs', async () => {
  let received;
  const service = new api.MpwService({ codex: { supportsReferences: true, async enhance(input) { received = input; return { finalPrompt: 'Final' }; } } });
  assert.equal(await service.prepare('', true, { engine: 'codex', model: 'test' }, undefined, refs()), 'Final');
  assert.deepEqual(received.references, refs()); assert.equal(received.input, '');
  assert.match(api.mpwReferenceTask('', refs()), /Do not invent requested changes/);
  await assert.rejects(service.prepare('', true, { engine: 'codex', model: 'test' }), { code: 'MPW_INVALID_INPUT' });
  await assert.rejects(new api.MpwService({ codex: { async enhance() { assert.fail('must not call'); } } }).prepare('raw', true, { engine: 'codex', model: 'test' }, undefined, refs()), { code: 'MPW_REFERENCE_UNSUPPORTED' });
});

test('native Codex sends six visual attachments; native Grok is false unless verified readiness supplied', async () => {
  const ctx = { oauthReadyState: 'ready', config: { promptBuilder: { backend: 'oauth', model: 'gpt-6-sol' } } }, calls = [];
  const chat = async (_ctx, input, lanes) => {
    calls.push(input); assert.equal(lanes[input.backend].status, 'ready');
    assert.deepEqual(input.messages[0].attachments.map(a => a.dataUrl), refs(input.messages[0].attachments.length).map(r => r.dataUrl));
    const task = JSON.parse(input.messages[0].content); assert.equal(task.references[0].role, 'edit-target');
    const transport = api.buildTransportPayload(input.backend, input.model, input.messages, undefined, 'POLICY');
    assert.equal(transport.endpoint, input.backend === 'oauth' ? 'responses' : 'chat');
    return { message: { content: '{"status":"ready","finalPrompt":"Native final"}' } };
  };
  const native = api.createImggen2MpwService(ctx, chat, policy);
  assert.equal((await native.readyConnected()).grok, false);
  assert.equal(await native.prepare('Keep exact text "A!", quantity 2, pose only.', true, { engine: 'codex', model: 'gpt-6-sol' }, undefined, refs(6)), 'Native final');
  assert.equal(calls[0].backend, 'oauth');
  await assert.rejects(native.prepare('raw', true, { engine: 'grok', model: 'grok-4.3' }, undefined, refs()), { code: 'MPW_DISCONNECTED' });
  const grok = api.createImggen2MpwService(ctx, chat, policy, undefined, async () => true);
  assert.equal(await grok.prepare('raw', true, { engine: 'grok', model: 'grok-4.3' }, undefined, refs()), 'Native final');
  assert.equal(calls[1].backend, 'grok'); assert.equal(calls.length, 2);
});

test('legacy sends policy plus all five images and only explicit authenticated Grok; never grok-api', async () => {
  for (const engine of ['codex', 'grok']) {
    const f = http();
    assert.deepEqual(await api.prepareLegacyMpw({ engine, input: '', references: refs(5) }, f.fetch, policy, new AbortController().signal), { finalPrompt: 'A faithful mug photograph.' });
    const posts = f.calls.filter(c => c.init.method === 'POST'); assert.equal(posts.length, 1);
    const body = JSON.parse(posts[0].init.body);
    assert.equal(body.backend, engine === 'grok' ? 'grok' : 'oauth');
    assert.equal(body.messages[0].attachments.length, 6); assert.equal(body.messages[0].attachments[0].text, await policy());
    assert.deepEqual(body.messages[0].attachments.slice(1).map(a => [a.name, a.dataUrl]), refs(5).map(r => [r.name, r.dataUrl]));
    assert.match(body.messages[0].content, /"role":"edit-target"/); assert.match(body.messages[0].content, /no code fences/);
  }
  for (const options of [{ grokAuth: false }, { grokReady: false }]) {
    const f = http(options); assert.equal((await api.legacyMpwStatus(f.fetch, policy)).connected.grok, false);
    await assert.rejects(api.prepareLegacyMpw({ engine: 'grok', input: 'raw' }, f.fetch, policy, new AbortController().signal), { code: 'MPW_DISCONNECTED' });
    assert.equal(f.calls.filter(c => c.init.method === 'POST').length, 0);
  }
  const f = http({ codexReady: false }); assert.equal((await api.legacyMpwStatus(f.fetch, policy)).connected.grok, true);
  await assert.rejects(api.prepareLegacyMpw({ engine: 'grok-api', input: 'raw' }, f.fetch, policy, new AbortController().signal), { code: 'MPW_DISCONNECTED' });
});

test('legacy echo is case/punctuation insensitive, needs-input with explanation stops, ready remains exact', () => {
  assert.throws(() => api.parseLegacyMpwFinal(envelope('A BLUE MUG!!!'), 'a blue mug.'), { code: 'MPW_INVALID_FINAL' });
  assert.throws(() => api.parseLegacyMpwFinal(envelope('', 'MPW_NEEDS_INPUT\nMissing role'), 'raw'), { code: 'MPW_NEEDS_INPUT' });
  assert.throws(() => api.parseLegacyMpwFinal(envelope('Final', 'MPW_READY_EN\nExtra'), 'raw'), { code: 'MPW_INVALID_FINAL' });
});

test('Claude uses private ordered image files and Read/Skill only; cleanup covers success and failed inspection', async () => {
  const root = join(work, 'claude-plugin'), cli = join(root, 'fake-cli');
  await mkdir(join(root, '.claude-plugin'), { recursive: true }); await mkdir(join(root, 'skills/mpw'), { recursive: true });
  await writeFile(cli, 'never executed', { mode: 0o700 });
  await writeFile(join(root, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'mpw', version: '3.3.13', license: 'MIT' }));
  await writeFile(join(root, 'skills/mpw/SKILL.md'), 'SYNTHETIC MPW'); await writeFile(join(root, 'LICENSE'), 'MIT License\nSynthetic fixture');
  const works = [];
  for (const output of [{ status: 'ready', finalPrompt: 'Claude final' }, { status: 'needs-input' }]) {
    const adapter = api.createLocalClaudeEnhancer({ cli, pluginRoot: root, expectedVersion: '3.3.13' }, async plan => {
      works.push(plan.cwd); assert.equal(plan.args[plan.args.indexOf('--tools') + 1], 'Read,Skill');
      assert.equal(plan.shell, false); assert.match(plan.stdin, /Use the Read tool/); assert.ok(!plan.args.join(' ').includes(png));
      for (let index = 0; index < 2; index++) {
        const file = join(plan.cwd, `reference-${index + 1}.png`);
        assert.deepEqual(await readFile(file), Buffer.from(png.split(',')[1], 'base64'));
        assert.equal((await stat(file)).mode & 0o777, 0o600); assert.ok(plan.stdin.includes(file));
      }
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: output });
    });
    assert.ok(adapter);
    const result = new api.MpwService({ claude: adapter }).prepare('', true, { engine: 'claude', model: 'sonnet' }, undefined, refs());
    if (output.status === 'ready') assert.equal(await result, 'Claude final'); else await assert.rejects(result, { code: 'MPW_NEEDS_INPUT' });
  }
  for (const cwd of works) await assert.rejects(access(cwd));
});

test('reference policy is read from the shipped MPW bundle; a bundle without the reference asset fails closed', async () => {
  const current = await api.loadInstalledMpwWritingPolicy(undefined, true);
  assert.match(current, /## 1\. 입력 역할/); assert.match(current, /### 3\.2 상태/);
  assert.match(current, /## 5\. 참조의 유지/); assert.ok(current.length < 20000);
  const native = await api.loadInstalledMpwPolicy(undefined, true);
  assert.match(native, /Inspect every supplied image/); assert.doesNotMatch(native, /The model has text only/);
  const source = await writeMpwFixtureBundle(join(work, 'missing-reference-policy'));
  assert.ok(await api.loadInstalledMpwWritingPolicy(source));
  await assert.rejects(api.loadInstalledMpwWritingPolicy(source, true), { code: 'MPW_ASSET_UNAVAILABLE' });
});

test('async route status exposes three engines and official Claude aliases; input refs reach service and malformed refs stop', async () => {
  const gets = new Map(), posts = new Map(), received = [];
  const service = new api.MpwService({ claude: { supportsReferences: true, async isReady() { return true; }, async enhance(input) { received.push(input); return { finalPrompt: 'Route final only' }; } } });
  api.registerMpwRoutes({ get(path, fn) { gets.set(path, fn); }, post(path, fn) { posts.set(path, fn); } }, { mpwService: service });
  let status; await gets.get('/api/mpw/status')({}, { json(value) { status = value; } });
  assert.deepEqual(status.connected, { codex: false, claude: true, grok: false }); assert.deepEqual(status.models.claude, ['sonnet', 'opus', 'fable']);
  for (const references of [refs(), refs(7)]) {
    const response = new EventEmitter(); let code = 200, result;
    response.status = value => { code = value; return response; }; response.json = value => { result = value; response.writableEnded = true; };
    await posts.get('/api/mpw/prepare')({ body: { engine: 'claude', input: '', model: 'sonnet', references } }, response);
    if (references.length === 2) { assert.equal(code, 200); assert.deepEqual(result, { finalPrompt: 'Route final only' }); }
    else { assert.equal(code, 400); assert.equal(result.error.code, 'MPW_INVALID_REFERENCE'); }
  }
  assert.equal(received.length, 1); assert.deepEqual(received[0].references, refs()); assert.equal(received[0].input, '');
});
