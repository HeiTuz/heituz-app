import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadResult, resultMediaSource, copyImageSourceToClipboard } from '../ui/src/lib/resultMediaActions.ts';

test('download uses the original URL and original basename when the image is a preview', t => {
  const anchor = { href: '', download: '', click() { clicked++; } };
  let clicked = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => anchor } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : Reflect.deleteProperty(globalThis, 'document'));
  const item = { url: '/generated/sets/original.jpeg', image: 'data:image/png;base64,preview', filename: 'sets/original.jpeg' };
  downloadResult(item);
  assert.equal(anchor.href, item.url);
  assert.equal(anchor.download, 'original.jpeg');
  assert.equal(clicked, 1);
  assert.equal(item.image, 'data:image/png;base64,preview');
  assert.equal(resultMediaSource({ image: 'data:image/png;base64,in-memory' }), 'data:image/png;base64,in-memory');
});

test('clipboard reads original bytes once and rejects missing originals instead of silently using a preview', async t => {
  const original = new Uint8Array([137, 80, 78, 71]);
  const calls: string[] = [], writes: Blob[] = [];
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { write: async items => {
    writes.push(items[0].value['image/png']);
  } } } });
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class { constructor(public value: Record<string, Blob>) {} } });
  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', previousNavigator!);
    previousItem ? Object.defineProperty(globalThis, 'ClipboardItem', previousItem) : Reflect.deleteProperty(globalThis, 'ClipboardItem');
  });
  t.mock.method(globalThis, 'fetch', async source => {
    calls.push(String(source));
    return source === '/generated/original.png'
      ? new Response(original, { headers: { 'Content-Type': 'image/png' } }) : new Response('missing', { status: 404 });
  });
  await copyImageSourceToClipboard(resultMediaSource({ url: '/generated/original.png', image: 'data:image/png;base64,preview' }));
  assert.deepEqual(new Uint8Array(await writes[0].arrayBuffer()), original);
  await assert.rejects(copyImageSourceToClipboard('/generated/missing.png'), /404/);
  assert.deepEqual(calls, ['/generated/original.png', '/generated/missing.png']);
  assert.equal(writes.length, 1);
});
