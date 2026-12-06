import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';

const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
test('existing inflight/node state preserves separate KIE IDs through reconciliation, persistence, and saved history', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    const nodes = ['a', 'b'].map(id => ({ id, type: 'imageNode', position: { x: 0, y: 0 }, data: {
      clientId: id, prompt: `Prompt ${id}`, serverNodeId: null, parentServerNodeId: null,
      imageUrl: null, status: 'pending', pendingRequestId: `job-${id}` } })) as any;
    store.setState({ uiMode: 'node', activeSessionId: 'session', graphNodes: nodes, graphEdges: [], inFlight: [], activeGenerations: 0 });
    const jobs = ['a', 'b'].map(id => ({ requestId: `job-${id}`, kind: 'node', prompt: `Prompt ${id}`, startedAt: Date.now(), phase: 'streaming',
      meta: { sessionId: 'session', clientNodeId: id, kie: { taskId: `task-${id}`, state: 'accepted' } } }));
    f.route('GET', '/api/inflight', () => json({ jobs, terminalJobs: [] }));
    await f.runtime.reconcileInflightImpl(store.setState, store.getState);
    for (const id of ['a', 'b']) {
      assert.equal(store.getState().inFlight.find(job => job.id === `job-${id}`)?.kieTaskId, `task-${id}`);
      assert.equal(store.getState().graphNodes.find(node => node.id === id)?.data.kieTaskId, `task-${id}`);
      assert.equal(f.runtime.loadInFlight({ includeExpired: true }).find(job => job.id === `job-${id}`)?.kieTaskId, `task-${id}`);
    }
    const saved = f.runtime.mapSessionToGraph({ id: 'session', nodes: store.getState().graphNodes.map(n => ({ id: n.id, x: 0, y: 0, data: n.data })), edges: [], graphVersion: 1 } as any);
    assert.equal(saved.graphNodes[1].data.kieTaskId, 'task-b');
    f.route('GET', '/api/history', () => json({ items: ['a', 'b'].map(id => ({ filename: `${id}.png`, url: `/generated/${id}.png`,
      createdAt: Date.now(), provider: 'kie', sessionId: 'session', clientNodeId: id, requestId: `job-${id}`,
      kie: { taskId: `task-${id}`, state: 'success' } })) }));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    for (const id of ['a', 'b']) {
      const node = store.getState().graphNodes.find(node => node.id === id)!;
      assert.equal(node.data.status, 'ready'); assert.equal(node.data.kieTaskId, `task-${id}`);
      assert.equal(node.data.kieTaskState, 'success'); assert.equal(node.data.imageUrl, `/generated/${id}.png`);
    }
    assert.ok(f.requests.every(request => request.method === 'GET'), 'reconciliation must not generate anything');
  });
});

test('submission unknown explains no automatic resubmission through the existing toast and tracking path', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    store.setState({ uiMode: 'classic', activeSessionId: null, graphNodes: [], inFlight: [{ id: 'unknown', prompt: 'Keep draft', startedAt: Date.now() }], activeGenerations: 1 });
    f.route('GET', '/api/inflight', () => json({ jobs: [], terminalJobs: [{ requestId: 'unknown', kind: 'classic',
      status: 'error', startedAt: Date.now(), errorCode: 'KIE_SUBMISSION_UNKNOWN', httpStatus: 409,
      meta: { kie: { taskId: null, state: 'unknown', autoResubmit: false } } }] }));
    await f.runtime.reconcileInflightImpl(store.setState, store.getState);
    assert.equal(store.getState().inFlight.length, 0);
    assert.match(store.getState().toast?.message ?? '', /Check the existing job before generating again|새로 생성하지 말고 작업 상태를 확인/);
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
  });
});
