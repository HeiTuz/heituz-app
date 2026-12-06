import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { fsyncDirectory, sha256Hex } from "../atomicPublish.js";
import { logError } from "../logger.js";
import type { ReceivedRecord } from "./records.js";

/**
 * The provider's bytes, kept somewhere other than the library the moment they arrive.
 *
 * Staging a result in the library (the folder the user browses, usually under Documents, possibly on another
 * disk) can fail: the disk is full, the volume is gone, the folder is read-only. For a lane that cannot be asked
 * again (a Codex or Grok response is gone once the stream ended) the bytes in memory would then be the only copy of
 * a paid image. So before anything is staged they are written to `recovery/<attemptId>/` in the app-data folder,
 * fsynced, and only then described by a manifest (written last, so a manifest that exists means every file did).
 * A restart, "look again", or the recovery pass publishes the result from there; the folder is removed once the
 * ledger holds the verified result.
 */

export interface ReceivedItem {
  readonly b64: string;
  readonly ext: string;
  /** The sidecar the result is published with. */
  readonly meta: Record<string, unknown>;
  /** The preferred file name in the library (the unique-name rule still applies). */
  readonly fileName?: string | undefined;
  readonly embedMetadata?: boolean | undefined;
}

interface ManifestEntry {
  readonly ext: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly metaSha256: string;
  readonly fileName?: string | undefined;
  readonly embedMetadata?: boolean | undefined;
}

interface Manifest {
  readonly schema: "imggen2.received/1";
  readonly attemptId: string;
  readonly results: readonly ManifestEntry[];
}

const SAFE_ATTEMPT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_EXT = /^[a-z0-9]{1,8}$/;
const MANIFEST = "manifest.json";

export function receivedDir(recoveryDir: string, attemptId: string): string {
  if (!SAFE_ATTEMPT_ID.test(attemptId)) throw new Error(`Unsafe attempt id for the recovery folder: ${JSON.stringify(attemptId.slice(0, 40))}`);
  return join(recoveryDir, attemptId);
}

async function writeDurable(path: string, bytes: Uint8Array): Promise<void> {
  const tmp = `${path}.part`;
  const handle = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, path);
}

/** Writes the bytes and their sidecars, then the manifest. Throws when any of it cannot be made durable. */
export async function saveReceived(recoveryDir: string, attemptId: string, items: readonly ReceivedItem[]): Promise<ReceivedRecord> {
  const dir = receivedDir(recoveryDir, attemptId);
  for (const item of items) if (!SAFE_EXT.test(item.ext)) throw new Error(`Unsupported result extension: ${JSON.stringify(item.ext.slice(0, 20))}`);
  await mkdir(dir, { recursive: true });
  const entries: ManifestEntry[] = [];
  for (const [index, item] of items.entries()) {
    const bytes = Buffer.from(item.b64, "base64");
    const meta = Buffer.from(JSON.stringify(item.meta));
    await writeDurable(join(dir, `${index}.${item.ext}`), bytes);
    await writeDurable(join(dir, `${index}.meta.json`), meta);
    entries.push({ ext: item.ext, sha256: sha256Hex(bytes), bytes: bytes.byteLength, metaSha256: sha256Hex(meta),
      ...(item.fileName ? { fileName: item.fileName } : {}), ...(item.embedMetadata === false ? { embedMetadata: false } : {}) });
  }
  const manifest: Manifest = { schema: "imggen2.received/1", attemptId, results: entries };
  await writeDurable(join(dir, MANIFEST), Buffer.from(JSON.stringify(manifest)));
  await fsyncDirectory(dir);
  await fsyncDirectory(recoveryDir);
  return { dir, results: entries.map(({ ext, sha256, bytes }) => ({ ext, sha256, bytes })) };
}

/**
 * Saves a call's results one by one as they arrive (a multimode sequence delivers its images over a long stream),
 * so that a crash after the first image does not cost it. Each `add` writes that image and its sidecar and then
 * rewrites the manifest to list everything saved so far; `saveReceived` at the end replaces the lot with the final
 * sidecars.
 */
export class ReceivedWriter {
  private readonly entries: ManifestEntry[] = [];

  constructor(private readonly recoveryDir: string, private readonly attemptId: string) {}

  get count(): number { return this.entries.length; }

  /** Appends the next result (in arrival order) and returns what is now saved. */
  async add(item: ReceivedItem): Promise<ReceivedRecord> {
    const index = this.entries.length;
    const dir = receivedDir(this.recoveryDir, this.attemptId);
    if (!SAFE_EXT.test(item.ext)) throw new Error(`Unsupported result extension: ${JSON.stringify(item.ext.slice(0, 20))}`);
    await mkdir(dir, { recursive: true });
    const bytes = Buffer.from(item.b64, "base64");
    const meta = Buffer.from(JSON.stringify(item.meta));
    await writeDurable(join(dir, `${index}.${item.ext}`), bytes);
    await writeDurable(join(dir, `${index}.meta.json`), meta);
    this.entries.push({ ext: item.ext, sha256: sha256Hex(bytes), bytes: bytes.byteLength, metaSha256: sha256Hex(meta),
      ...(item.fileName ? { fileName: item.fileName } : {}), ...(item.embedMetadata === false ? { embedMetadata: false } : {}) });
    await writeDurable(join(dir, MANIFEST), Buffer.from(JSON.stringify({ schema: "imggen2.received/1", attemptId: this.attemptId, results: this.entries } satisfies Manifest)));
    await fsyncDirectory(dir);
    return { dir, results: this.entries.map(({ ext, sha256, bytes: size }) => ({ ext, sha256, bytes: size })) };
  }
}

async function readVerified(dir: string, index: number, entry: ManifestEntry): Promise<ReceivedItem | null> {
  const bytes = await readFile(join(dir, `${index}.${entry.ext}`));
  const meta = await readFile(join(dir, `${index}.meta.json`));
  if (sha256Hex(bytes) !== entry.sha256 || sha256Hex(meta) !== entry.metaSha256) return null;
  return { b64: bytes.toString("base64"), ext: entry.ext, meta: JSON.parse(meta.toString("utf8")) as Record<string, unknown>,
    ...(entry.fileName ? { fileName: entry.fileName } : {}), ...(entry.embedMetadata === false ? { embedMetadata: false } : {}) };
}

/**
 * The saved results of an attempt, each checked against its sha256; null when nothing was saved (no manifest) or
 * anything does not match. A null never means "the provider produced nothing": it means these files cannot prove it.
 */
export async function loadReceived(recoveryDir: string, attemptId: string): Promise<ReceivedItem[] | null> {
  let dir: string;
  try {
    dir = receivedDir(recoveryDir, attemptId);
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse((await readFile(join(dir, MANIFEST))).toString("utf8")) as Manifest;
    if (manifest.schema !== "imggen2.received/1" || manifest.attemptId !== attemptId || !Array.isArray(manifest.results)) return null;
    const items: ReceivedItem[] = [];
    for (const [index, entry] of manifest.results.entries()) {
      const item = await readVerified(dir, index, entry);
      if (!item) return null;
      items.push(item);
    }
    return items.length > 0 ? items : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logError("engine", "received_unreadable", error, { attemptId });
    return null;
  }
}

/** True when a manifest is there: the attempt's bytes were fully saved (it is written last). */
export async function hasReceivedFiles(recoveryDir: string, attemptId: string): Promise<boolean> {
  try {
    await readFile(join(receivedDir(recoveryDir, attemptId), MANIFEST));
    return true;
  } catch {
    return false;
  }
}

/** Removes the saved copy once the ledger holds the verified result. Never throws: a leftover folder is harmless. */
export async function discardReceived(recoveryDir: string, attemptId: string): Promise<void> {
  try {
    await rm(receivedDir(recoveryDir, attemptId), { recursive: true, force: true });
  } catch (error) {
    logError("engine", "received_discard_failed", error, { attemptId });
  }
}

/** Attempt ids that have a folder in the recovery area (for the sweep that removes folders of finished attempts). */
export async function listReceivedIds(recoveryDir: string): Promise<string[]> {
  const names = await readdir(recoveryDir, { withFileTypes: true }).catch(() => []);
  return names.filter((entry) => entry.isDirectory() && SAFE_ATTEMPT_ID.test(entry.name)).map((entry) => entry.name);
}

/** Drops partially written files (a `.part` left by a crash) from one folder. */
export async function sweepPartFiles(recoveryDir: string, attemptId: string): Promise<void> {
  const dir = receivedDir(recoveryDir, attemptId);
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.endsWith(".part")) await unlink(join(dir, name)).catch(() => undefined);
  }
}
