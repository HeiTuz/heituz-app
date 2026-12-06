import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { registerTrashRoutes } from '../routes/trash.ts';
import { config } from '../config.ts';
import { emptyTrash, listTrash, purgeTrashItem, restoreTrashItem, trashPath, trashSession } from '../lib/appTrash.ts';
import { trashAsset } from '../lib/assetLifecycle.ts';
import { getDb } from '../lib/db.ts';
import { createSession, getSession, saveGraph } from '../lib/sessionStore.ts';

const generated = config.storage.generatedDir, root = process.cwd();
async function image(name: string) {
  await mkdir(generated, { recursive: true });
  await writeFile(join(generated, name), 'png-bytes');
  await writeFile(join(generated, `${name}.json`), '{"prompt":"p"}');
}
test.beforeEach(async () => { await rm(config.storage.trashDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

test('an image deleted in the app is listed, comes back with its sidecar, and the plain call stays the system path', async () => {
  await image('trash-a.png');
  const moved = await trashAsset(root, 'trash-a.png', { inApp: true });
  assert.equal(moved.trash, 'internal');
  assert.equal(existsSync(join(generated, 'trash-a.png')), false);
  const [item] = await listTrash();
  assert.ok(item?.kind === 'image');
  assert.equal(item.filename, 'trash-a.png');
  assert.equal(item.trashId, moved.trashId);
  await restoreTrashItem(root, item.trashId);
  assert.equal(existsSync(join(generated, 'trash-a.png')), true);
  assert.equal(existsSync(join(generated, 'trash-a.png.json')), true);
  assert.deepEqual(await listTrash(), []);
});

test('removing for good takes the file and its records; emptying takes everything', async () => {
  await image('trash-b.png');
  await image('trash-c.png');
  const b = await trashAsset(root, 'trash-b.png', { inApp: true }), c = await trashAsset(root, 'trash-c.png', { inApp: true });
  await purgeTrashItem(String(b.trashId));
  assert.deepEqual((await listTrash()).map(item => item.trashId), [c.trashId]);
  assert.equal(existsSync(trashPath(String(b.trashId))), false);
  assert.deepEqual(await emptyTrash(), { ok: true, removed: 1 });
  assert.deepEqual(await listTrash(), []);
});

test('a workflow in the trash comes back with its nodes and edges under a new id', async () => {
  const session = createSession({ title: 'trash flow' });
  const nodes = [{ id: 'n1', x: 1, y: 2, data: { prompt: 'a' } }, { id: 'n2', x: 3, y: 4, data: {} }];
  saveGraph(session.id, { nodes, edges: [{ id: 'e1', source: 'n1', target: 'n2', data: {} }] });
  assert.equal(await trashSession(session.id), true);
  assert.equal(getSession(session.id), null);
  const [item] = await listTrash();
  assert.ok(item?.kind === 'session');
  assert.equal(item.nodeCount, 2);
  await restoreTrashItem(root, item.trashId);
  assert.deepEqual(await listTrash(), []);
});

test('a trash id is one file name, never a path', () => {
  for (const id of ['../secret', 'a/b', '.hidden', '..']) assert.throws(() => trashPath(id), { code: 'INVALID_FILENAME' });
});

test('the app delete reaches the trash over HTTP, the plain delete passes on, and restore and empty answer', async t => {
  await image('trash-http.png');
  const app = express();
  registerTrashRoutes(app, { rootDir: root });
  app.delete('/api/history/:filename', (_req, res) => { res.json({ passedOn: true }); });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await (await fetch(`${base}/api/history/trash-http.png`, { method: 'DELETE' })).json(), { passedOn: true });
  assert.equal(existsSync(join(generated, 'trash-http.png')), true);
  const moved = await (await fetch(`${base}/api/history/trash-http.png?to=app`, { method: 'DELETE' })).json() as { trashId: string };
  const { items } = await (await fetch(`${base}/api/trash`)).json() as { items: Array<{ trashId: string }> };
  assert.deepEqual(items.map(item => item.trashId), [moved.trashId]);
  const file = await fetch(`${base}/api/trash/${encodeURIComponent(moved.trashId)}/file`);
  assert.equal(await file.text(), 'png-bytes');
  assert.equal((await fetch(`${base}/api/trash/${encodeURIComponent(moved.trashId)}/restore`, { method: 'POST' })).status, 200);
  assert.equal(existsSync(join(generated, 'trash-http.png')), true);
  assert.equal((await fetch(`${base}/api/trash/%2E%2E%2Fsecret/restore`, { method: 'POST' })).status, 400);
  assert.deepEqual(await (await fetch(`${base}/api/trash`, { method: 'DELETE' })).json(), { ok: true, removed: 0 });
});

test('a failed reference snapshot puts the image back and leaves no trash entry', async () => {
  await image('trash-fail.png');
  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER trash_fail BEFORE INSERT ON _meta WHEN NEW.key LIKE 'trash.image.references.%' BEGIN SELECT RAISE(ABORT, 'injected'); END`);
  const session = createSession({ title: 'ref flow' });
  saveGraph(session.id, { nodes: [{ id: 'n1', x: 0, y: 0, data: { filename: 'trash-fail.png', imageUrl: '/generated/trash-fail.png' } }], edges: [] });
  try {
    await assert.rejects(trashAsset(root, 'trash-fail.png', { inApp: true }), /injected/);
  } finally { db.exec('DROP TRIGGER trash_fail'); }
  assert.equal(existsSync(join(generated, 'trash-fail.png')), true);
  assert.equal(existsSync(join(generated, 'trash-fail.png.json')), true);
  assert.deepEqual(await listTrash(), []);
  assert.deepEqual(await readdir(config.storage.trashDir), []);
});
