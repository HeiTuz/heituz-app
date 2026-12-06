import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingCanvasConnection, saveOrReconnectCanvas } from '../ui/src/lib/canvasConnectionReceipt.ts';
import { CANVAS_CONNECTION_KEY } from '../ui/src/store/persistenceRegistry.ts';

function storage(t) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
  } });
  t.after(() => before ? Object.defineProperty(globalThis, 'localStorage', before) : Reflect.deleteProperty(globalThis, 'localStorage'));
  return values;
}
function steps(filename: string) {
  const calls = { save: 0, bake: 0, connect: 0 };
  const snapshot = { paths: [], boxes: [], memos: [] };
  const item = { filename: `${filename}-version.png`, image: 'data:image/png;base64,c3ludGhldGlj', canvasVersion: true };
  return { calls, args: { sourceFilename: filename,
    save: async () => { calls.save++; return { sourceFilename: filename, item, snapshot, annotationOnly: true, baked: false }; },
    bake: async () => { calls.bake++; return { ...item, annotationsBaked: true }; },
    connect: async () => { calls.connect++; },
  } };
}
test('connection failure preserves a saved receipt and explicit retry skips image save and bake', async t => {
  const values = storage(t), { calls, args } = steps('connection-original.png');
  args.connect = async () => { calls.connect++; if (calls.connect === 1) throw new Error('fixture connection failure'); };
  await assert.rejects(saveOrReconnectCanvas(args));
  assert.deepEqual(calls, { save: 1, bake: 1, connect: 1 });
  const receipt = pendingCanvasConnection(args.sourceFilename)!;
  assert.equal(receipt.baked, true);
  assert.ok(!values.get(CANVAS_CONNECTION_KEY)!.includes('base64'));
  await saveOrReconnectCanvas(args);
  assert.deepEqual(calls, { save: 1, bake: 1, connect: 2 });
  assert.equal(pendingCanvasConnection(args.sourceFilename), null);
});
test('bake failure retries metadata for the existing file without saving another image', async t => {
  storage(t); const { calls, args } = steps('bake-original.png');
  args.bake = async () => { calls.bake++; if (calls.bake === 1) throw new Error('fixture bake failure'); return { filename: 'bake-original.png-version.png', image: '/saved', canvasVersion: true, annotationsBaked: true }; };
  await assert.rejects(saveOrReconnectCanvas(args));
  assert.equal(pendingCanvasConnection(args.sourceFilename)!.baked, false);
  await saveOrReconnectCanvas(args);
  assert.deepEqual(calls, { save: 1, bake: 2, connect: 1 });
});
test('reopened receipt connects without invoking image save or metadata write', async t => {
  const values = storage(t), { calls, args } = steps('reopened-original.png');
  values.set(CANVAS_CONNECTION_KEY, JSON.stringify({ [args.sourceFilename]: {
    sourceFilename: args.sourceFilename, item: { filename: 'persisted-version.png', image: '/generated/persisted-version.png' },
    snapshot: { paths: [], boxes: [], memos: [] }, annotationOnly: true, baked: true,
  } }));
  assert.equal(pendingCanvasConnection(args.sourceFilename)!.item.filename, 'persisted-version.png');
  await saveOrReconnectCanvas(args);
  assert.deepEqual(calls, { save: 0, bake: 0, connect: 1 });
});
test('overlapping explicit clicks share one save and connection', async t => {
  storage(t); const { calls, args } = steps('overlap-original.png');
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  args.connect = async () => { calls.connect++; await wait; };
  const first = saveOrReconnectCanvas(args), second = saveOrReconnectCanvas(args);
  assert.equal(first, second); release(); await first;
  assert.deepEqual(calls, { save: 1, bake: 1, connect: 1 });
});
test('unavailable receipt storage blocks before writing an image', async t => {
  storage(t); const { calls, args } = steps('quota-original.png');
  globalThis.localStorage.setItem = () => { throw new Error('fixture quota'); };
  await assert.rejects(saveOrReconnectCanvas(args));
  assert.deepEqual(calls, { save: 0, bake: 0, connect: 0 });
});

test('corrupt receipt cannot trigger image saving or erase the existing journal', async t => {
  const values = storage(t), { calls, args } = steps('corrupt-original.png');
  values.set(CANVAS_CONNECTION_KEY, 'not valid JSON');
  await assert.rejects(saveOrReconnectCanvas(args));
  assert.deepEqual(calls, { save: 0, bake: 0, connect: 0 });
  assert.equal(values.get(CANVAS_CONNECTION_KEY), 'not valid JSON');
});
