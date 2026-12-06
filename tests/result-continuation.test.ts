import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import type { TestContext } from 'node:test';

const reference = 'data:image/png;base64,cHJldmlvdXM=';
function installReader(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  class Reader {
    result: string | null = null;
    onload: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then(bytes => {
        this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
        this.onload?.();
      });
    }
  }
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: Reader });
  t.after(() => previous ? Object.defineProperty(globalThis, 'FileReader', previous) : Reflect.deleteProperty(globalThis, 'FileReader'));
}

/** What a library tile hands the result actions for a variation: the dictionary's own `vary` (nothing else of the deps is read). */
const varyDeps = () => ({ t: (key: string) => key, surface: 'libraryTile' as const, openEditSession: async () => {}, offerTarget() {} }) as never;

function setup(f) {
  const store = f.runtime.useAppStore;
  store.setState({ prompt: 'Unfinished editable draft', insertedPrompts: [], trayItems: [],
    provider: 'oauth', imageModel: 'gpt-6-luna', videoModelSelected: false });
  store.getState().addReferenceDataUrl(reference);
  return store;
}
test('embedded clean image bytes are prepared without a fetch request', async t => {
  installReader(t);
  await withJobTrackingUi(async f => {
    const source = `data:image/png;base64,${Buffer.from('synthetic clean PNG bytes').toString('base64')}`;
    assert.equal(await f.runtime.compressReferenceSource(source), source);
    assert.deepEqual(f.requests, []);
  });
});
test('failed continuation leaves the editable draft and previous references intact', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    const before = store.getState();
    f.route('GET', '/generated/missing.png', () => new Response('missing', { status: 404 }));
    await assert.rejects(f.runtime.continueFromItem({ image: '/generated/missing.png', prompt: 'Final used prompt' }));
    assert.equal(store.getState().prompt, before.prompt);
    assert.deepEqual(store.getState().trayItems, before.trayItems);
    assert.deepEqual(store.getState().referenceImages, before.referenceImages);
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
});

test('prepared continuation replaces references once using the full original and retains result metadata', async t => {
  installReader(t);
  await withJobTrackingUi(async f => {
    const store = setup(f);
    const item = { image: 'data:image/png;base64,preview', url: '/generated/original.png',
      filename: 'original.png', prompt: 'Final used prompt', userPrompt: 'Editable original input' };
    const original = structuredClone(item);
    f.route('GET', '/generated/original.png', () => new Response('full original', { headers: { 'Content-Type': 'image/png' } }));
    assert.deepEqual(await f.runtime.continueFromItem(item), { ok: true, isVideo: false, hasPrompt: true });
    assert.equal(store.getState().prompt, 'Final used prompt');
    assert.deepEqual(store.getState().referenceImages, [`data:image/png;base64,${Buffer.from('full original').toString('base64')}`]);
    assert.equal(store.getState().trayItems.length, 1);
    assert.deepEqual(item, original);
    assert.deepEqual(f.requests.map(request => request.method), ['GET']);
  });
});

test('typing while an original loads cancels continuation without overwriting the newer draft or references', async t => {
  installReader(t);
  await withJobTrackingUi(async f => {
    const store = setup(f), beforeRefs = store.getState().trayItems;
    const deferred = f.defer<Response>();
    f.route('GET', '/generated/slow.png', () => deferred.promise);
    const pending = f.track(f.runtime.continueFromItem({ image: '/generated/slow.png', prompt: 'Final used prompt' }));
    const rejected = assert.rejects(pending, /draft changed/i);
    store.getState().setPrompt('New typed input');
    deferred.resolve(new Response('full original', { headers: { 'Content-Type': 'image/png' } }));
    await rejected;
    assert.equal(store.getState().prompt, 'New typed input');
    assert.deepEqual(store.getState().trayItems, beforeRefs);
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
});

test('an unsupported reference lane blocks before changing inputs or reading an original', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f), before = store.getState();
    store.setState({ activeReferenceLimit: () => 0 });
    await assert.rejects(f.runtime.continueFromItem({ image: '/generated/original.png', prompt: 'Final used prompt' }), /tray cannot accept/);
    assert.equal(store.getState().prompt, before.prompt);
    assert.deepEqual(store.getState().trayItems, before.trayItems);
    assert.equal(f.requests.length, 0);
  });
});

test('library continuation reveals the chosen original only after preparation succeeds; failure keeps its context', async t => {
  installReader(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : Reflect.deleteProperty(globalThis, 'document'));
  await withJobTrackingUi(async f => {
    const store = setup(f);
    store.setState({ uiMode: 'library', currentImage: null });
    const item = { image: 'data:image/png;base64,preview', url: '/generated/original.png', filename: 'original.png', prompt: 'Final used prompt' };
    f.route('GET', '/generated/original.png', () => new Response('original', { headers: { 'Content-Type': 'image/png' } }));
    // The draft and the reference the tray holds would be replaced: the user is asked first, and a no changes nothing.
    const asked: string[] = [], answers = [false, true, true];
    const detach = f.runtime.attachConfirmHost();
    const unsubscribe = f.runtime.subscribeConfirm(() => {
      const model = f.runtime.currentConfirm();
      if (model) { asked.push(model.variant === 'notice' ? `notice:${model.kind}` : model.variant); f.runtime.settleConfirm(answers.shift()!); }
    });
    t.after(() => { unsubscribe(); detach(); });
    await f.runtime.runResultAction('vary', item, varyDeps());
    assert.deepEqual(asked, ['notice:replaceDraft']);
    assert.equal(store.getState().uiMode, 'library');
    assert.equal(store.getState().prompt, 'Unfinished editable draft');
    assert.equal(f.requests.length, 0, 'a no loads nothing');
    await f.runtime.runResultAction('vary', item, varyDeps());
    assert.equal(store.getState().uiMode, 'classic', 'the library hands over to the create screen');
    assert.equal(store.getState().currentImage?.url, item.url);
    assert.equal(store.getState().prompt, item.prompt);
    store.setState({ uiMode: 'library' });
    const before = store.getState();
    f.route('GET', '/generated/missing.png', () => new Response('missing', { status: 404 }));
    await f.runtime.runResultAction('vary', { ...item, url: '/generated/missing.png' }, varyDeps());
    assert.equal(store.getState().uiMode, 'library', 'a failed preparation keeps the library on screen');
    assert.equal(store.getState().currentImage, before.currentImage);
    assert.equal(store.getState().prompt, before.prompt);
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
});

test('selecting another result during preparation keeps the newer result and current draft', async t => {
  installReader(t);
  await withJobTrackingUi(async f => {
    const store = setup(f), beforeRefs = store.getState().trayItems;
    const deferred = f.defer<Response>();
    f.route('GET', '/generated/slow.png', () => deferred.promise);
    const pending = f.track(f.runtime.continueFromItem({ image: '/generated/slow.png', prompt: 'Old final prompt' }));
    const rejected = assert.rejects(pending, /draft changed/i);
    const newer = { image: '/generated/newer.png', filename: 'newer.png', prompt: 'New result' };
    store.getState().selectHistory(newer);
    deferred.resolve(new Response('old original', { headers: { 'Content-Type': 'image/png' } }));
    await rejected;
    assert.equal(store.getState().currentImage?.filename, newer.filename);
    assert.equal(store.getState().prompt, 'Unfinished editable draft');
    assert.deepEqual(store.getState().trayItems, beforeRefs);
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
});
