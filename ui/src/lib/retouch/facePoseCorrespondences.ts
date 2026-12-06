import type { Landmark, Size } from "./detectTypes";
import type { PoseCorrespondence } from "./facePoseFit";
import type { StickerVec3 } from "./skinStickerGeometry";

const CANONICAL_POINTS = 468;
const ANCHORS = [70, 107, 336, 300, 33, 133, 362, 263, 1, 98, 327, 2, 61, 291, 234, 454] as const;

/** Canonical cm, right/up/front → camera-neutral right/down/away; image points remain in source pixels. */
export function buildFacePoseCorrespondences(
  canonical: readonly StickerVec3[], face: readonly Landmark[], size: Size,
): PoseCorrespondence[] | null {
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) return null;
  if (canonical.length < CANONICAL_POINTS || face.length < CANONICAL_POINTS) return null;
  const points: PoseCorrespondence[] = [];
  for (const index of ANCHORS) {
    const model = canonical[index], image = face[index];
    if (!model || !image || !model.every(Number.isFinite) || !Number.isFinite(image.x) || !Number.isFinite(image.y)) return null;
    const x = image.x * size.width, y = image.y * size.height;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    points.push({ world: [model[0], -model[1], -model[2]], image: [x, y] });
  }
  return points;
}
