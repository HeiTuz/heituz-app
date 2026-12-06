import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import express from 'express';
import { config } from '../config.js';
import { closeDb } from '../lib/db.js';
import { createSession, getSession, saveGraph } from '../lib/sessionStore.js';
import { buildFilename, writeFileUnique } from '../lib/filename.ts';
import * as lifecycle from '../lib/assetLifecycle.ts';

// Resolve the two edited owners to TS even when generated JS is present.
const lifecycleMock = mock.module(new URL('../lib/assetLifecycle.js', import.meta.url).href, { namedExports: lifecycle });
const trash = await import('../lib/appTrash.ts');
const trashMock = mock.module(new URL('../lib/appTrash.js', import.meta.url).href, { namedExports: trash });
const { registerTrashRoutes } = await import('../routes/trash.ts');
const root = await mkdtemp(join(tmpdir(), 'full-audit-trash-'));
const previous = { generatedDir: config.storage.generatedDir, trashDir: config.storage.trashDir };
config.storage.generatedDir = join(root, 'generated');
config.storage.trashDir = join(root, 'trash');
await mkdir(config.storage.generatedDir);
const app = express();
registerTrashRoutes(app, { rootDir: process.cwd() });
const transport = createServer(app);
after(async () => {
  trashMock.restore(); lifecycleMock.restore(); closeDb();
  Object.assign(config.storage, previous);
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function request(method: string, url: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const socket = new Socket(), req = new IncomingMessage(socket);
    req.method = method; req.url = url; req.headers = {};
    const res = new ServerResponse(req);
    res.end = (bytes?: unknown) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: bytes ? JSON.parse(String(bytes)) : null });
      return res;
    };
    transport.emit('request', req, res);
  });
}

const filename = (prompt: string) => buildFilename({
  model: 'gpt-image-2', size: '1024x1024', createdAt: 1793746800000, prompt, ext: 'png',
});
const generated = (name: string) => join(config.storage.generatedDir, name);
const read = (path: string) => readFile(path, 'utf8');

test('SERVER-01 Unicode trash restores and purges while unsafe basenames fail', async () => {
  const name = filename('한글 고양이');
  for (const action of ['restore', 'purge', 'empty']) {
    await writeFile(generated(name), 'owned image bytes');
    const moved = await lifecycle.trashAsset(root, name, { inApp: true });
    assert.ok(moved.trashId);
    assert.equal((await trash.listTrash()).some(item => item.trashId === moved.trashId), true);
    const url = `/api/trash/${encodeURIComponent(moved.trashId)}`;
    const result = action === 'empty' ? await request('DELETE', '/api/trash')
      : await request(action === 'restore' ? 'POST' : 'DELETE', url + (action === 'restore' ? '/restore' : ''));
    assert.equal(result.status, 200);
    assert.equal(existsSync(trash.trashPath(moved.trashId)), false);
    if (action === 'restore') assert.equal(await read(generated(name)), 'owned image bytes');
  }
  for (const id of ['中文_é_🐱.png', 'e\u0301.png']) assert.equal(trash.trashPath(id), join(config.storage.trashDir, id));
  for (const id of ['', '../secret', 'a/b', 'a\\b', '.hidden', '..', 'a\0b', 'a\nb', 'a\u0085b']) {
    assert.throws(() => trash.trashPath(id), { code: 'INVALID_FILENAME' });
  }
});

test('SERVER-02 image and sidecar collisions preserve both complete file sets', async () => {
  for (const mode of ['image', 'sidecar', 'sidecar-without-source']) {
    const name = filename(mode === 'image' ? 'same prompt' : mode);
    await writeFileUnique(config.storage.generatedDir, name, Buffer.from('original A'));
    const hasSidecar = mode !== 'sidecar-without-source';
    if (hasSidecar) await writeFile(generated(`${name}.json`), 'original metadata A');
    const moved = await lifecycle.trashAsset(root, name, { inApp: true });
    assert.ok(moved.trashId);
    const src = trash.trashPath(moved.trashId);
    const meta = await read(`${src}.trash.json`);
    if (mode === 'image') {
      assert.equal(await writeFileUnique(config.storage.generatedDir, name, Buffer.from('new result B')), name);
    }
    await writeFile(generated(`${name}.json`), 'new metadata B');
    const result = await request('POST', `/api/trash/${encodeURIComponent(moved.trashId)}/restore`);
    assert.deepEqual(result, { status: 409, body: { error: 'restore destination already exists', code: 'EEXIST' } });
    assert.equal(await read(src), 'original A');
    assert.equal(await read(`${src}.trash.json`), meta);
    assert.equal(existsSync(`${src}.json`), hasSidecar);
    if (hasSidecar) assert.equal(await read(`${src}.json`), 'original metadata A');
    assert.equal(existsSync(generated(name)), mode === 'image');
    if (mode === 'image') assert.equal(await read(generated(name)), 'new result B');
    assert.equal(await read(generated(`${name}.json`)), 'new metadata B');
    await trash.purgeTrashItem(moved.trashId);
  }
});

test('SERVER-03 only exact generated identities become missing on trash and permanent delete', async () => {
  for (const name of ['a.png', '한글.png']) {
    await writeFile(generated(name), 'a');
    await writeFile(generated(`prefix-${name}`), 'b');
    const session = createSession({ title: 'image references' });
    const refs = [
      `/generated/${name}`, `/generated/${encodeURIComponent(name)}`,
      `/generated/prefix-${name}`, `/generated/sub/${name}`,
      `https://example.invalid/generated/${name}`, `/generated/${name}.backup`,
    ];
    saveGraph(session.id, { nodes: refs.map((imageUrl, i) => ({
      id: i === 0 ? 'exact' : i === 2 ? 'other' : String(i), x: i, y: 0,
      data: { imageUrl, status: 'complete' },
    })) });
    const before = getSession(session.id);
    const result = name === 'a.png' ? await lifecycle.trashAsset(root, name, { inApp: true })
      : await lifecycle.deleteAssetPermanent(root, name);
    assert.equal(result.nodesTouched, 2);
    assert.equal(result.sessionsTouched, 1);
    const after = getSession(session.id);
    assert.ok(before && after);
    assert.equal(after.graphVersion, before.graphVersion + 1);
    assert.deepEqual(after.nodes.map(node => node.data.imageUrl), [null, null, ...refs.slice(2)]);
    assert.deepEqual(after.nodes.map(node => node.data.status), ['asset-missing', 'asset-missing', 'complete', 'complete', 'complete', 'complete']);
    assert.equal(await read(generated(`prefix-${name}`)), 'b');
  }
});
