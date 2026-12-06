import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { selectImageOptions } from '../lib/engine/request/options.ts';

const stopped = () => Response.json({ error: { code: 'FAKE_STOP', message: 'No model called' } }, { status: 400 });
function setup(f) {
  const store = f.runtime.useAppStore;
  f.runtime.useMpwStore.setState({ enabled: false });
  store.setState({ prompt: 'fixture @hero @product @style', insertedPrompts: [],
    selectedElementIds: [], assets: [], referenceImages: [], startInFlightPolling() {}, showToast() {},
    activeGenerations: 0, inFlight: [], multimode: false, videoModelSelected: false });
  return store;
}
const elementGraph = (missing: boolean) => ({
  graphNodes: JSON.parse(JSON.stringify([
    { id: 'element', type: 'elementReferenceNode', position: { x: 0, y: 0 }, data: { nodeType: 'element-reference', elementId: 'deleted', elementName: 'Fixture', missing } },
    { id: 'image', type: 'imageNode', position: { x: 100, y: 0 }, data: { status: 'draft', prompt: 'fixture', referenceImages: [], parentServerNodeId: null } }
  ])), graphEdges: [{ id: 'edge', source: 'element', target: 'image', sourceHandle: 'element-references', targetHandle: 'references' }] });
test('an upstream Element flagged missing blocks a reopened node before generation, and nothing is looked up or sent', async () => {
  await withJobTrackingUi(async (f: any) => {
    const store = setup(f);
    const toasts: string[] = [];
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', activeSessionId: 'element-session', activeSessionGraphVersion: 1, showToast(message: string) { toasts.push(message); },
      ...elementGraph(true) });
    await store.getState().runGenerateNodeInPlace('image');
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /Fixture/);
    assert.equal(f.requests.some(r => r.method === 'POST'), false);
    assert.equal(f.requests.some(r => r.url.includes('/api/assets/')), false, 'the app does not read Elements: the engine does');
  });
});
test('the app does not read an upstream Element; a deleted one is for the engine to refuse, so the run is submitted with the saved graph', async () => {
  await withJobTrackingUi(async (f: any) => {
    const store = setup(f);
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', activeSessionId: 'element-session', activeSessionGraphVersion: 1, flushGraphSave: async () => {},
      ...elementGraph(false) });
    f.route('POST', '/api/runs', stopped);
    await store.getState().runGenerateNodeInPlace('image');
    assert.equal(f.requests.some(r => r.url.includes('/api/assets/')), false);
    const submissions = f.requests.filter(r => r.method === 'POST');
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].body.targets, ['image']);
    assert.equal(Object.hasOwn(submissions[0].body, 'nodeRequests'), false);
    assert.equal(Object.hasOwn(submissions[0].body, 'elementIds'), false, 'no Element ids or references travel with the run: the saved graph names the Element');
    assert.deepEqual(submissions[0].body.nodeInputs ?? {}, {}, 'the Element block holds no image in the app');
  });
});

const images = ['YQ==', 'Yg==', 'Yw=='].map(b64 => `data:image/png;base64,${b64}`);
test('basic attachment deletion preserves source bytes and ordered remaining payload', async () => {
  await withJobTrackingUi(async (f: any) => {
    const store = setup(f);
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', trayItems: [], retiredTags: [], referenceLimit: 5 });
    for (const image of images) store.getState().addReferenceDataUrl(image);
    store.getState().removeReference(1);
    assert.deepEqual(store.getState().referenceImages, [images[0], images[2]]);
    f.route('POST', '/api/generate', stopped);
    await store.getState().runGenerate();
    const request = f.requests.find(r => r.method === 'POST');
    assert.deepEqual(request.body.references, ['YQ==', 'Yw==']);
  });
});
test('node attachment deletion survives existing graph save/reopen and reaches ordered payload', async () => {
  await withJobTrackingUi(async (f: any) => {
    const store = setup(f);
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', activeSessionId: 'fixture-session',
      activeSessionGraphVersion: 0, sessionLoading: false, referenceLimit: 5, scheduleGraphSave() {},
      graphNodes: [{ id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, data: {
        status: 'draft', prompt: 'saved references', parentServerNodeId: null, referenceImages: [] } }], graphEdges: [] });
    for (const image of images) store.getState().addNodeReferenceDataUrl('image', image);
    store.getState().removeNodeReference('image', 1);
    f.route('PUT', '/api/sessions/fixture-session/graph', () => Response.json({ graphVersion: 1 }));
    f.runtime.scheduleGraphSaveImpl(store.getState, store.setState);
    await store.getState().flushGraphSave();
    const saved = f.requests.find(r => r.method === 'PUT').body;
    const reopened = f.runtime.mapSessionToGraph(JSON.parse(JSON.stringify({ id: 'fixture-session',
      graphVersion: 1, nodes: saved.nodes, edges: saved.edges })));
    assert.deepEqual(reopened.graphNodes[0].data.referenceImages, [images[0], images[2]]);
    store.setState(reopened);
    f.route('POST', '/api/nodes/generate', stopped);
    f.route('POST', '/api/runs', stopped);
    await store.getState().runGenerateNodeInPlace('image');
    const request = f.requests.find(r => r.method === 'POST');
    // The images the app holds for the node go as they are; the order after the deletion is kept, and the engine strips the data-URL prefix.
    assert.deepEqual(request.body.nodeInputs.image.references, [images[0], images[2]]);
    assert.equal(Object.hasOwn(request.body, 'nodeRequests'), false);
  });
});

test('graph reopen preserves Element and image renderers alongside text/MPW workflow nodes', async () => {
  await withJobTrackingUi(async (f: any) => {
    const nodes = [
      { id: 'element', x: 0, y: 0, data: { nodeType: 'element-reference', elementId: 'asset', missing: false } },
      { id: 'image', x: 100, y: 0, data: { prompt: 'original image input' } },
      { id: 'text', x: 0, y: 100, data: { nodeType: 'text-input', text: 'editable original' } },
      { id: 'mpw', x: 100, y: 100, data: { nodeType: 'mpw', text: 'editable MPW input' } },
    ];
    const edges = [{ id: 'prompt-edge', source: 'text', target: 'mpw', data: { sourceHandle: 'prompt-out', targetHandle: 'prompt-in' } }];
    const saved = JSON.parse(JSON.stringify({ id: 'renderer-fixture', graphVersion: 1, nodes, edges }));
    const graph = f.runtime.mapSessionToGraph(saved);
    assert.deepEqual(graph.graphNodes.map(n => n.type), ['elementReferenceNode', 'imageNode', 'textNode', 'mpwNode']);
    assert.equal(graph.graphNodes[0].data.elementId, 'asset');
    assert.equal(graph.graphNodes[0].data.missing, false);
    assert.equal(graph.graphNodes[1].data.prompt, 'original image input');
    assert.equal(graph.graphNodes[2].data.text, 'editable original');
    assert.equal(graph.graphNodes[3].data.text, 'editable MPW input');
    assert.equal(graph.graphEdges[0].sourceHandle, 'prompt-out');
    assert.equal(graph.graphEdges[0].targetHandle, 'prompt-in');
  });
});

test('node branch keeps valid provider/model/size overrides through the shared request filter', async () => {
  await withJobTrackingUi(async (f: any) => {
    const store = setup(f);
    const node = { id: 'branch', type: 'imageNode', position: { x: 0, y: 0 }, data: {
      status: 'draft', prompt: 'branch override fixture', provider: 'grok', model: 'grok-imagine-image-2.0',
      size: '1536x1024', referenceImages: [], parentServerNodeId: null } };
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', activeSessionId: 'branch-session', activeSessionGraphVersion: 1, flushGraphSave: async () => {},
      graphNodes: [node], graphEdges: [], quality: 'medium', format: 'png', moderation: 'auto' });
    f.route('POST', '/api/runs', stopped);
    await store.getState().runGenerateNodeInPlace('branch');
    const submission = f.requests.find(r => r.method === 'POST').body;
    // The node's own lane stays in the saved node; the panel (still on the GPT lane) goes as the stand-in, and the submission overrides nothing per node.
    const own = store.getState().graphNodes[0].data;
    assert.deepEqual([own.provider, own.model, own.size], [node.data.provider, node.data.model, node.data.size]);
    assert.equal(submission.settings.provider, 'oauth');
    assert.equal(Object.hasOwn(submission, 'nodeRequests'), false);
    assert.deepEqual(submission.nodeInputs ?? {}, {});
    // The engine's filter, applied to the node's lane and the panel values that were submitted, keeps the node's provider, model and size
    // and retains Imagine 2.0 quality while dropping the options the Grok lane does not take.
    const payload = selectImageOptions(own.provider, own.model, { ...submission.settings, size: own.size });
    assert.equal(payload.provider, node.data.provider);
    assert.equal(payload.model, node.data.model);
    assert.equal(payload.size, node.data.size);
    assert.equal(payload.quality, 'medium');
    for (const unsupported of ['format', 'moderation']) assert.equal(Object.hasOwn(payload, unsupported), false);
  });
});
