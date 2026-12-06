import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mock, test } from 'node:test';
import { config } from '../config.js';
import { closeDb, getDb } from '../lib/db.js';
import { createSession, deleteSession, getSession, saveGraph } from '../lib/sessionStore.js';
import * as lifecycle from '../lib/assetLifecycle.ts';

test('trash restores exact raw references only for unchanged graphs and preserves snapshots on collisions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asset-reference-restore-'));
  const previous = { ...config.storage };
  const handle = mock.module(new URL('../lib/assetLifecycle.js', import.meta.url).href, { namedExports: lifecycle });
  closeDb();
  Object.assign(config.storage, { dbPath: join(root, 'owned.sqlite'), generatedDir: join(root, 'generated'), trashDir: join(root, 'trash') });
  await mkdir(config.storage.generatedDir);
  const trash = await import('../lib/appTrash.ts');
  const db = getDb();
  const row = (sid: string) => db.prepare('SELECT id, x, y, data FROM nodes WHERE session_id = ? ORDER BY id').all(sid);
  const receipt = (id: string) => db.prepare('SELECT value FROM _meta WHERE key = ?').get(`trash.image.references.${id}`);
  try {
    for (const mode of ['normal', 'resaved', 'edited', 'deleted-node', 'recreated-node', 'deleted-session', 'recreated-session', 'image', 'sidecar', 'metadata', 'db-failure', 'insert-failure', 'purge-failure', 'purge', 'empty']) {
      const name = `한글-${mode}.png`, path = join(config.storage.generatedDir, name);
      await writeFile(path, 'owned media');
      await writeFile(`${path}.json`, 'owned sidecar');
      const session = createSession({ title: mode });
      const raw = ` { "imageUrl":"/generated/${encodeURIComponent(name)}?view=1", "prompt":"owned" } `;
      saveGraph(session.id, { nodes: [{ id: 'exact', x: 3.25, y: -7, data: {} },
        { id: 'other', x: 8, y: 9, data: { imageUrl: `/generated/prefix-${name}`, status: 'complete' } }] });
      db.prepare('UPDATE nodes SET data = ? WHERE session_id = ? AND id = ?').run(raw, session.id, 'exact');
      const before = row(session.id), version = getSession(session.id)?.graphVersion;
      if (mode === 'insert-failure') {
        db.exec("CREATE TRIGGER owned_insert_failure BEFORE INSERT ON _meta WHEN NEW.key LIKE 'trash.image.references.%' BEGIN SELECT RAISE(ABORT, 'owned insert failure'); END");
        await assert.rejects(lifecycle.trashAsset(root, name, { inApp: true }), /owned insert failure/);
        assert.deepEqual(row(session.id), before);
        assert.equal(getSession(session.id)?.graphVersion, version);
        db.exec('DROP TRIGGER owned_insert_failure');
        await trash.emptyTrash();
        continue;
      }
      const moved = await lifecycle.trashAsset(root, name, { inApp: true });
      assert.ok(moved.trashId);
      const id = moved.trashId, src = join(config.storage.trashDir, id);
      const missing = row(session.id), snapshot = receipt(id);
      assert.equal(moved.nodesTouched, 1);
      assert.equal(getSession(session.id)?.graphVersion, Number(version) + 1);
      assert.ok(snapshot);
      const graph = getSession(session.id);
      assert.ok(graph);
      if (mode === 'resaved' || mode === 'recreated-node') saveGraph(session.id, { nodes: graph.nodes });
      if (mode === 'edited') db.prepare("UPDATE nodes SET x = 99, data = '{}' WHERE session_id = ? AND id = 'exact'").run(session.id);
      if (mode === 'deleted-node') db.prepare("DELETE FROM nodes WHERE session_id = ? AND id = 'exact'").run(session.id);
      if (mode === 'deleted-session' || mode === 'recreated-session') deleteSession(session.id);
      if (mode === 'recreated-session') {
        db.prepare('INSERT INTO sessions (id, created_at, updated_at, graph_version) VALUES (?, ?, ?, ?)').run(session.id, session.createdAt + 1, 0, graph.graphVersion);
        for (const node of graph.nodes) db.prepare('INSERT INTO nodes (session_id, id, x, y, data) VALUES (?, ?, ?, ?, ?)').run(session.id, node.id, node.x, node.y, JSON.stringify(node.data));
      }
      const edited = row(session.id), editedVersion = getSession(session.id)?.graphVersion;
      if (mode === 'purge-failure') {
        await rm(`${src}.json`);
        await mkdir(`${src}.json`);
        await assert.rejects(trash.purgeTrashItem(id), { code: 'ERR_FS_EISDIR' });
        assert.deepEqual(receipt(id), snapshot);
        await rm(`${src}.json`, { recursive: true, maxRetries: 5, retryDelay: 100 });
        await trash.purgeTrashItem(id);
        assert.equal(receipt(id), undefined);
        continue;
      }
      if (mode === 'purge' || mode === 'empty') {
        if (mode === 'purge') await trash.purgeTrashItem(id); else await trash.emptyTrash();
        assert.equal(receipt(id), undefined);
        assert.deepEqual(row(session.id), missing);
        continue;
      }
      await assert.rejects(lifecycle.restoreAsset(root, id, `wrong-${name}`), { code: 'INVALID_FILENAME' });
      assert.deepEqual(receipt(id), snapshot);
      if (mode === 'image' || mode === 'sidecar') {
        const collision = mode === 'image' ? path : `${path}.json`;
        await writeFile(collision, 'collision stays');
        await assert.rejects(trash.restoreTrashItem(root, id), { code: 'EEXIST', status: 409 });
        assert.equal(await readFile(collision, 'utf8'), 'collision stays');
        assert.deepEqual(row(session.id), missing);
        assert.deepEqual(receipt(id), snapshot);
        assert.equal(await readFile(src, 'utf8'), 'owned media');
        await rm(collision);
      }
      if (mode === 'metadata') {
        const metadata = await readFile(`${src}.trash.json`, 'utf8');
        await writeFile(`${src}.trash.json`, JSON.stringify({ filename: name, deletedAt: -1, references: true }));
        await assert.rejects(trash.restoreTrashItem(root, id), { code: 'INVALID_FILENAME' });
        assert.deepEqual(receipt(id), snapshot);
        await writeFile(`${src}.trash.json`, metadata);
      }
      if (mode === 'db-failure') {
        db.exec("CREATE TRIGGER owned_restore_failure BEFORE DELETE ON _meta WHEN OLD.key LIKE 'trash.image.references.%' BEGIN SELECT RAISE(ABORT, 'owned failure'); END");
        await assert.rejects(trash.restoreTrashItem(root, id), /owned failure/);
        assert.deepEqual(row(session.id), missing);
        assert.deepEqual(receipt(id), snapshot);
        await assert.rejects(readFile(path), { code: 'ENOENT' });
        assert.equal(await readFile(src, 'utf8'), 'owned media');
        db.exec('DROP TRIGGER owned_restore_failure');
      }
      await trash.restoreTrashItem(root, id);
      const unchanged = ['normal', 'image', 'sidecar', 'metadata', 'db-failure'].includes(mode);
      assert.deepEqual(row(session.id), unchanged ? before : edited);
      assert.equal(getSession(session.id)?.graphVersion, unchanged ? Number(version) + 2 : editedVersion);
      assert.equal(receipt(id), undefined);
      assert.equal(await readFile(path, 'utf8'), 'owned media');
      assert.equal(await readFile(`${path}.json`, 'utf8'), 'owned sidecar');
    }
    await writeFile(join(config.storage.trashDir, 'legacy.png'), 'legacy media');
    await writeFile(join(config.storage.trashDir, 'legacy.png.trash.json'), JSON.stringify({ filename: 'legacy.png', deletedAt: 0 }));
    await trash.restoreTrashItem(root, 'legacy.png');
    assert.equal(await readFile(join(config.storage.generatedDir, 'legacy.png'), 'utf8'), 'legacy media');
  } finally {
    handle.restore(); closeDb(); Object.assign(config.storage, previous);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
