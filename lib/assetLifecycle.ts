import { thrownFields, type CodedError } from "./errInfo.js";
import { getDb } from "./db.js";
import { mkdir, rename, unlink, lstat, realpath, readFile, writeFile, link, open } from "fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "path";
import { z } from "zod";
import { moveToSystemTrash } from "./systemTrash.js";
import { config } from "../config.js";
import { removeSegmentsOf } from "./segments/remove.js";

const referenceKey = (trashId: string) => `trash.image.references.${trashId}`;
const referenceSchema = z.object({
  version: z.literal(1), trashId: z.string(), filename: z.string(), deletedAt: z.number(),
  nodes: z.array(z.object({
    sessionId: z.string(), id: z.string(), x: z.number(), y: z.number(),
    before: z.string(), after: z.string(),
  })),
  sessions: z.array(z.object({ id: z.string(), graphVersion: z.number(), createdAt: z.number() })),
});
type ReferenceSnapshot = z.infer<typeof referenceSchema>;
const trashMetaSchema = z.object({
  filename: z.string(), deletedAt: z.number(), references: z.literal(true).optional(),
});

export function resolveInGenerated(rootDir: string, relPath: string): string {
  void rootDir;
  if (typeof relPath !== "string" || relPath.length === 0) {
    const err: CodedError = new Error("filename required");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  if (relPath.includes("\0")) {
    const err: CodedError = new Error("invalid filename");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  const baseDir = resolve(config.storage.generatedDir);
  const target = resolve(baseDir, relPath);
  const prefix = baseDir.endsWith(sep) ? baseDir : baseDir + sep;
  if (target === baseDir || !target.startsWith(prefix)) {
    const err: CodedError = new Error("filename escapes generated/");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  return target;
}

export async function assertRegularGeneratedPath(path: string): Promise<void> {
  await regularFileWithin(path, config.storage.generatedDir);
}

/** Existing assets only; output filenames use the separate lexical resolver. */
async function regularFileWithin(path: string, root: string): Promise<string> {
  const baseDir = await realpath(resolve(root));
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) {
    const err: CodedError = new Error("symbolic links are not valid assets");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  if (!stat.isFile()) {
    throw Object.assign(new Error("only regular files are valid assets"), { status: 400, code: "INVALID_FILENAME" });
  }
  const canonical = await realpath(path);
  const prefix = baseDir.endsWith(sep) ? baseDir : baseDir + sep;
  if (canonical === baseDir || !canonical.startsWith(prefix)) {
    const err: CodedError = new Error("filename escapes generated/");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  return canonical;
}

function nodesReferencingFilename(filename: string) {
  // The client stores imageUrl as `/generated/<encoded filename>` in node data JSON.
  // LIKE only narrows candidates; the generated path must match exactly below.
  const db = getDb();
  const encoded = encodeURIComponent(filename);
  const rows = db
    .prepare("SELECT session_id AS sessionId, id, x, y, data FROM nodes WHERE data LIKE ? OR data LIKE ?")
    .all(`%${filename}%`, `%${encoded}%`) as Array<{ sessionId: string; id: string; x: number; y: number; data: string }>;
  return rows;
}

function referencesGeneratedFilename(imageUrl: unknown, filename: string): boolean {
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("/generated/")) return false;
  try {
    const path = decodeURIComponent(imageUrl.slice("/generated/".length).split(/[?#]/, 1)[0] ?? "");
    return path.length > 0 && resolve(config.storage.generatedDir, path) === resolve(config.storage.generatedDir, filename);
  } catch (error) {
    if (error instanceof URIError) return false;
    throw error;
  }
}

function markNodesAssetMissing(filename: string) {
  const db = getDb();
  const rows = nodesReferencingFilename(filename);
  const nodes: ReferenceSnapshot["nodes"] = [];
  const sessions: ReferenceSnapshot["sessions"] = [];
  if (rows.length === 0) return { sessionsTouched: 0, nodesTouched: 0, nodes, sessions };
  const touchedSessions = new Set<string>();
  let nodesTouched = 0;
  const update = db.prepare("UPDATE nodes SET data = ? WHERE session_id = ? AND id = ?");
  const bumpSession = db.prepare("UPDATE sessions SET graph_version = graph_version + 1, updated_at = ? WHERE id = ?");
  const tx = db.transaction(() => {
    for (const r of nodesReferencingFilename(filename)) {
      let data;
      try { data = JSON.parse(r.data); } catch { data = {}; }
      if (referencesGeneratedFilename(data?.imageUrl, filename)) {
        data.imageUrl = null;
        data.status = "asset-missing";
        const after = JSON.stringify(data);
        update.run(after, r.sessionId, r.id);
        nodes.push({ sessionId: r.sessionId, id: r.id, x: r.x, y: r.y, before: r.data, after });
        touchedSessions.add(r.sessionId);
        nodesTouched += 1;
      }
    }
    const t = Date.now();
    for (const sid of touchedSessions) {
      bumpSession.run(t, sid);
      const session = db.prepare("SELECT id, graph_version AS graphVersion, created_at AS createdAt FROM sessions WHERE id = ?")
        .get(sid) as ReferenceSnapshot["sessions"][number];
      sessions.push(session);
    }
  });
  tx.immediate();
  return { sessionsTouched: touchedSessions.size, nodesTouched, nodes, sessions };
}

/** `inApp` keeps the file in the app's own trash, where the Trash tab lists it; the plain call hands it to the system trash. */
export async function trashAsset(rootDir: string, filename: string, options: { inApp?: boolean } = {}) {
  const src = resolveInGenerated(rootDir, filename);
  try {
    await assertRegularGeneratedPath(src);
  } catch (cause: unknown) {
    const causeFields = thrownFields(cause);
    if (causeFields.code !== "ENOENT") throw cause;
    const err: CodedError = new Error("Asset not found");
    err.status = 404;
    err.code = "ASSET_NOT_FOUND";
    throw err;
  }

  const sidecar = `${src}.json`;
  const paths = [src];
  try {
    await assertRegularGeneratedPath(sidecar);
    paths.push(sidecar);
  } catch (err: unknown) {
    const errFields = thrownFields(err);
    if (errFields.code !== "ENOENT") throw err;
  }

  let trashMethod: "system" | "internal" = "system";
  let trashId: string | null = null;
  let managed: Awaited<ReturnType<typeof moveIntoAppTrash>> | undefined;
  const keepInternally = async () => {
    trashMethod = "internal";
    managed = await moveIntoAppTrash(src, paths, filename);
    trashId = managed.trashId;
  };
  if (options.inApp) await keepInternally();
  else {
    try {
      await moveToSystemTrash(paths);
    } catch {
      await keepInternally();
    }
  }

  let summary;
  try {
    summary = markTrashReferences(filename, managed);
  } catch (error) {
    if (managed) await undoAppTrashMove(managed);
    throw error;
  }
  return {
    ok: true, filename, trash: trashMethod,
    undoableInApp: false,
    ...(options.inApp ? { trashId } : {}),
    sessionsTouched: summary.sessionsTouched,
    nodesTouched: summary.nodesTouched,
  };
}

async function moveIntoAppTrash(src: string, paths: string[], filename: string) {
  const trashDir = resolve(config.storage.trashDir);
  await mkdir(trashDir, { recursive: true });
  const trashId = `${Date.now()}_${basename(src)}`;
  const deletedAt = Date.now();
  const references = nodesReferencingFilename(filename).length > 0;
  const reserved: string[] = [];
  try {
    for (const name of [trashId, `${trashId}.json`, `${trashId}.trash.json`]) {
      const dest = resolve(trashDir, name);
      const reservation = await open(dest, "wx");
      reserved.push(dest);
      await reservation.close();
    }
    if (references && getDb().prepare("SELECT 1 FROM _meta WHERE key = ?").get(referenceKey(trashId))) {
      throw Object.assign(new Error("trash reference snapshot already exists"), { status: 409, code: "EEXIST" });
    }
  } catch (error) {
    for (const path of reserved.reverse()) await unlink(path);
    throw error;
  }
  // The meta goes in before the move, so a failed write leaves the image where it was.
  const metaPath = resolve(trashDir, `${trashId}.trash.json`);
  try {
    await writeFile(metaPath, JSON.stringify({ filename, deletedAt, ...(references ? { references: true } : {}) }));
  } catch (error) {
    for (const path of reserved.reverse()) await unlink(path);
    throw error;
  }
  const moved: Array<[string, string]> = [];
  const result = { trashId, filename: relative(resolve(config.storage.generatedDir), src), deletedAt, references, moved };
  try {
    for (const p of paths) {
      const dest = resolve(trashDir, p.endsWith(".json") ? `${trashId}.json` : trashId);
      await rename(p, dest);
      moved.push([p, dest]);
    }
  } catch (error) {
    await undoAppTrashMove(result);
    throw error;
  }
  if (paths.length === 1) await unlink(resolve(trashDir, `${trashId}.json`));
  return result;
}

/** Puts moved files back and drops the trash entry, so a failed delete leaves the image in the library. */
async function undoAppTrashMove(entry: { trashId: string; moved: Array<[string, string]> }) {
  const trashDir = resolve(config.storage.trashDir);
  for (const [from, dest] of entry.moved.reverse()) await rename(dest, from);
  for (const name of [entry.trashId, `${entry.trashId}.json`, `${entry.trashId}.trash.json`]) {
    await unlink(resolve(trashDir, name)).catch((error: unknown) => { if (thrownFields(error).code !== "ENOENT") throw error; });
  }
}

function markTrashReferences(filename: string, snapshotMeta: { trashId: string; filename: string; deletedAt: number; references: boolean } | undefined) {
  if (!snapshotMeta) return markNodesAssetMissing(filename);
  if (!snapshotMeta.references) return { sessionsTouched: 0, nodesTouched: 0 };
  const { trashId, deletedAt } = snapshotMeta;
  return getDb().transaction(() => {
    const result = markNodesAssetMissing(filename);
    getDb().prepare("INSERT INTO _meta (key, value) VALUES (?, ?)").run(referenceKey(trashId),
      JSON.stringify({ version: 1, trashId, filename: snapshotMeta.filename, deletedAt, nodes: result.nodes, sessions: result.sessions }));
    return result;
  }).immediate();
}

export async function deleteAssetPermanent(rootDir: string, filename: string) {
  const src = resolveInGenerated(rootDir, filename);
  try {
    await assertRegularGeneratedPath(src);
  } catch (cause: unknown) {
    const causeFields = thrownFields(cause);
    if (causeFields.code !== "ENOENT") throw cause;
    const err: CodedError = new Error("Asset not found");
    err.status = 404;
    err.code = "ASSET_NOT_FOUND";
    throw err;
  }
  await removeSegmentsOf(src);
  await unlink(src);
  const sidecar = src + ".json";
  try {
    await assertRegularGeneratedPath(sidecar);
    await unlink(sidecar);
  } catch (err: unknown) {
    const errFields = thrownFields(err);
    if (errFields.code !== "ENOENT") throw err;
  }
  const summary = markNodesAssetMissing(filename);
  return {
    ok: true,
    filename,
    sessionsTouched: summary.sessionsTouched,
    nodesTouched: summary.nodesTouched,
  };
}

export async function restoreAsset(rootDir: string, trashId: string, originalFilename: string) {
  const trashDir = resolve(config.storage.trashDir);
  const src = resolve(trashDir, trashId);
  const prefix = trashDir.endsWith(sep) ? trashDir : trashDir + sep;
  if (src === trashDir || !src.startsWith(prefix)) {
    const err: CodedError = new Error("invalid trashId");
    err.status = 400;
    err.code = "INVALID_FILENAME";
    throw err;
  }
  const canonicalSrc = await regularFileWithin(src, trashDir);
  let canonicalSidecar: string | undefined;
  try { canonicalSidecar = await regularFileWithin(`${src}.json`, trashDir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const dst = resolveInGenerated(rootDir, originalFilename);
  const generatedRoot = await realpath(config.storage.generatedDir);
  const parent = await realpath(dirname(dst));
  const generatedPrefix = generatedRoot.endsWith(sep) ? generatedRoot : generatedRoot + sep;
  if (parent !== generatedRoot && !parent.startsWith(generatedPrefix)) {
    throw Object.assign(new Error("restore destination escapes generated/"), { status: 400, code: "INVALID_FILENAME" });
  }
  const canonicalDst = join(parent, basename(dst));
  const snapshot = await readReferenceSnapshot(src, originalFilename);
  await restoreFileSet(canonicalSrc, canonicalDst, canonicalSidecar, snapshot);
  return { ok: true };
}

async function readReferenceSnapshot(src: string, filename: string) {
  let text: string;
  try {
    await regularFileWithin(`${src}.trash.json`, config.storage.trashDir);
    text = await readFile(`${src}.trash.json`, "utf8");
  } catch (error) { if (thrownFields(error).code === "ENOENT") return; throw error; }
  const meta = trashMetaSchema.parse(JSON.parse(text));
  if (!meta.references) return;
  const row = getDb().prepare("SELECT value FROM _meta WHERE key = ?").get(referenceKey(basename(src))) as { value: string } | undefined;
  const parsed = row && referenceSchema.safeParse(JSON.parse(row.value));
  const snapshot = parsed && parsed.success ? parsed.data : undefined;
  const normalized = relative(resolve(config.storage.generatedDir), resolveInGenerated("", filename));
  if (!row || !snapshot || snapshot.trashId !== basename(src) || snapshot.filename !== normalized ||
      snapshot.filename !== relative(resolve(config.storage.generatedDir), resolveInGenerated("", meta.filename)) ||
      snapshot.deletedAt !== meta.deletedAt) {
    throw Object.assign(new Error("trash reference metadata mismatch"), { status: 400, code: "INVALID_FILENAME" });
  }
  return { snapshot, value: row.value };
}

function restoreReferences(record: { snapshot: ReferenceSnapshot; value: string }) {
  const db = getDb(), { snapshot, value } = record;
  db.transaction(() => {
    const current = db.prepare("SELECT value FROM _meta WHERE key = ?").get(referenceKey(snapshot.trashId)) as { value: string } | undefined;
    if (current?.value !== value) {
      throw Object.assign(new Error("trash reference metadata mismatch"), { status: 400, code: "INVALID_FILENAME" });
    }
    const update = db.prepare("UPDATE nodes SET data = ? WHERE session_id = ? AND id = ? AND x = ? AND y = ? AND data = ?");
    for (const session of snapshot.sessions) {
      const currentSession = db.prepare("SELECT graph_version AS graphVersion, created_at AS createdAt FROM sessions WHERE id = ?")
        .get(session.id) as { graphVersion: number; createdAt: number } | undefined;
      if (currentSession?.graphVersion !== session.graphVersion || currentSession.createdAt !== session.createdAt) continue;
      let restored = 0;
      for (const node of snapshot.nodes.filter(node => node.sessionId === session.id)) {
        const after = JSON.parse(node.after);
        if (after?.imageUrl !== null || after?.status !== "asset-missing" ||
            !referencesGeneratedFilename(JSON.parse(node.before)?.imageUrl, snapshot.filename)) continue;
        restored += update.run(node.before, node.sessionId, node.id, node.x, node.y, node.after).changes;
      }
      if (restored) db.prepare("UPDATE sessions SET graph_version = graph_version + 1, updated_at = ? WHERE id = ?").run(Date.now(), session.id);
    }
    db.prepare("DELETE FROM _meta WHERE key = ? AND value = ?").run(referenceKey(snapshot.trashId), value);
  }).immediate();
}

async function restoreFileSet(src: string, dst: string, sidecar: string | undefined, record: Awaited<ReturnType<typeof readReferenceSnapshot>>): Promise<void> {
  const created: string[] = [];
  try {
    // Exclusive links reserve both names before removing anything from the trash.
    await link(src, dst);
    created.push(dst);
    if (sidecar) {
      await link(sidecar, `${dst}.json`);
      created.push(`${dst}.json`);
    } else {
      // A sidecar-only destination is a collision even without a source sidecar.
      const reservation = await open(`${dst}.json`, "wx");
      created.push(`${dst}.json`);
      await reservation.close();
    }
    if (record) restoreReferences(record);
  } catch (error) {
    for (const path of created.reverse()) await unlink(path);
    if (thrownFields(error).code === "EEXIST") {
      throw Object.assign(new Error("restore destination already exists"), { status: 409, code: "EEXIST" });
    }
    throw error;
  }
  if (sidecar) await unlink(sidecar);
  else await unlink(`${dst}.json`);
  await unlink(src);
}
