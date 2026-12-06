import type { Landmark } from "../detectTypes";

/** Mean x of a face's landmarks (0..1 over the image); non-finite points are skipped, a face with none sorts last. */
function centerX(face: readonly Landmark[]): number {
  let sum = 0;
  let count = 0;
  for (const point of face) {
    if (!Number.isFinite(point.x)) continue;
    sum += point.x;
    count += 1;
  }
  return count ? sum / count : Infinity;
}

/**
 * Faces from the photo's left to its right. The detector returns them in the order it scored them, which tells the user
 * nothing, so the backend sorts once, before anything stores a face index (crop passes, faceSegmentations, selection).
 * Equal positions keep the detector's order, so the result is deterministic.
 */
export function sortFacesLeftToRight<T extends readonly Landmark[]>(faces: readonly T[]): T[] {
  return faces
    .map((face, index) => ({ face, index, x: centerX(face) }))
    .sort((a, b) => (a.x - b.x) || (a.index - b.index))
    .map((entry) => entry.face);
}
