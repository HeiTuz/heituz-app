import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withJobTrackingUi, loadJobTrackingUiRuntime, type JobTrackingUiFixture } from './_jobTrackingUiFixture.ts';
import { generatedSourceFilename } from '../ui/src/lib/generatedSource.ts';
import { getIncomingImageEdges } from '../ui/src/lib/nodeGraph.ts';
import { validateBatchDependencies } from '../ui/src/lib/nodeBatch.ts';
import type { SessionGraphNode, SessionGraphEdge } from '../ui/src/lib/api-sessions.ts';

const root = await mkdtemp('/tmp/imggen2-result-reopen-');
process.env.IMGGEN2_OFFLINE_PREVIEW = '1';
process.env.IMGGEN2_CONFIG_DIR = join(process.cwd(), '.offline-preview-data');
process.env.IMGGEN2_DB_PATH = join(root, 'sessions.sqlite');
process.env.DOTENV_CONFIG_PATH = join(root, 'empty.env');
await writeFile(process.env.DOTENV_CONFIG_PATH, '');
const { config } = await import('../config.js');
config.storage.dbPath = process.env.IMGGEN2_DB_PATH;
const db = await import('../lib/db.js');
const sessions = await import('../lib/sessionStore.js');
test.after(async () => { db.closeDb(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=';
const result = { image: png, url: '/generated/sets/source%20a.jpeg', filename: 'sets/source a.jpeg',
  prompt: 'Final generation prompt', composerPrompt: 'Composer input', userPrompt: 'Editable original input',
  provider: 'api' as const, model: 'gpt-5.4', size: '1024x1024', nodeId: null };

function wireSession(f: JobTrackingUiFixture, id: string) {
  f.route('PUT', `/api/sessions/${id}/graph`, request => {
    const payload = request.body as { nodes: SessionGraphNode[]; edges: SessionGraphEdge[] };
    return Response.json(sessions.saveGraph(id, { ...payload, expectedVersion: Number(request.headers.get('if-match')) }));
  });
  f.route('GET', `/api/sessions/${id}`, () => Response.json({ session: sessions.getSession(id) }));
  f.route('GET', '/api/history', () => Response.json({ items: [] }));
}

async function saveLibraryWorkflow(f: JobTrackingUiFixture, id: string) {
  const store = f.runtime.useAppStore;
  store.setState({ activeSessionId: id, activeSessionGraphVersion: 0, sessionLoading: false,
    graphNodes: [], graphEdges: [], referenceLimit: 4, prompt: 'Unrelated current draft' });
  const sourceId = store.getState().createRootNodeFromHistoryItem(result);
  const childId = store.getState().addChildNode(sourceId);
  store.getState().updateNodePrompt(childId, 'Editable child instruction');
  store.getState().addNodeReferenceDataUrl(sourceId, png);
  store.getState().addNodeReferenceDataUrl(childId, png);
  const edges = structuredClone(store.getState().graphEdges);
  await store.getState().flushGraphSave('manual');
  assert.equal(store.getState().activeSessionGraphVersion, 1);
  assert.equal(store.getState().prompt, 'Unrelated current draft');
  const saved = sessions.getSession(id)!;
  assert.equal(saved.nodes.length, 2);
  assert.equal(saved.nodes.find(node => node.id === sourceId)?.data.referenceImages, undefined,
    'references intentionally persist in browser storage, separately from graph JSON');
  return { sourceId, childId, edges };
}

async function reopenBrowserStorage(f: JobTrackingUiFixture) {
  const snapshot = join(root, 'browser-storage.json');
  await writeFile(snapshot, JSON.stringify([...f.storage.values]));
  const StorageConstructor = f.storage.constructor as new () => Storage;
  const storage = new StorageConstructor();
  storage.clear();
  const values = JSON.parse(await readFile(snapshot, 'utf8')) as Array<[string, string]>;
  for (const [key, value] of values) storage.setItem(key, value);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  assert.notEqual(storage, f.storage);
}

test('library original survives SQLite close/reopen and fresh UI/store with references and image input; zero generation', async () => {
  await withJobTrackingUi(async f => {
    const session = sessions.createSession({ title: 'Temporary library reopen fixture' });
    wireSession(f, session.id);
    const before = await saveLibraryWorkflow(f, session.id);
    const oldConnection = db.getDb();
    db.closeDb();
    await reopenBrowserStorage(f);
    const restarted = await loadJobTrackingUiRuntime();
    const store = restarted.useAppStore;
    assert.notEqual(store, f.runtime.useAppStore);
    store.setState({ activeSessionId: null, activeSessionGraphVersion: null,
      graphNodes: [], graphEdges: [], sessionLoading: false });
    await store.getState().switchSession(session.id);
    assert.notEqual(db.getDb(), oldConnection);
    const state = store.getState();
    assert.equal(state.activeSessionId, session.id);
    assert.equal(state.activeSessionGraphVersion, 1);
    assert.equal(state.sessionLoading, false);
    assert.equal(state.graphNodes.length, 2);
    const source = state.graphNodes.find(node => node.id === before.sourceId)!;
    const child = state.graphNodes.find(node => node.id === before.childId)!;
    assert.equal(source.data.imageUrl, result.url);
    assert.equal(source.data.provider, result.provider);
    assert.equal(source.data.model, result.model);
    assert.equal(source.data.size, result.size);
    assert.equal(source.data.prompt, result.userPrompt);
    assert.equal(source.data.serverNodeId, null);
    assert.deepEqual(source.data.referenceImages, [png]);
    assert.equal(child.data.prompt, 'Editable child instruction');
    assert.deepEqual(child.data.referenceImages, [png]);
    assert.deepEqual(state.graphEdges, before.edges);
    assert.deepEqual(getIncomingImageEdges(state.graphNodes, state.graphEdges, before.childId), before.edges);
    assert.equal(generatedSourceFilename(source.data.imageUrl), 'sets/source a.jpeg');
    assert.deepEqual(validateBatchDependencies(state.graphNodes, state.graphEdges, [before.childId]), []);
    store.getState().updateNodePrompt(before.childId, 'Edited after reopen');
    assert.equal(store.getState().graphNodes.find(node => node.id === before.childId)?.data.prompt, 'Edited after reopen');
    await store.getState().flushGraphSave('manual');
    assert.equal(sessions.getSession(session.id)?.nodes.find(node => node.id === before.childId)?.data.prompt, 'Edited after reopen');
    assert.ok(f.requests.every(request => request.method === 'GET' || request.method === 'PUT'));
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
  });
});
