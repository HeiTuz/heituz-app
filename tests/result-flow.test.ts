import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { generatedSourceFilename } from '../ui/src/lib/generatedSource.ts';
import { validateBatchDependencies } from '../ui/src/lib/nodeBatch.ts';

/** What a library tile hands the result actions: its own surface, and the edit session the app opens (the tile's edit is the dictionary's `editCanvas`). */
const tileDeps = (f: { runtime: { useEditSession: { getState(): { open(item: unknown, options: unknown): Promise<unknown> } } } }) => ({
  t: (key: string) => key, surface: 'libraryTile' as const, offerTarget() {},
  openEditSession: (item: unknown, options: unknown) => f.runtime.useEditSession.getState().open(item, options),
});

const result = { image: 'data:image/png;base64,preview-only', url: '/generated/sets/source%20a.jpeg',
  filename: 'sets/source a.jpeg', prompt: 'Final generation prompt', composerPrompt: 'Editable composer input',
  userPrompt: 'Editable original input', provider: 'api' as const, model: 'gpt-5.4', size: '1024x1024', nodeId: null };

test('library edit selects the chosen original and reveals the existing editor without generation or draft changes', async () => {
  await withJobTrackingUi(async f => {
    // The fixture's window has an address but no history; moving to a screen writes the screen into the hash.
    const win = globalThis.window as unknown as { history?: unknown };
    win.history ??= { replaceState() {} };
    const store = f.runtime.useAppStore;
    store.setState({ prompt: 'Current draft', insertedPrompts: [], history: [result], currentImage: null,
      uiMode: 'library' });
    f.runtime.useEditSession.setState({ session: null });
    await f.runtime.runResultAction('editCanvas', result, tileDeps(f) as never);
    const state = store.getState();
    assert.equal(state.currentImage?.url, result.url);
    assert.equal(state.currentImage?.prompt, 'Final generation prompt');
    assert.equal(state.prompt, 'Current draft');
    const session = f.runtime.useEditSession.getState().session;
    assert.equal(session?.surface, 'canvas');
    assert.equal(session?.origin, 'library');
    assert.equal(session?.target.url, result.url);
    assert.equal(state.uiMode, 'classic');
    assert.equal(f.requests.length, 0);
    assert.equal(result.image, 'data:image/png;base64,preview-only');
  });
});

test('library edit asks the screen being left first: a refused leave changes nothing', async () => {
  await withJobTrackingUi(async f => {
    const win = globalThis.window as unknown as { history?: unknown };
    win.history ??= { replaceState() {} };
    const store = f.runtime.useAppStore;
    store.setState({ history: [result], currentImage: null, uiMode: 'photo-edit' });
    f.runtime.useEditSession.setState({ session: null });
    const off = f.runtime.setLeaveGuard(async () => false);
    await f.runtime.runResultAction('editCanvas', result, tileDeps(f) as never);
    off();
    assert.equal(store.getState().uiMode, 'photo-edit');
    assert.equal(store.getState().currentImage, null);
    assert.equal(f.runtime.useEditSession.getState().session, null);
  });
});

test('library result creates a node with original URL/provider/editable input; explicit child execution reuses the source file', async () => {
  await withJobTrackingUi(async f => {
    const store = f.runtime.useAppStore;
    f.runtime.useMpwStore.setState({ enabled: false });
    store.setState({ provider: 'oauth', imageModel: 'gpt-6-luna', videoModelSelected: false,
      activeSessionId: 'result-flow', activeSessionGraphVersion: 1, graphNodes: [], graphEdges: [], prompt: 'Current draft', history: [result],
      inFlight: [], activeGenerations: 0, startInFlightPolling() {}, scheduleGraphSave() {},
      flushGraphSave: async () => {}, showToast() {} });
    const rootId = store.getState().createRootNodeFromHistoryItem(result);
    const root = store.getState().graphNodes.find(node => node.id === rootId)!;
    assert.equal(root.data.imageUrl, result.url);
    assert.equal(root.data.provider, 'api');
    assert.equal(root.data.prompt, 'Editable original input');
    assert.equal(store.getState().prompt, 'Current draft');
    const childId = store.getState().addChildNode(rootId);
    store.getState().updateNodePrompt(childId, 'Edit this original');
    assert.equal(f.requests.length, 0, 'context movement must not start generation');
    assert.deepEqual(validateBatchDependencies(store.getState().graphNodes, store.getState().graphEdges, [childId]), []);
    f.runtime.ensureConnected(); f.openStream();
    f.route('POST', '/api/runs', request => {
      const body = request.node as { parentNodeId: string | null; externalSrc: string; prompt: string };
      assert.equal(body.parentNodeId, null);
      assert.equal(body.externalSrc, 'sets/source a.jpeg');
      assert.equal(body.prompt, 'Edit this original');
      return Response.json({ error: { code: 'FAKE_STOP', message: 'No model called' } }, { status: 400 });
    });
    await store.getState().runGenerateNodeInPlace(childId);
    assert.equal(f.requests.filter(request => request.method === 'POST' && request.url.endsWith('/api/runs')).length, 1);
    assert.equal(store.getState().graphNodes.find(node => node.id === rootId)?.data.imageUrl, result.url);
    assert.equal(store.getState().graphNodes.find(node => node.id === rootId)?.data.prompt, 'Editable original input');
    assert.equal(store.getState().history[0].prompt, 'Final generation prompt');
  });
});

test('node source fallback accepts generated image files and blocks remote, traversal, malformed and video paths', () => {
  assert.equal(generatedSourceFilename('/generated/sets/source%20a.jpeg'), 'sets/source a.jpeg');
  for (const src of ['https://example.invalid/x.png', '/generated/%2e%2e/x.png', '/generated/x%00.png', '/generated/%ZZ.png', '/generated/x.mp4']) {
    assert.equal(generatedSourceFilename(src), null);
  }
});
