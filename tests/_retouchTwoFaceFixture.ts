import type { DetectionResult, Landmark, SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

/**
 * Two real 478-point faces side by side: the real fixture face and a copy of it moved one image width to the right on a
 * canvas twice as wide. A pure translation in pixel space, so both faces have the real face's size and shape (width 499 px
 * on a 2160 x 1440 image) and every displacement the engine draws for one must equal the other's.
 */
const base = realDetection();
export const TWO_FACE_WIDTH = base.original.width * 2;
export const TWO_FACE_HEIGHT = base.original.height;

const wide = (points: readonly Landmark[], offset: 0 | 1): Landmark[] => points.map((p) => ({ ...p, x: (p.x + offset) / 2 }));

function wideMask(mask: SegmentationMasks): SegmentationMasks {
  const width = mask.width * 2;
  const classes = mask.classes.map((plane) => {
    const out = new Float32Array(width * mask.height);
    for (let y = 0; y < mask.height; y += 1) {
      out.set(plane.subarray(y * mask.width, (y + 1) * mask.width), y * width);
      out.set(plane.subarray(y * mask.width, (y + 1) * mask.width), y * width + mask.width);
    }
    return out;
  });
  return { width, height: mask.height, classes };
}

/** Detection with the left face as index 0 and the translated copy as index 1. */
export function twoFaceDetection(): DetectionResult {
  return {
    imageId: "two", original: { width: TWO_FACE_WIDTH, height: TWO_FACE_HEIGHT }, input: { width: TWO_FACE_WIDTH, height: TWO_FACE_HEIGHT },
    kinds: ["face", "segmentation"], faces: [wide(realLandmarks, 0), wide(realLandmarks, 1)], poses: null, segmentation: wideMask(base.segmentation!),
  };
}

/** Largest displacement (pixels) of the backward map over the columns between two normalized x positions. */
export function maxShiftBetween(map: { data: Float32Array; width: number; height: number }, from: number, to: number): number {
  let worst = 0;
  for (let y = 0; y < map.height; y += 1) for (let x = 0; x < map.width; x += 1) {
    const cx = (x + 0.5) / map.width;
    if (cx < from || cx >= to) continue;
    const i = (y * map.width + x) * 2;
    worst = Math.max(worst, Math.hypot((map.data[i] - cx) * TWO_FACE_WIDTH, (map.data[i + 1] - (y + 0.5) / map.height) * TWO_FACE_HEIGHT));
  }
  return worst;
}
