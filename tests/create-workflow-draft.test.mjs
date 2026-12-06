import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * "Open in workflow" (P5b S9): the form's values become the three nodes of `basic-image` in a session of their own. Opening is local:
 * the only requests are the session's creation and the save of its graph, and the plan hash parity of what it saves is
 * tests/form-graph-parity-ui.test.ts. Here the real store runs against a small fake session server.
 */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0d8AAAAASUVORK5CYII=';
const REFS_KEY = 'imggen2.nodeRefs.v1';
const pathOf = (request) => new URL(request.url).pathname;
const forbidden = (f) => f.requests.filter((r) => r.method === 'POST' && ['/api/generate', '/api/mpw/prepare', '/api/runs', '/api/nodes/generate'].includes(pathOf(r)));

function setup(f, {mpw = false, over = {}} = {}) {
  const store = f.runtime.useAppStore, toasts = [];
  f.runtime.useMpwStore.setState({enabled: mpw, engine: 'codex', models: {codex: 'gpt-6-luna', claude: 'claude-x', grok: 'grok-x'}});
  store.setState({locale: 'en', uiMode: 'classic', prompt: 'a harbour at dusk', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null,
    quality: 'high', format: 'png', moderation: 'low', reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false,
    providerUrlReference: null, referenceImages: [PNG], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    sessions: [], activeSessionId: null, sessionLoading: false, graphNodes: [], graphEdges: [],
    getResolvedSize() { return '1536x1024'; }, startInFlightPolling() {}, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, ...over});
  // The window the fixture gives has an address but no history; the app writes the screen into the hash.
  globalThis.window.history ??= {replaceState() {}};
  return {store, toasts};
}

/** A session server that keeps what it is sent. `failSave` makes every graph save answer 500. */
function serve(f, {failSave = false} = {}) {
  const sessions = new Map(), calls = [];
  let next = 0;
  const add = (id, title) => {
    const session = {id, title, createdAt: 1, updatedAt: 1, graphVersion: 0, nodes: [], edges: []};
    sessions.set(id, session);
    f.route('PUT', `/api/sessions/${id}/graph`, (request) => {
      calls.push(`save ${id}`);
      if (failSave) return Response.json({error: {code: 'DB_ERROR', message: 'no'}}, {status: 500});
      session.nodes = request.body.nodes; session.edges = request.body.edges; session.graphVersion += 1;
      return Response.json({ok: true, graphVersion: session.graphVersion});
    });
    f.route('GET', `/api/sessions/${id}`, () => Response.json({session: session}));
    f.route('DELETE', `/api/sessions/${id}`, () => { calls.push(`delete ${id}`); sessions.delete(id); return Response.json({ok: true}); });
    return session;
  };
  f.route('POST', '/api/sessions', (request) => {
    const session = add(`s_new_${++next}`, request.body.title);
    calls.push(`create ${session.id}`);
    return Response.json({session}, {status: 201});
  });
  f.route('GET', '/api/sessions', () => Response.json({sessions: [...sessions.values()]}));
  f.route('GET', '/api/history', () => Response.json({items: []}));
  return {sessions, calls, add};
}

const imageOf = (store) => store.getState().graphNodes.find((n) => n.id === 'image');

test('opens the form as the three nodes of basic-image in a new session, and sends nothing but the session and its graph', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {mpw: true});
    const server = serve(f);
    const previous = server.add('s_prev', 'before');
    store.setState({sessions: [previous], activeSessionId: 's_prev', activeSessionGraphVersion: 0});
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(toasts, []);
    assert.deepEqual(f.requests.map((r) => `${r.method} ${pathOf(r).replace(/\/s_new_\d+/, '/:id')}`), ['POST /api/sessions', 'PUT /api/sessions/:id/graph']);
    assert.deepEqual(forbidden(f), [], 'no generation, run or MPW preparation');
    const state = store.getState();
    assert.equal(state.activeSessionId, 's_new_1');
    assert.equal(state.uiMode, 'node');
    assert.deepEqual(state.graphNodes.map((n) => [n.id, n.type]), [['text', 'textNode'], ['mpw', 'mpwNode'], ['image', 'imageNode']]);
    assert.deepEqual(state.graphEdges.map((e) => [e.source, e.target, e.targetHandle]), [['text', 'mpw', 'prompt-in'], ['mpw', 'image', 'prompt-in']]);
    const nodeData = (id) => state.graphNodes.find((n) => n.id === id).data;
    const text = nodeData('text'), mpw = nodeData('mpw'), image = nodeData('image');
    assert.equal(text.prompt, 'a harbour at dusk');
    // Wired up is what "on" means: the node carries no switch of its own.
    assert.equal(mpw.mpwEnabled, undefined);
    assert.equal(mpw.mpwEngine, 'codex');
    assert.deepEqual([image.provider, image.model, image.size], ['oauth', 'gpt-6-luna', '1536x1024']);
    assert.equal(image.workflowDraft.requestOptions.quality, 'high');
    assert.deepEqual(image.referenceImages, [PNG]);
    // The references live in the browser, not in the saved graph.
    assert.deepEqual(JSON.parse(f.storage.getItem(REFS_KEY))['s_new_1'], {image: [PNG]});
    assert.ok(!JSON.stringify(server.sessions.get('s_new_1').nodes).includes('base64'));
    assert.equal(server.sessions.get('s_new_1').nodes.length, 3, 'the graph was saved');
    // The session the user was in is left as it was.
    assert.equal(server.sessions.get('s_prev').nodes.length, 0);
  });
});

test('the same values open the same session again instead of making another', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    const server = serve(f);
    await f.runtime.openCreateWorkflow();
    assert.equal(store.getState().activeSessionId, 's_new_1');
    store.setState({uiMode: 'classic', activeSessionId: null, graphNodes: [], graphEdges: [], sessions: [...server.sessions.values()]});
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(server.calls.filter((c) => c.startsWith('create')), ['create s_new_1'], 'no second session');
    assert.equal(store.getState().activeSessionId, 's_new_1');
    assert.equal(store.getState().uiMode, 'node');
    // MPW is off, so the form's workflow is text -> image: no MPW node was drawn.
    assert.deepEqual(store.getState().graphNodes.map((n) => n.id), ['text', 'image']);
    assert.deepEqual(store.getState().graphEdges.map((e) => [e.source, e.target, e.targetHandle]), [['text', 'image', 'prompt-in']]);
    // Other values are another workflow, in a session of its own.
    store.setState({uiMode: 'classic', prompt: 'a quarry at noon'});
    await f.runtime.openCreateWorkflow();
    assert.equal(store.getState().activeSessionId, 's_new_2');
    assert.deepEqual(forbidden(f), []);
  });
});

test('a graph that cannot be saved removes the new session and brings the old one back, with no reference left behind', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const server = serve(f, {failSave: true});
    const previous = server.add('s_prev', 'before');
    previous.graphVersion = 4;
    store.setState({sessions: [previous], activeSessionId: 's_prev', activeSessionGraphVersion: 4, graphNodes: [], graphEdges: []});
    await f.runtime.openCreateWorkflow();
    assert.ok(server.calls.includes('delete s_new_1'), 'the new session is removed');
    assert.equal(store.getState().activeSessionId, 's_prev');
    assert.equal(store.getState().uiMode, 'classic', 'the screen did not change');
    assert.deepEqual(JSON.parse(f.storage.getItem(REFS_KEY) ?? '{}')['s_new_1'] ?? {}, {});
    assert.ok(toasts.some((toast) => toast.error), 'the user is told');
    assert.deepEqual(forbidden(f), []);
  });
});

test('a form the template cannot carry is refused before any request, and the input is kept', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {over: {count: 2}});
    serve(f);
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(f.requests, []);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].error, true);
    assert.equal(store.getState().prompt, 'a harbour at dusk');
  });
});

test('a reference that is only a stored result cannot be drawn on the canvas, and nothing is created', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f);
    serve(f);
    assert.throws(() => f.runtime.toCanvasGraph({prompt: 'p', references: [{result: 'a'.repeat(64)}]}), (error) => error.code === 'REFERENCE_NOT_EMBEDDABLE');
    assert.deepEqual(f.requests, []);
  });
});

test('the polished text of a cached MPW result is not carried over: the workflow starts from the original input', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {mpw: true, over: {prompt: 'Final cached'}});
    const server = serve(f);
    f.runtime.rememberMpwFinal('Final cached', {signature: 'fake', input: 'Known original'});
    await f.runtime.openCreateWorkflow();
    assert.equal(imageOf(store) !== undefined, true);
    assert.equal(store.getState().graphNodes.find((n) => n.id === 'text').data.prompt, 'Known original');
    // Without the original there is nothing safe to carry: refused before any request, input kept.
    store.setState({uiMode: 'classic', prompt: 'Final other', graphNodes: [], graphEdges: [], activeSessionId: null});
    f.runtime.rememberMpwFinal('Final other', {signature: 'fake'});
    const before = f.requests.length;
    await f.runtime.openCreateWorkflow();
    assert.equal(f.requests.length, before);
    assert.equal(toasts.at(-1).error, true);
    assert.equal(server.calls.filter((c) => c.startsWith('create')).length, 1);
  });
});

test('the built-in card opens basic-image with the form\'s model and size and neither prompt nor references', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f, {mpw: true});
    serve(f);
    assert.equal(await f.runtime.openBlankBasicImage(), true);
    const nodeData = (id) => store.getState().graphNodes.find((n) => n.id === id).data;
    const text = nodeData('text'), mpw = nodeData('mpw'), image = nodeData('image');
    assert.equal(text.prompt, '');
    assert.equal(mpw.mpwEnabled, undefined);
    assert.deepEqual([image.provider, image.model, image.size], ['oauth', 'gpt-6-luna', '1536x1024']);
    assert.equal(image.referenceImages, undefined);
    assert.equal(store.getState().uiMode, 'node');
    assert.deepEqual(forbidden(f), []);
  });
});

const stopRuns = (f) => f.route('POST', '/api/runs', () => Response.json({error: {code: 'FAKE_STOP', message: 'No model called'}}, {status: 400}));
const runsOf = (f) => f.requests.filter((r) => r.method === 'POST' && pathOf(r) === '/api/runs');
const noMpwFromApp = (f) => f.route('POST', '/api/mpw/prepare', () => { throw new Error('the app must not call MPW: the engine runs the prompt chain'); });

for (const enabled of [false, true]) test(`the opened workflow runs the node the way the app runs any node: options kept on the node, references held for it, MPW ${enabled}`, async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f, {mpw: enabled});
    serve(f);
    noMpwFromApp(f);
    await f.runtime.openCreateWorkflow();
    stopRuns(f);
    // The panel changes after the opening; the nodes keep what the form had, and the panel goes only as the stand-in for what a node lacks.
    store.setState({quality: 'low', format: 'webp', getResolvedSize() { return '1024x1024'; }});
    const before = runsOf(f).length;
    await store.getState().runGenerateNodeInPlace('image');
    assert.equal(runsOf(f).length - before, 1, 'one run was submitted');
    const body = runsOf(f).at(-1).body;
    const nodeData = (id) => store.getState().graphNodes.find((n) => n.id === id)?.data;
    const text = nodeData('text'), mpw = nodeData('mpw'), image = nodeData('image');
    assert.equal(image.workflowDraft.requestOptions.quality, 'high');
    assert.equal(image.size, '1536x1024');
    assert.equal(body.settings.quality, 'low');
    assert.equal(body.settings.format, 'webp');
    assert.deepEqual(body.targets, ['image']);
    assert.equal(Object.hasOwn(body, 'nodeRequests'), false);
    assert.equal(Object.hasOwn(body, 'userPrompt'), false);
    assert.deepEqual(body.nodeInputs.image.references, image.referenceImages, 'the images the app holds for the node');
    assert.equal(f.requests.filter((r) => pathOf(r).includes('/mpw/prepare')).length, 0, 'the app never calls MPW, enabled or not');
    // The switch is what draws the node: on, the node is there with no switch field of its own; off, there is no node at all.
    assert.deepEqual(mpw !== undefined, enabled);
    if (enabled) assert.equal(mpw.mpwEnabled, undefined);
    // The raw input is what the engine hands to MPW (or sends as it is): the saved text node.
    assert.equal(text.prompt, 'a harbour at dusk');
  });
});

for (const provider of ['grok', 'grok-api']) test(`the ${provider} lane opens as a workflow with its route, model and encoded size, and runs that node`, async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {over: {provider, imageModel: 'grok-imagine-image-2.0', prompt: 'Preserved source '.repeat(300), getResolvedSize() { return 'grok:4:5:1k'; }}});
    serve(f);
    noMpwFromApp(f);
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(toasts, []);
    // MPW is off here, so the canvas is text -> image and there is no MPW node to look for.
    assert.deepEqual(store.getState().graphNodes.map((n) => n.id), ['text', 'image']);
    const nodeData = (id) => store.getState().graphNodes.find((n) => n.id === id).data;
    const text = nodeData('text'), image = nodeData('image');
    assert.equal(text.prompt, 'Preserved source '.repeat(300).trim(), 'a long prompt is carried whole');
    assert.deepEqual([image.provider, image.model, image.size], [provider, 'grok-imagine-image-2.0', 'grok:4:5:1k']);
    assert.deepEqual(image.referenceImages, [PNG]);
    stopRuns(f);
    await store.getState().runGenerateNodeInPlace('image');
    assert.equal(runsOf(f).length, 1);
    assert.equal(f.requests.filter((r) => pathOf(r).includes('/mpw/prepare') || pathOf(r) === '/api/generate').length, 0);
    assert.equal(store.getState().graphNodes.find((n) => n.id === 'image').data.size, 'grok:4:5:1k', 'the node still carries the encoded size');
  });
});

test('a form request with these values that is running or may have been billed keeps the workflow closed: the session scope would not see it', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const server = serve(f);
    const {bindings} = f.runtime.createRouteOf(store.getState());
    const form = f.runtime.useFormRunStore;
    const inDoubt = (over) => ({hold: {}, anewRunning: false, context: {runId: 'r1', template: null, bindings: {...bindings, references: [{sha256: 'a'.repeat(64)}], ...over}}});
    // In doubt: a ledger hold with the same values (uploaded images are digests there, so only their number is compared).
    form.setState({templateHolds: [inDoubt({})]});
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(f.requests, [], 'nothing was sent');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].error, true);
    assert.equal(server.calls.length, 0, 'no session was made');
    // Running in this window.
    form.setState({templateHolds: [], active: {[f.runtime.bindingsKeyOf(bindings)]: 'form_req'}});
    await f.runtime.openCreateWorkflow();
    assert.deepEqual(f.requests, []);
    assert.equal(toasts.length, 2);
    // Another wish does not hold this one.
    form.setState({templateHolds: [inDoubt({prompt: 'a quarry at noon'})], active: {}});
    await f.runtime.openCreateWorkflow();
    assert.equal(store.getState().uiMode, 'node');
    assert.equal(toasts.length, 2);
    assert.deepEqual(forbidden(f), []);
  });
});

// fal is retired: Seedream 5.5 is the one fal model the app offers, and it writes prompts itself, so no fal model gets an MPW node any more.
for (const [model, drawn] of [['seedream-5-5', false]]) test(`with MPW switched on, ${model} ${drawn ? 'gets' : 'does not get'} an MPW node in the opened workflow`, async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {mpw: true, over: {provider: 'fal', imageModel: model, quality: 'medium', getResolvedSize() { return 'fal:1:1:1K'; }}});
    serve(f);
    await f.runtime.openCreateWorkflow();
    assert.equal(store.getState().uiMode, 'node');
    assert.deepEqual(store.getState().graphNodes.map((n) => n.id), drawn ? ['text', 'mpw', 'image'] : ['text', 'image']);
    assert.equal(imageOf(store).data.model, model);
    assert.equal(f.runtime.useMpwStore.getState().enabled, true, 'the saved MPW choice is not rewritten');
    assert.equal(toasts.length, drawn ? 0 : 1);
    if (!drawn) assert.match(toasts[0].message, /rewrites prompts itself/);
    assert.deepEqual(forbidden(f), []);
  });
});

for (const provider of ['comfy', 'nai', 'kie']) test(`the built-in card does not carry the ${provider} lane into a workflow session`, async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {over: {provider}});
    serve(f);
    assert.equal(await f.runtime.openBlankBasicImage(), false);
    assert.deepEqual(f.requests, [], 'no session, no graph');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].error, true);
    assert.equal(store.getState().uiMode, 'classic');
  });
});

for (const [model, drawn] of [['seedream-5-5', false]]) test(`the built-in card with MPW switched on: ${model} ${drawn ? 'gets' : 'does not get'} an MPW node`, async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {mpw: true, over: {provider: 'fal', imageModel: model, quality: 'medium', getResolvedSize() { return 'fal:1:1:1K'; }}});
    serve(f);
    assert.equal(await f.runtime.openBlankBasicImage(), true);
    assert.deepEqual(store.getState().graphNodes.map((n) => n.id), drawn ? ['text', 'mpw', 'image'] : ['text', 'image']);
    assert.equal(f.runtime.useMpwStore.getState().enabled, true, 'the saved MPW choice is not rewritten');
    assert.equal(toasts.length, drawn ? 0 : 1);
    if (!drawn) assert.match(toasts[0].message, /rewrites prompts itself/);
  });
});
