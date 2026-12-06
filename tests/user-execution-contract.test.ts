import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { batchNode } from './_nodeBatchFixture.ts';
import type { ExecuteDialogModel } from '../ui/src/lib/runPlanDialogModel.ts';

test('explicit node execution discloses per-node targets/settings; cancel sends nothing, and with no dialog the answer is no', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna' });
    const node = batchNode('source', true, { provider: 'gemini-api', model: 'node-model', size: '1536x1024' });
    const models: ExecuteDialogModel[] = [];
    const accepted = await f.runtime.confirmNodeExecutionAsync([node], store.getState(), async model => { models.push(model); return false; });
    assert.equal(accepted, false);
    const [row] = models[0].rows;
    assert.deepEqual([row.nodeId, row.provider, row.model, row.size, row.prompt], ['source', 'gemini-api', 'node-model', '1536x1024', 'source prompt']);
    assert.equal(models[0].variant, 'execute');
    assert.equal(await f.runtime.confirmNodeExecutionAsync([node], store.getState()), false, 'no dialog on screen: no');
    assert.equal(f.requests.length, 0);
    assert.equal(node.data.serverNodeId, 'source-old');
  });
});

test('batch disclosure excludes prompt/Element inputs and completed results from missing-only execution', async () => {
  await withJobTrackingUi(async f => {
    const ready = batchNode('ready'), failed = batchNode('failed', true, { status: 'error', imageUrl: null });
    const input = { ...batchNode('input'), type: 'textInputNode', data: { ...batchNode('input').data, nodeType: 'text-input' as const } };
    const element = { ...batchNode('element'), type: 'elementReferenceNode' };
    assert.deepEqual(f.runtime.executionTargets([ready, failed, input, element], true).map(node => node.id), ['failed']);
    assert.deepEqual(f.runtime.executionTargets([ready, failed, input, element], false).map(node => node.id), ['ready', 'failed']);
  });
});

test('failed node request is not replayed; separate explicit runs use new IDs and retain old result', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    f.runtime.useMpwStore.setState({ enabled: false });
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', videoModelSelected: false,
      activeSessionId: 'fixture-session', activeSessionGraphVersion: 1, graphNodes: [batchNode('source')], graphEdges: [], inFlight: [],
      activeGenerations: 0, startInFlightPolling() {}, scheduleGraphSave() {}, flushGraphSave: async () => {},
      showToast() {} });
    f.runtime.ensureConnected(); f.openStream();
    f.route('POST', '/api/runs', () => Response.json({ error: { code: 'FAKE_FAILURE', message: 'fixture failure' } }, { status: 500 }));
    await store.getState().runGenerateNodeInPlace('source');
    const first = f.requests.filter(request => request.method === 'POST' && request.url.endsWith('/api/runs'));
    assert.equal(first.length, 1);
    assert.equal(store.getState().graphNodes[0].data.imageUrl, '/generated/source-old.png');
    await store.getState().runGenerateNodeInPlace('source');
    const requests = f.requests.filter(request => request.method === 'POST' && request.url.endsWith('/api/runs'));
    assert.equal(requests.length, 2);
    assert.notEqual((requests[0].body as { requestId: string }).requestId, (requests[1].body as { requestId: string }).requestId);
    assert.equal(store.getState().graphNodes[0].data.serverNodeId, 'source-old');
    assert.equal(store.getState().graphNodes[0].data.imageUrl, '/generated/source-old.png');
  });
});
