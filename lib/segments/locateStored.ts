import { join } from 'node:path';
import { atomicWriteJson } from '../atomicWrite.js';
import { placeSegment, segmentFrame } from './placement.js';
import { readSegmentBytes } from './promote.js';
import { frameFields, placementFields, segmentFolder, type Manifest } from './storage.js';

/**
 * Adds positions to a manifest that was written before they were recorded. The frame the service was given is made again from the
 * original with the same steps as the live request, then every stored cut-out is searched in it. Local and free. A cut-out that is
 * not found is recorded as `place: null`, so the search is never repeated for it.
 */
export async function placeStoredSegments(root: string, manifest: Manifest, sourceBytes: Buffer,
  write: (path: string, data: unknown) => Promise<void> = atomicWriteJson): Promise<Manifest> {
  const frame = await segmentFrame(sourceBytes), segments: Manifest['segments'] = [];
  for (const item of manifest.segments) {
    const png = await readSegmentBytes(root, manifest.sourceHash, item.file);
    segments.push({ ...item, ...placementFields(await placeSegment(frame, png)) });
  }
  const next: Manifest = { ...manifest, segments, ...frameFields(frame) };
  await write(join(segmentFolder(root, manifest.sourceHash), 'manifest.json'), next);
  return next;
}
