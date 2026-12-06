import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { selectImageOptions } from '../lib/engine/request/options.ts';

const stale = { quality: 'max', size: '1536x1024', format: 'webp', moderation: 'low',
  imageToolModel: 'gpt-image-2.5-flare', reasoningEffort: 'max', webSearchEnabled: true };
const stopped = () => Response.json({ error: { code: 'FAKE_STOP', message: 'No model called' } }, { status: 400 });
function setup(f) {
  const store = f.runtime.useAppStore;
  f.runtime.useMpwStore.setState({ enabled: false });
  store.setState({ prompt: 'fake option check', insertedPrompts: [], referenceImages: [],
    startInFlightPolling() {}, showToast() {}, activeGenerations: 0, inFlight: [], multimode: false, videoModelSelected: false, ...stale });
  return store;
}

test('Codex size stays a request with unverified output, and stale API renderer/quality are filtered', async () => {
  await withJobTrackingUi(async f => {
    const { imageRequestOptions, imageOptionSupport } = f.runtime;
    const output = imageRequestOptions('oauth', 'gpt-6-luna', stale);
    assert.equal(output.size, stale.size);
    assert.equal(output.quality, 'medium');
    assert.equal(output.imageToolModel, undefined);
    assert.equal(imageOptionSupport('oauth', 'gpt-6-luna').contract.size, 'unverified-output');
    assert.equal(imageRequestOptions('api', 'gpt-6-luna', stale).quality, 'max');
    assert.equal(imageOptionSupport('api', 'unknown').has('size'), false);
    assert.equal(imageRequestOptions('api', 'gpt-6-luna', { ...stale, imageToolModel: 'invalid' }).quality, 'medium');
    // G4 (bundle C): the server filter reads the same spec the UI and node step read. The account Grok lane keeps the
    // quality a request names and defaults to `medium`, the best xAI takes for grok-imagine-image-2.0.
    assert.equal(selectImageOptions('grok', 'grok-imagine-image-2.0', { quality: 'auto' }).quality, 'medium');
    assert.equal(selectImageOptions('grok', 'grok-imagine-image-2.0', { quality: 'medium' }).quality, 'medium');
    assert.equal(selectImageOptions('grok', 'grok-imagine-image-2.0', { quality: 'high' }).quality, 'high');
  });
});

test('classic generation after provider change does not send stale GPT options', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    store.setState({ provider: 'grok', imageModel: 'grok-imagine-image-2.0' });
    f.route('POST', '/api/generate', stopped);
    await store.getState().runGenerate();
    const request = f.requests.find(r => r.method === 'POST');
    assert.ok(request);
    assert.equal(request.body.provider, 'grok');
    assert.equal(request.body.quality, 'medium', 'a stale GPT max quality is outside the Grok account lane\'s list, so the request carries its default medium');
    for (const key of ['format', 'moderation', 'reasoningEffort', 'imageToolModel']) assert.equal(Object.hasOwn(request.body, key), false, key);
    assert.equal(request.body.webSearchEnabled, true);
  });
});

test('reopened node branch normalizes old model and drops unsupported inherited options', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    const node = JSON.parse(JSON.stringify({ id: 'saved-image', type: 'imageNode', position: { x: 0, y: 0 }, data: {
      status: 'draft', prompt: 'saved branch', provider: 'gemini-api', model: 'gpt-6-luna', size: '1536x1024', parentServerNodeId: null, referenceImages: [] } }));
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', graphNodes: [node], graphEdges: [], activeSessionId: 'image-options', activeSessionGraphVersion: 1, async flushGraphSave() {} });
    f.route('POST', '/api/nodes/generate', stopped);
    f.route('POST', '/api/runs', stopped);
    await store.getState().runGenerateNodeInPlace('saved-image');
    const request = f.requests.find(r => r.method === 'POST');
    assert.ok(request);
    // The app sends its panel (still on the GPT lane, with GPT options) and the saved node keeps its own lane; the engine builds the
    // request from the two with its option filter, which is where the old model is normalized and the inherited options are dropped.
    const own = store.getState().graphNodes[0].data;
    assert.deepEqual([own.provider, own.model, own.size], ['gemini-api', 'gpt-6-luna', '1536x1024'], 'the saved node is not rewritten');
    assert.equal(request.body.settings.provider, 'oauth');
    assert.equal(Object.hasOwn(request.body, 'nodeRequests'), false);
    assert.deepEqual(request.body.nodeInputs ?? {}, {});
    const sent = selectImageOptions(own.provider, own.model, { ...request.body.settings, size: own.size });
    assert.equal(sent.provider, 'gemini-api');
    assert.notEqual(sent.model, 'gpt-6-luna');
    assert.equal(sent.size, '1536x1024');
    for (const key of ['quality', 'format', 'moderation', 'reasoningEffort', 'webSearchEnabled', 'imageToolModel']) assert.equal(Object.hasOwn(sent, key), false, key);
  });
});

test('reopened KIE node drops a previous model size without rewriting saved workflow settings', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    const model = 'gpt-image-2-text-to-image';
    const oldSize = 'kie-sunburst:1:1:2K:transparent';
    const node = { id: 'changed-kie-model', type: 'imageNode', position: { x: 0, y: 0 }, data: {
      status: 'draft', prompt: 'saved original input', provider: 'kie', model, size: oldSize,
      parentServerNodeId: null, referenceImages: [] } };
    store.setState({ provider: 'kie', imageModel: model, graphNodes: [node], graphEdges: [], activeSessionId: 'image-options', activeSessionGraphVersion: 1, async flushGraphSave() {} });
    f.route('POST', '/api/nodes/generate', stopped);
    f.route('POST', '/api/runs', stopped);
    await store.getState().runGenerateNodeInPlace(node.id);
    const request = f.requests.find(r => r.method === 'POST');
    assert.ok(request);
    assert.equal(Object.hasOwn(request.body, 'nodeRequests'), false);
    assert.deepEqual(request.body.nodeInputs ?? {}, {}, 'the old size is not sent as an override either');
    // The engine's option filter, applied to what the app submitted and what the node holds, drops the size of the previous model.
    const own = store.getState().graphNodes.find(n => n.id === node.id).data;
    const sent = selectImageOptions(own.provider, own.model, { ...request.body.settings, size: own.size });
    assert.equal(sent.model, model);
    assert.equal(Object.hasOwn(sent, 'size'), false);
    for (const key of ['quality', 'format', 'moderation', 'reasoningEffort', 'imageToolModel']) {
      assert.equal(Object.hasOwn(sent, key), false, key);
    }
    const saved = store.getState().graphNodes.find(n => n.id === node.id);
    assert.equal(saved.data.size, oldSize);
    assert.equal(saved.data.prompt, 'saved original input');
  });
});
