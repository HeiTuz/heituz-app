import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { SEGMENTS_DIR_NAME } from '../appPaths.js';
import { atomicWriteJson } from '../atomicWrite.js';
import { CloudClientError } from '../cloud/client.js';
import type { CloudSegmentView } from '../../shared/cloud/segments.js';
import { placeSegment, type Placement, type SegmentFrame } from './placement.js';

/** Where the cut-out sits in the sent frame (top-left, frame pixels). `null` records that it was looked for and not found. */
const placeSchema = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(),
  method: z.enum(['exact', 'approx']), score: z.number().min(0).max(1) });
const sizeSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
// Version 2 only adds optional fields (the readers strip what they do not know), so a version 1 manifest still parses and an older app
// still reads a version 2 one.
const itemSchema = z.object({ index: z.number().int().nonnegative(), name: z.string(),
  file: z.string().regex(/^\d+\.png$/), width: z.number().int().positive(), height: z.number().int().positive(),
  place: placeSchema.nullable().optional(), areaRatio: z.number().min(0).max(1).optional() });
export const manifestSchema = z.object({ sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime(), segments: z.array(itemSchema),
  frame: sizeSchema.optional(), source: sizeSchema.optional(), placementVersion: z.literal(1).optional() });
export type Manifest = z.infer<typeof manifestSchema>;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const placementFields = (p: Placement): Pick<Manifest['segments'][number], 'place' | 'areaRatio'> =>
  ({ place: p.place, ...(p.areaRatio === undefined ? {} : { areaRatio: p.areaRatio }) });
export const frameFields = (frame: SegmentFrame): Pick<Manifest, 'frame' | 'source' | 'placementVersion'> =>
  ({ frame: { width: frame.width, height: frame.height }, source: { ...frame.source }, placementVersion: 1 });
export const segmentFolder = (root: string, hash: string) => join(root, SEGMENTS_DIR_NAME, hash);

export async function segmentSource(root: string, filename: string) {
  if (!filename || isAbsolute(filename) || /[\0\\]/.test(filename) || filename.split('/').includes('..')) {
    throw new CloudClientError('SEGMENT_INVALID_FILENAME', 400);
  }
  const base = await realpath(root), target = resolve(base, filename);
  if (!target.startsWith(base + sep)) throw new CloudClientError('SEGMENT_INVALID_FILENAME', 400);
  try {
    const stat = await lstat(target), canonical = await realpath(target);
    if (!stat.isFile() || stat.isSymbolicLink() || !canonical.startsWith(base + sep)) {
      throw new CloudClientError('SEGMENT_INVALID_FILENAME', 400);
    }
    const bytes = await readFile(canonical);
    return { bytes, hash: createHash('sha256').update(bytes).digest('hex'), relative: canonical.slice(base.length + 1) };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new CloudClientError('SEGMENT_SOURCE_NOT_FOUND', 404);
    throw error;
  }
}
export async function readManifest(root: string, hash: string): Promise<Manifest | null> {
  try {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(segmentFolder(root, hash), 'manifest.json'), 'utf8')));
    if (manifest.sourceHash !== hash) throw new CloudClientError('SEGMENT_MANIFEST_INVALID', 500);
    return manifest;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}
async function savePng(path: string, bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  if (!buffer.subarray(0, 8).equals(signature)) throw new CloudClientError('SEGMENT_PNG_INVALID', 502);
  try {
    const image = sharp(buffer, { limitInputPixels: 25_000_000 });
    const meta = await image.metadata();
    if (meta.format !== 'png' || !meta.width || !meta.height || !meta.hasAlpha) throw new CloudClientError('SEGMENT_PNG_INVALID', 502);
    await image.raw().toBuffer();
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, buffer, { flag: 'wx' });
    await rename(temp, path);
    return { width: meta.width, height: meta.height };
  } catch (error) {
    if (error instanceof CloudClientError) throw error;
    throw new CloudClientError('SEGMENT_PNG_INVALID', 502);
  }
}
/** A cut-out is looked for in the frame that was sent; without a frame (a caller that has none) the manifest is the plain version 1. */
export async function storeSegments(root: string, hash: string, result: CloudSegmentView,
  download: (url: string, signal: AbortSignal) => Promise<Uint8Array>, signal: AbortSignal, frame?: SegmentFrame): Promise<Manifest> {
  const base = await realpath(root);
  const parent = join(base, SEGMENTS_DIR_NAME), folder = segmentFolder(base, hash);
  await mkdir(parent, { recursive: true });
  if (await realpath(parent) !== resolve(parent)) throw new CloudClientError('SEGMENT_INVALID_FILENAME', 400);
  const staging = join(parent, `${hash}.${randomUUID()}.tmp`);
  await mkdir(staging);
  try {
    const segments: Manifest['segments'] = [];
    for (const item of result.segments) {
      const file = `${item.index}.png`, bytes = await download(item.maskUrl, signal);
      const size = await savePng(join(staging, file), bytes);
      const placement = frame ? await placeSegment(frame, Buffer.from(bytes)) : null;
      segments.push({ index: item.index, name: item.name, file, ...size, ...(placement ? placementFields(placement) : {}) });
    }
    const manifest: Manifest = { sourceHash: hash, createdAt: new Date().toISOString(), segments, ...(frame ? frameFields(frame) : {}) };
    await atomicWriteJson(join(staging, 'manifest.json'), manifest);
    await rename(staging, folder);
    return manifest;
  } finally { await rm(staging, { recursive: true, force: true }); }
}
