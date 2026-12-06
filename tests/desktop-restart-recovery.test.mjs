import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { withJobTrackingUi, loadJobTrackingUiRuntime } from './_jobTrackingUiFixture.ts';

const root = await mkdtemp('/tmp/imggen2-restart-fixture-');
process.env.IMGGEN2_OFFLINE_PREVIEW = '1';
process.env.IMGGEN2_CONFIG_DIR = join(process.cwd(), '.offline-preview-data');
process.env.IMGGEN2_DB_PATH = join(root, 'sessions.sqlite');
process.env.DOTENV_CONFIG_PATH = join(root, 'empty.env');
await writeFile(process.env.DOTENV_CONFIG_PATH, '');
const { config } = await import('../config.js');
config.storage.dbPath = process.env.IMGGEN2_DB_PATH;
const { closeDb } = await import('../lib/db.js');
const sessions = await import('../lib/sessionStore.js');
const { newNodeId, saveNode, loadNodeMeta } = await import('../lib/nodeStore.js');
const { getHistoryIndex, invalidateHistoryIndex } = await import('../lib/historyIndex.js');
test.after(async () => { closeDb(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test('new versions retain original bytes and final-only metadata; duplicate output IDs cannot overwrite', async () => {
  const generatedDir = join(root, 'generated');
  const first = newNodeId(), second = newNodeId();
  const b64 = (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2168b0' } }).png().toBuffer()).toString('base64');
  await saveNode(root, { nodeId: first, b64, generatedDir, meta: { prompt: 'First final prompt', userPrompt: 'First final prompt', requestId: 'version-1' } });
  const original = await readFile(join(generatedDir, `${first}.png`));
  const originalMeta = await readFile(join(generatedDir, `${first}.png.json`));
  await saveNode(root, { nodeId: second, b64, generatedDir, meta: { prompt: 'Second final prompt', userPrompt: 'Second final prompt', parentNodeId: first, requestId: 'version-2' } });
  assert.notEqual(first, second);
  assert.deepEqual(await readFile(join(generatedDir, `${first}.png`)), original);
  await assert.rejects(saveNode(root, { nodeId: first, b64, generatedDir, meta: { prompt: 'MUST NOT OVERWRITE' } }), { code: 'EEXIST' });
  assert.deepEqual(await readFile(join(generatedDir, `${first}.png`)), original);
  assert.deepEqual(await readFile(join(generatedDir, `${first}.png.json`)), originalMeta);
  invalidateHistoryIndex();
  const freshIndex = await import(`../lib/historyIndex.js?restart=${Date.now()}`);
  const { rows } = await freshIndex.getHistoryIndex(generatedDir);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.requestId === 'version-2').prompt, 'Second final prompt');
  assert.equal((await loadNodeMeta(root, second, 'png', generatedDir)).parentNodeId, first);
  await writeFile(join(generatedDir, 'reserved.png.json'), 'ORIGINAL SIDECAR');
  await assert.rejects(saveNode(root, { nodeId: 'reserved', b64, generatedDir, meta: {} }), { code: 'EEXIST' });
  assert.equal(await readFile(join(generatedDir, 'reserved.png.json'), 'utf8'), 'ORIGINAL SIDECAR');
  await assert.rejects(readFile(join(generatedDir, 'reserved.png')), { code: 'ENOENT' });
  const races = await Promise.allSettled(['winner-a', 'winner-b'].map(prompt => saveNode(root, { nodeId: 'raced', b64, generatedDir, meta: { prompt } })));
  assert.equal(races.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal(races.find(outcome => outcome.status === 'rejected').reason.code, 'EEXIST');
});

test('workflow text, typed ports, node models and overrides survive actual DB reopen and fresh UI runtime', async () => {
  await withJobTrackingUi(async f => {
    const session = sessions.createSession({ title: 'Restart fixture' });
    const store = f.runtime.useAppStore;
    const nodes = [
      { id: 'text', type: 'textNode', position: { x: 10, y: 20 }, data: { nodeType: 'text-input', prompt: 'Editable original text' } },
      { id: 'mpw', type: 'mpwNode', position: { x: 310, y: 20 }, data: { nodeType: 'mpw', prompt: '', mpwEnabled: true, mpwEngine: 'claude', mpwModel: 'fixture-text-model', workflowOutput: 'RUNTIME_ONLY', workflowPhase: 'preparing' } },
      { id: 'image', type: 'imageNode', position: { x: 610, y: 20 }, data: { prompt: '', model: 'fixture-image-model', provider: 'oauth', status: 'pending', pendingRequestId: 'interrupted', recoveryRequestId: 'interrupted', pendingStartedAt: 123 } },
    ];
    const edges = [{ id: 'a', source: 'text', target: 'mpw', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' }, { id: 'b', source: 'mpw', target: 'image', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' }];
    store.setState({ activeSessionId: session.id, activeSessionGraphVersion: 0, sessionLoading: false, graphNodes: nodes, graphEdges: edges });
    f.route('PUT', `/api/sessions/${session.id}/graph`, request => {
      const graphVersion = sessions.saveGraph(session.id, request.body);
      return Response.json({ graphVersion });
    });
    f.runtime.scheduleGraphSaveImpl(store.getState, store.setState);
    await f.runtime.flushGraphSaveImpl(store.getState, store.setState);
    closeDb();
    const restored = sessions.getSession(session.id);
    assert.ok(!JSON.stringify(restored).includes('RUNTIME_ONLY'));
    const freshUi = await loadJobTrackingUiRuntime();
    const graph = freshUi.mapSessionToGraph(restored);
    assert.equal(graph.graphNodes.find(n => n.id === 'text').data.prompt, 'Editable original text');
    assert.equal(graph.graphNodes.find(n => n.id === 'mpw').type, 'mpwNode');
    assert.equal(graph.graphNodes.find(n => n.id === 'mpw').data.mpwModel, 'fixture-text-model');
    assert.equal(graph.graphNodes.find(n => n.id === 'mpw').data.mpwEngine, 'claude');
    assert.deepEqual(graph.graphNodes.find(n => n.id === 'text').position, { x: 10, y: 20 });
    const image = graph.graphNodes.find(n => n.id === 'image').data;
    assert.equal(image.model, 'fixture-image-model');
    assert.equal(image.status, 'empty');
    assert.equal(image.recoveryRequestId, 'interrupted');
    assert.equal(image.imageUrl, null);
    assert.equal(graph.graphEdges[0].targetHandle, 'prompt-in');
  });
});

test('interrupted generation cannot recover an older result for the same client node', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    store.setState({ activeSessionId: 'session', activeSessionGraphVersion: 1, sessionLoading: false, graphEdges: [], graphNodes: [{ id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, data: { prompt: 'New request', status: 'empty', imageUrl: null, serverNodeId: null, recoveryRequestId: 'new-request', pendingStartedAt: null } }] });
    const old = { url: '/generated/old.png', nodeId: 'old', sessionId: 'session', clientNodeId: 'image', requestId: 'old-request', createdAt: 1 };
    f.route('GET', '/api/history', () => Response.json({ items: [old] }));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(store.getState().graphNodes[0].data.status, 'empty');
    assert.equal(store.getState().graphNodes[0].data.recoveryRequestId, 'new-request');
    f.route('GET', '/api/history', () => Response.json({ items: [old, { ...old, url: '/generated/new.png', nodeId: 'new', requestId: 'new-request', createdAt: 2 }] }));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(store.getState().graphNodes[0].data.imageUrl, '/generated/new.png');
    assert.equal(store.getState().graphNodes[0].data.status, 'ready');
    const previous = store.getState().graphNodes[0];
    store.setState({ graphNodes: [{ ...previous, data: { ...previous.data, imageUrl: null, serverNodeId: null, recoveryRequestId: null, status: 'empty' } }] });
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(store.getState().graphNodes[0].data.imageUrl, '/generated/old.png');
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
});

test('fresh job service preserves interrupted identity and terminal states without claiming completion', async () => {
  const jobs = await import('../lib/inflight.js');
  jobs.startJob({ requestId: 'job-completed', kind: 'node', prompt: 'Final prompt' });
  jobs.finishJob('job-completed');
  jobs.startJob({ requestId: 'job-canceled', kind: 'node' });
  jobs.abortJob('job-canceled');
  jobs.startJob({ requestId: 'job-interrupted', kind: 'node' });
  jobs.setJobPhase('job-interrupted', 'streaming');
  closeDb();
  const fresh = await import(`../lib/inflight.js?restart=${Date.now()}`);
  const terminal = fresh.listTerminalJobs();
  assert.equal(terminal.find(job => job.requestId === 'job-completed').status, 'completed');
  assert.equal(terminal.find(job => job.requestId === 'job-canceled').status, 'canceled');
  assert.ok(!terminal.some(job => job.requestId === 'job-interrupted'));
  assert.equal(fresh.listJobs().find(job => job.requestId === 'job-interrupted').phase, 'streaming');
  assert.deepEqual(fresh.startJob({ requestId: 'job-interrupted', kind: 'node' }), { ok: false, code: 'REQUEST_ID_IN_USE' });
  fresh.purgeStaleJobs(Date.now() + config.inflight.ttlMs + 1);
  const expired = fresh.listTerminalJobs().find(job => job.requestId === 'job-interrupted');
  assert.equal(expired.status, 'error');
  assert.equal(expired.errorCode, 'JOB_TRACKING_TIMEOUT');
});
