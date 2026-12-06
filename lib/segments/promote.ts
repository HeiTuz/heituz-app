import { lstat, readFile, realpath, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { SEGMENTS_DIR_NAME } from '../appPaths.js';
import { inspectPublished, publishBytes, PublishConflictError, sha256Hex } from '../atomicPublish.js';
import { CloudClientError } from '../cloud/client.js';
import { invalidateHistoryIndex } from '../historyIndex.js';
import { readManifest, segmentSource } from './storage.js';

/** The model that cut the pictures out; the cloud route and the cache record it nowhere else, so the sidecar carries it. */
export const SEGMENT_MODEL = 'grok-imagine-image-2-0/segment-map';

const FILE_PATTERN = new RegExp(`^${SEGMENTS_DIR_NAME}/([a-f0-9]{64})/(\\d+\\.png)$`);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface PromoteInput {
  /** Library-relative file the cut-outs were made from. Its sha256 names the manifest folder. */
  readonly source: string;
  /** Library-relative `segments/<sha256>/<n>.png`, as the segment answer lists it. */
  readonly file: string;
  readonly sessionId?: string | undefined;
}
export interface PromotedSegment {
  /** Flat library file name. It is deterministic: the same source and cut-out always give the same name. */
  readonly filename: string;
  readonly url: string;
  /** The file name without its extension: what a node stores as `serverNodeId`. */
  readonly stem: string;
  readonly index: number;
  readonly name: string;
  /** False when the file was already in the library (a repeated request). */
  readonly created: boolean;
}

export const promotedSegmentName = (hash: string, index: number) => `seg_${hash}_${index}.png`;

/**
 * Test seams: `beforeRead` runs just before the cut-out bytes are read, after the request has been validated; `beforeImage` runs after
 * the record is written and just before the image is, where a failed image write is injected.
 */
export interface PromoteHooks { readonly beforeRead?: () => Promise<void>; readonly beforeImage?: () => Promise<void> }

/**
 * One promotion at a time per name and source, so two identical requests in flight share one write instead of
 * racing for the same link. The source is part of the key: a request that names another source is validated on
 * its own, never answered with someone else's success.
 */
const inflight = new Map<string, Promise<PromotedSegment>>();

/**
 * Copies one cut-out into the library as a plain image, so it can feed the next node like any generated file.
 * Free and local: it reads the manifest the segment run already wrote and never calls the cloud. Only a cut-out
 * the manifest lists, of the source that produced it, is accepted; the copy is published atomically and never
 * replaces an existing file.
 */
export function promoteSegment(root: string, input: PromoteInput, hooks: PromoteHooks = {}): Promise<PromotedSegment> {
  const parsed = FILE_PATTERN.exec(input.file);
  if (!parsed) return Promise.reject(new CloudClientError('SEGMENT_INVALID_FILENAME', 400));
  const hash = parsed[1]!, leaf = parsed[2]!;
  const key = `${root}\0${hash}\0${leaf}\0${input.source}`;
  const running = inflight.get(key);
  if (running) return running;
  const task = promote(root, input, hash, leaf, hooks).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

async function promote(root: string, input: PromoteInput, hash: string, leaf: string, hooks: PromoteHooks): Promise<PromotedSegment> {
  const source = await segmentSource(root, input.source);
  if (source.hash !== hash) throw new CloudClientError('SEGMENT_SOURCE_MISMATCH', 409);
  let manifest;
  try { manifest = await readManifest(root, hash); } catch (error) {
    if (error instanceof CloudClientError) throw error;
    throw new CloudClientError('SEGMENT_MANIFEST_INVALID', 500);
  }
  const entry = manifest?.segments.find(item => item.file === leaf);
  if (!manifest || !entry) throw new CloudClientError('SEGMENT_NOT_FOUND', 404);

  await hooks.beforeRead?.();
  const bytes = await readSegmentBytes(root, hash, entry.file);
  const filename = promotedSegmentName(hash, entry.index);
  const finalPath = join(await realpath(root), filename);
  // A different file already holds the deterministic name: refuse before any record is written next to it.
  const existing = await inspectPublished(finalPath);
  if (existing && existing.sha256 !== sha256Hex(bytes)) throw new CloudClientError('SEGMENT_PROMOTE_CONFLICT', 409);
  const sidecar = {
    kind: 'segment', derivedFrom: input.source, sourceHash: hash, segmentIndex: entry.index, name: entry.name,
    model: SEGMENT_MODEL, provider: 'cloud', format: 'png', width: entry.width, height: entry.height,
    size: `${entry.width}x${entry.height}`,
    // The time the cloud cut it out, not the time of the copy: a repeated promotion writes the same record.
    createdAt: Date.parse(manifest.createdAt),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  };
  // Sidecar first, image last (the order a generation result is published in): a library image never lacks its record.
  // An existing record wins; a retry after a crash between the two writes finds the sidecar and only adds the image.
  let wroteSidecar = false;
  try {
    // `created` is false for a record that was already there with the same bytes (a retry): it is not this call's to take back.
    wroteSidecar = (await publishBytes(`${finalPath}.json`, Buffer.from(JSON.stringify(sidecar)))).created;
  } catch (error) {
    if (!(error instanceof PublishConflictError)) throw error;
  }
  let created: boolean;
  try {
    await hooks.beforeImage?.();
    ({ created } = await publishBytes(finalPath, bytes));
  } catch (error) {
    // The image was not written, so the record this call wrote beside it is taken back, whatever the reason: a different file took the name
    // between the check and the link (it is left untouched), or the write failed for another one. A record that was already there is not ours.
    if (wroteSidecar) await unlink(`${finalPath}.json`).catch(() => undefined);
    if (error instanceof PublishConflictError) throw new CloudClientError('SEGMENT_PROMOTE_CONFLICT', 409);
    throw error;
  }
  if (created || wroteSidecar) invalidateHistoryIndex();
  return { filename, url: `/generated/${filename}`, stem: filename.slice(0, -'.png'.length), index: entry.index, name: entry.name, created };
}

export async function readSegmentBytes(root: string, hash: string, file: string): Promise<Buffer> {
  const base = await realpath(root), path = join(base, SEGMENTS_DIR_NAME, hash, file);
  try {
    const stat = await lstat(path), canonical = await realpath(path);
    if (!stat.isFile() || stat.isSymbolicLink() || !canonical.startsWith(base + sep)) throw new CloudClientError('SEGMENT_NOT_FOUND', 404);
    const bytes = await readFile(canonical);
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new CloudClientError('SEGMENT_PNG_INVALID', 502);
    return bytes;
  } catch (error) {
    if (error instanceof CloudClientError) throw error;
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new CloudClientError('SEGMENT_NOT_FOUND', 404);
    throw error;
  }
}
