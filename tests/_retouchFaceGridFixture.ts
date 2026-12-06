import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark, SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { buildFaceHandles } from "../ui/src/lib/retouch/face/registry.ts";
import type { Handle } from "../ui/src/lib/retouch/face/handle.ts";
import { FACE_KEYS, faceRange, normalizeFace, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { realLandmarks, R7_FACE_KEYS as FACE_SUPPORTED_KEYS } from "./_retouchFaceRealFixture.ts";

export type Values = Partial<Record<FaceKey, number>>;

export const MAP_SIZE = 512;
/** Face width in the square 1024px frame, in image-width units. */
const FACE_WIDTH = 0.26;

const SCALE = FACE_WIDTH / (realLandmarks[454].x - realLandmarks[234].x);

/** The real front-ish landmark set moved into a square frame: centred on the 234-454 midpoint at (0.5, 0.46), 0.26 wide, pixel aspect kept. */
export function fakeFace(): Landmark[] {
  const middle = (realLandmarks[234].x + realLandmarks[454].x) / 2;
  return realLandmarks.map((p) => ({
    x: 0.5 + (p.x - middle) * SCALE,
    y: 0.46 + (p.y - realLandmarks[1].y) * SCALE * (1440 / 1080),
    z: 0,
  }));
}

/** Face-skin ellipse (rx 0.2, ry 0.28) whose edge ramps over `ramp` ellipse radii; null covers the whole frame. */
export function softMask(size: number, ramp: number | null): SegmentationMasks {
  const classes = Array.from({ length: 6 }, () => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const dx = ((x + 0.5) / size - 0.5) / 0.2;
    const dy = ((y + 0.5) / size - 0.46) / 0.28;
    const face = ramp === null ? 1 : Math.max(0, Math.min(1, (1 - Math.hypot(dx, dy)) / ramp));
    classes[3][y * size + x] = face;
    classes[0][y * size + x] = 1 - face;
  }
  return { width: size, height: size, classes };
}

export function detectionFor(ramp: number | null): DetectionResult {
  return {
    imageId: "grid", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces: [fakeFace()], poses: null, segmentation: softMask(256, ramp),
  };
}

/** Output -> source map (normalised RG) for a face adjustment on a square image. */
export function faceMap(values: Values, ramp: number | null) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, normalizeFace({ values }), detectionFor(ramp));
  return map;
}

export function handlesFor(values: Values): Handle[] {
  return buildFaceHandles(normalizeFace({ values }), fakeFace(), detectionFor(null));
}

/** Every supported key at one end of its range: the maximum, or the minimum where the key has one. */
export function allKeys(end: "max" | "min"): Values {
  return Object.fromEntries(FACE_SUPPORTED_KEYS.map((key) => {
    const { min, max } = faceRange(key);
    return [key, end === "max" || min === 0 ? max : min];
  }));
}

/** Distance, in handle radii, to the nearest handle (the image is square, so each ellipse is a circle). */
export function nearestHandleDistance(handles: readonly Handle[], x: number, y: number): number {
  let best = Infinity;
  for (const h of handles) best = Math.min(best, Math.hypot((x - h.x) / h.rx, (y - h.y) / h.ry));
  return best;
}

export { FACE_KEYS };
