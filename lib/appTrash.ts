import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from './db.js';
import { restoreAsset } from './assetLifecycle.js';
import { removeSegmentsOf } from './segments/remove.js';
import { createSession, deleteSession, getSession, saveGraph } from './sessionStore.js';

/** The app's own trash: deleted images and workflows stay here until the user restores them or removes them for good. */
const IMAGE_META = '.trash.json';
const SESSION_SUFFIX = '.session.json';
const imageMetaSchema = z.object({ filename: z.string(), deletedAt: z.number(), references: z.literal(true).optional() });
const sessionSnapshotSchema = z.object({ deletedAt: z.number(), session: z.object({ title: z.string(), nodes: z.array(z.any()), edges: z.array(z.any()) }) });

export type TrashItem =
  | { readonly kind: 'image'; readonly trashId: string; readonly filename: string; readonly deletedAt: number; readonly size: number }
  | { readonly kind: 'session'; readonly trashId: string; readonly title: string; readonly nodeCount: number; readonly deletedAt: number };

const trashDir = () => resolve(config.storage.trashDir);
/** A trash id is one file name in the trash folder and never a path. */
export function trashPath(trashId: string): string {
  const dir = trashDir(), path = resolve(dir, trashId);
  if (!trashId || /[/\\\u0000-\u001f\u007f-\u009f]/.test(trashId) || trashId.startsWith('.') || !path.startsWith(dir + sep)) {
    throw Object.assign(new Error('invalid trashId'), { status: 400, code: 'INVALID_FILENAME' });
  }
  return path;
}
const notFound = () => Object.assign(new Error('Not in the trash'), { status: 404, code: 'TRASH_ITEM_NOT_FOUND' });
const json = async <T>(path: string, schema: z.ZodType<T>): Promise<T | null> => {
  try { return schema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch { return null; }
};

export async function listTrash(): Promise<TrashItem[]> {
  const names = await readdir(trashDir()).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
  const items: TrashItem[] = [];
  for (const name of names) {
    if (name.endsWith(SESSION_SUFFIX)) {
      const snapshot = await json(join(trashDir(), name), sessionSnapshotSchema);
      if (snapshot) items.push({ kind: 'session', trashId: name, title: snapshot.session.title, nodeCount: snapshot.session.nodes.length, deletedAt: snapshot.deletedAt });
    } else if (name.endsWith(IMAGE_META)) {
      const trashId = name.slice(0, -IMAGE_META.length), meta = await json(join(trashDir(), name), imageMetaSchema);
      const file = meta ? await stat(join(trashDir(), trashId)).catch(() => null) : null;
      if (meta && file) items.push({ kind: 'image', trashId, filename: meta.filename, deletedAt: meta.deletedAt, size: file.size });
    }
  }
  return items.sort((a, b) => b.deletedAt - a.deletedAt);
}

/** Keeps a copy of the workflow, then deletes it. Results it made stay in the library. */
export async function trashSession(id: string): Promise<boolean> {
  const session = getSession(id);
  if (!session) return false;
  await mkdir(trashDir(), { recursive: true });
  const trashId = `session_${Date.now()}_${id}${SESSION_SUFFIX}`;
  await writeFile(join(trashDir(), trashId), JSON.stringify({ deletedAt: Date.now(), session }));
  return deleteSession(id);
}

async function removeImageFiles(trashId: string): Promise<void> {
  const meta = await json(trashPath(trashId) + IMAGE_META, imageMetaSchema);
  for (const suffix of ['', '.json', IMAGE_META]) await rm(trashPath(trashId) + suffix, { force: true });
  if (meta?.references) getDb().prepare(`DELETE FROM _meta WHERE key = ?
    AND json_valid(value) AND json_extract(value, '$.trashId') = ?
    AND json_extract(value, '$.deletedAt') = ? AND json_extract(value, '$.filename') = ?`)
    .run(`trash.image.references.${trashId}`, trashId, meta.deletedAt,
      relative(resolve(config.storage.generatedDir), resolve(config.storage.generatedDir, meta.filename)));
}

export async function restoreTrashItem(rootDir: string, trashId: string): Promise<{ ok: true }> {
  const path = trashPath(trashId);
  if (trashId.endsWith(SESSION_SUFFIX)) {
    const snapshot = await json(path, sessionSnapshotSchema);
    if (!snapshot) throw notFound();
    const session = createSession({ title: snapshot.session.title });
    saveGraph(session.id, { nodes: snapshot.session.nodes, edges: snapshot.session.edges });
    await rm(path, { force: true });
    return { ok: true };
  }
  const meta = await json(path + IMAGE_META, imageMetaSchema);
  if (!meta) throw notFound();
  await restoreAsset(rootDir, trashId, meta.filename);
  await rm(path + IMAGE_META, { force: true });
  return { ok: true };
}

export async function purgeTrashItem(trashId: string): Promise<{ ok: true }> {
  if (trashId.endsWith(SESSION_SUFFIX)) await rm(trashPath(trashId), { force: true });
  else {
    await removeSegmentsOf(trashPath(trashId));
    await removeImageFiles(trashId);
  }
  return { ok: true };
}

export async function emptyTrash(): Promise<{ ok: true; removed: number }> {
  const items = await listTrash();
  for (const item of items) await purgeTrashItem(item.trashId);
  return { ok: true, removed: items.length };
}
