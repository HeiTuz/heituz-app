import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), previousFetch = globalThis.fetch;
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) } });
const modules = ['./ui/src/store/prepareMpwGeneration.ts', './ui/src/store/prepareWorkflowPrompt.ts', './ui/src/store/mpwStore.ts',
  './ui/src/lib/mpwReferences.ts', './ui/src/lib/workflowPrompt.ts', './ui/src/lib/mpwPreferences.ts', './ui/src/lib/basicImageCanvas.ts'];
const work = await mkdtemp(resolve('tests/.mpw-reference-ui-'));
test.after(async () => { if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage); else delete globalThis.localStorage; globalThis.fetch = previousFetch; await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
await build({ stdin: { contents: modules.map(file => `export * from ${JSON.stringify(file)};`).join('\n'), resolveDir: process.cwd() },
  bundle: true, outfile: join(work, 'ui.mjs'), platform: 'node', format: 'esm', logLevel: 'silent', define: { 'import.meta.env': '{}' },
  plugins: [{ name: 'current-ts', setup(builder) {
    // Translation is unrelated to refs; avoid loading the application's global
    // store through size -> i18n while testing these independent preparations.
    builder.onResolve({ filter: /(?:^|\/)i18n$/ }, () => ({ path: 'translation', namespace: 'mpw-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'mpw-test' }, () => ({ contents: 'export const t = key => key;', loader: 'js' }));
    builder.onResolve({ filter: /\.js$/ }, args => {
    if (!args.path.startsWith('.')) return;
    const path = resolve(args.importer ? dirname(args.importer) : args.resolveDir, args.path.replace(/\.js$/, '.ts'));
    if (existsSync(path)) return { path };
  }); } }] });
const api = await import(pathToFileURL(join(work, 'ui.mjs')).href);
stop();
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0d8AAAAASUVORK5CYII=';
function prefs() { return { enabled: true, engine: 'codex', models: { codex: 'test-codex', claude: 'sonnet', grok: 'test-grok' } }; }
function reset() {
  storage.clear(); api.useMpwStore.setState({ ...prefs(), connected: { codex: true, claude: false, grok: true },
    modelOptions: { codex: ['test-codex'], claude: ['sonnet'], grok: ['test-grok'] }, phase: 'idle', error: null, cancel: null });
  api.writeMpwPreferences(prefs());
}
function state() { return { prompt: 'CANARY raw request', insertedPrompts: [], promptMode: 'direct', provider: 'oauth',
  referenceImages: [png], selectedElementIds: [], trayItems: [{ kind: 'attachment', tag: 'Image_7', source: { dataUrl: png } }],
  activeSessionId: 'test-session', count: 1, imageModel: 'gpt-image-2', quality: 'high', format: 'png', sizePreset: '1024x1024', getResolvedSize: () => '1024x1024' }; }
function mock(prepare = async () => ({ finalPrompt: 'Final only image prompt' }), ready = () => true) {
  const posts = [];
  globalThis.fetch = async (url, init = {}) => {
    if (url === '/api/mpw/status') return Response.json({ connected: { codex: ready(), claude: false, grok: true }, defaults: prefs().models,
      models: { codex: ['test-codex'], claude: [], grok: ['test-grok'] } });
    assert.equal(url, '/api/mpw/prepare'); assert.equal(init.method, 'POST');
    const input = JSON.parse(init.body); posts.push(input); return Response.json(await prepare(input, init));
  };
  return posts;
}
function graph() { return { nodes: [
  { id: 'text', type: 'textNode', data: { nodeType: 'text-input', prompt: 'CANARY workflow request' } },
  { id: 'mpw', type: 'mpwNode', data: { nodeType: 'mpw', prompt: '', mpwEnabled: true } },
  { id: 'gen', type: 'imageNode', data: { prompt: '', referenceImages: [png] } },
], edges: [ { id: 'a', source: 'text', target: 'mpw', targetHandle: 'prompt-in' }, { id: 'b', source: 'mpw', target: 'gen', targetHandle: 'prompt-in' } ] }; }

test('classic preserves reference order/tags and raw workflow input; request/library composer fields are final-only', async () => {
  reset(); let current = state(); const posts = mock();
  const final = await api.prepareClassicPrompt(current, patch => { current = { ...current, ...patch }; }, () => current);
  assert.equal(posts.length, 1); assert.equal(posts[0].input, 'CANARY raw request');
  assert.deepEqual(posts[0].references, [{ dataUrl: png, role: 'reference', name: 'Image_7' }]);
  assert.equal(final.prompt, 'Final only image prompt'); assert.equal(final.composerPrompt, final.prompt); assert.deepEqual(final.composerInsertedPrompts, []);
  assert.ok(!JSON.stringify(final).includes('CANARY')); assert.ok(!storage.get('imggen2.mpw.final-context.v1').includes(png));
  assert.ok(!storage.get('imggen2.mpw.final-context.v1').includes('CANARY'));
  // Opening the form as a workflow starts from the raw input of the cached final, never from the polished text.
  // The form opened with MPW on: the canvas is text -> MPW -> image, and the text starts from the raw input.
  const workflow = api.toCanvasGraph({ prompt: api.workflowOpenPrompt(current.prompt, true), mpwEnabled: true, references: [...current.referenceImages] });
  assert.equal(workflow.nodes.find(n => n.id === 'text').data.prompt, 'CANARY raw request');
  assert.deepEqual(workflow.nodes.find(n => n.id === 'image').data.referenceImages, [png]);
});

test('cached final rechecks readiness; changed reference order/role invalidates reuse and uses original input', async () => {
  reset(); let current = state(), ready = true; const posts = mock(undefined, () => ready);
  const set = patch => { current = { ...current, ...patch }; }, get = () => current;
  await api.prepareClassicPrompt(current, set, get);
  assert.ok(await api.prepareClassicPrompt(current, set, get)); assert.equal(posts.length, 1);
  ready = false; assert.equal(await api.prepareClassicPrompt(current, set, get), null); assert.equal(posts.length, 1);
  ready = true; current = { ...current, referenceImages: [png, png], trayItems: [current.trayItems[0], { kind: 'attachment', tag: 'Image_8', source: { dataUrl: png } }] };
  assert.ok(await api.prepareClassicPrompt(current, set, get)); assert.equal(posts.length, 2); assert.equal(posts[1].input, 'CANARY raw request');
  current = { ...current, trayItems: [...current.trayItems].reverse() };
  assert.ok(await api.prepareClassicPrompt(current, set, get)); assert.equal(posts.length, 3);
  assert.deepEqual(posts[2].references.map(ref => ref.name), ['Image_8', 'Image_7']);
});

test('late classic result after reference or agent change cannot overwrite input or persist a final', async () => {
  for (const change of ['reference', 'engine']) {
    reset(); let current = state(), started, finish;
    const entered = new Promise(resolve => { started = resolve; }), gate = new Promise(resolve => { finish = resolve; });
    mock(async () => { started(); await gate; return { finalPrompt: 'Late final must not save' }; });
    const pending = api.prepareClassicPrompt(current, patch => { current = { ...current, ...patch }; }, () => current);
    await entered;
    if (change === 'reference') current = { ...current, referenceImages: [] }; else api.useMpwStore.setState({ engine: 'grok' });
    finish(); assert.equal(await pending, null); assert.equal(current.prompt, 'CANARY raw request'); assert.equal(storage.get('imggen2.mpw.final.v1'), undefined);
  }
});

test('classic image-only gets an explicit analysis task upstream and invalid reference never submits MPW', async () => {
  reset(); let current = { ...state(), prompt: '' }; const posts = mock();
  assert.ok(await api.prepareClassicPrompt(current, patch => { current = { ...current, ...patch }; }, () => current));
  assert.equal(posts[0].input, ''); assert.equal(posts[0].references.length, 1);
  reset(); current = { ...state(), referenceImages: ['https://example.test/not-a-local-reference'] }; const none = mock();
  assert.equal(await api.prepareClassicPrompt(current, () => assert.fail('must not save'), () => current), null); assert.equal(none.length, 0);
});

test('reload with missing source and changed refs preserves the source-required guidance and submits no new POST', async () => {
  reset(); let current = state(); const posts = mock();
  const set = patch => { current = { ...current, ...patch }; }, get = () => current;
  await api.prepareClassicPrompt(current, set, get);
  const saved = JSON.parse(storage.get('imggen2.mpw.final-context.v1'));
  api.rememberMpwFinal(current.prompt, { signature: saved.signature }); // Reopened context has no in-memory raw input.
  current = { ...current, referenceImages: [], trayItems: [] };
  assert.equal(await api.prepareClassicPrompt(current, set, get), null);
  assert.equal(api.useMpwStore.getState().error, 'mpw.errors.sourceRequired', 'the translator stub answers with the key'); assert.equal(posts.length, 1);
});

test('workflow target refs accompany every MPW step without mutating source; reference-only input is allowed', async () => {
  const g = graph(), requests = [];
  g.nodes[0].data.prompt = '';
  assert.equal(await api.resolveWorkflowPrompt(g.nodes, g.edges, 'gen', { defaults: { engine: 'codex', model: 'test-codex', models: prefs().models }, signal: new AbortController().signal,
    enhance: async input => { requests.push(input); return { finalPrompt: 'Workflow final' }; } }), 'Workflow final');
  assert.deepEqual(requests[0].references, [{ dataUrl: png, role: 'reference', name: 'Reference 1' }]);
  assert.equal(g.nodes[0].data.prompt, ''); assert.deepEqual(g.nodes[2].data.referenceImages, [png]);
});

test('workflow parent image role/order and topology changes are part of signature; unreadable parent fails closed', async () => {
  const g = graph(); g.nodes.push({ id: 'parent', type: 'imageNode', data: { prompt: '', imageUrl: png } });
  g.edges.push({ id: 'parent-edge', source: 'parent', target: 'gen', targetHandle: 'image-input' });
  const initial = api.promptSignature(g.nodes, g.edges, 'gen');
  const references = await api.workflowMpwReferences(g.nodes, g.edges, 'gen', new AbortController().signal);
  assert.deepEqual(references.map(r => r.role), ['reference', 'parent-image']); assert.deepEqual(references.map(r => r.dataUrl), [png, png]);
  g.nodes[3].data.imageUrl = null; assert.notEqual(api.promptSignature(g.nodes, g.edges, 'gen'), initial);
  await assert.rejects(api.workflowMpwReferences(g.nodes, g.edges, 'gen', new AbortController().signal), { code: 'MPW_INVALID_REFERENCE' });
});

test('derived Element revision updates do not invalidate a frozen workflow input; user reference changes do', () => {
  const g = graph(); g.nodes.push({ id: 'element', type: 'elementReferenceNode', data: { nodeType: 'element-reference', elementId: 'test-element', elementName: 'Product', missing: false } });
  g.edges.push({ id: 'element-edge', source: 'element', target: 'gen', targetHandle: 'image-input' });
  const signature = api.promptSignature(g.nodes, g.edges, 'gen');
  g.nodes[3].data.resolvedRevision = 'latest-resolved-revision';
  assert.equal(api.promptSignature(g.nodes, g.edges, 'gen'), signature);
  g.nodes[3].data.elementId = 'different-element';
  assert.notEqual(api.promptSignature(g.nodes, g.edges, 'gen'), signature);
});

test('late workflow result after target refs change is cleared and cannot become generation prompt', async () => {
  reset(); const g = graph(); let current = { ...state(), graphNodes: g.nodes, graphEdges: g.edges, showToast() {} }, started, finish;
  const entered = new Promise(resolve => { started = resolve; }), gate = new Promise(resolve => { finish = resolve; });
  mock(async () => { started(); await gate; return { finalPrompt: 'Late workflow final' }; });
  const pending = api.prepareWorkflowPrompt('gen', patch => { current = { ...current, ...patch }; }, () => current);
  await entered; current = { ...current, graphNodes: current.graphNodes.map(n => n.id === 'gen' ? { ...n, data: { ...n.data, referenceImages: [] } } : n) };
  finish(); assert.equal(await pending, null);
  assert.equal(current.graphNodes.find(n => n.id === 'mpw').data.workflowOutput, '');
  assert.equal(current.graphNodes.find(n => n.id === 'text').data.prompt, 'CANARY workflow request');
});
