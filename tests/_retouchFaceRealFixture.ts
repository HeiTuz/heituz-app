import { readFileSync } from "node:fs";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark, SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { buildFaceHandles } from "../ui/src/lib/retouch/face/registry.ts";
import type { Handle } from "../ui/src/lib/retouch/face/handle.ts";
import { FACE_GROUPS, FACE_KEYS, normalizeFace, type FaceAdjustment, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";

export const MAP_SIZE = 512;
export const R7_FACE_KEYS = [...FACE_GROUPS.shape, ...FACE_GROUPS.brows, ...FACE_GROUPS.eyes, ...FACE_GROUPS.nose, ...FACE_GROUPS.mouth, ...FACE_GROUPS.symmetry];
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

const file = JSON.parse(readFileSync(new URL("./fixtures/retouch-face-landmarks.json", import.meta.url), "utf8")) as {
  width: number; height: number; points: [number, number][];
};

/** A real front-ish face (478 landmarks) from a generated portrait; z is zero. */
export const realLandmarks: Landmark[] = file.points.map(([x, y]) => ({ x, y, z: 0 }));

function inside(x: number, y: number, polygon: readonly Landmark[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** Face skin inside the oval, hair in an ellipse above it, background elsewhere; edges blurred two cells. */
export function realMask(size = 256): SegmentationMasks {
  const oval = OVAL.map((i) => realLandmarks[i]);
  const top = realLandmarks[10];
  const fw = (realLandmarks[454].x - realLandmarks[234].x);
  const classes = Array.from({ length: 6 }, () => new Float32Array(size * size));
  const raw = new Float32Array(size * size);
  const kind = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const px = (x + 0.5) / size;
    const py = (y + 0.5) / size;
    const hair = ((px - top.x) / (fw * 0.85)) ** 2 + ((py - top.y - fw * 0.1) / (fw * 0.9)) ** 2 < 1 && py < top.y + fw * 0.35;
    kind[y * size + x] = inside(px, py, oval) ? 3 : hair ? 1 : 0;
    raw[y * size + x] = 1;
  }
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const counts = [0, 0, 0, 0];
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const k = kind[Math.max(0, Math.min(size - 1, y + dy)) * size + Math.max(0, Math.min(size - 1, x + dx))];
      counts[k] += 1;
    }
    for (const c of [0, 1, 3]) classes[c][y * size + x] = counts[c] / 25;
  }
  return { width: size, height: size, classes };
}

export function realDetection(): DetectionResult {
  return {
    imageId: "real", original: { width: file.width, height: file.height }, input: { width: file.width, height: file.height },
    kinds: ["face", "segmentation"], faces: [realLandmarks], poses: null, segmentation: realMask(),
  };
}

export function faceWith(values: Partial<Record<FaceKey, number>>): FaceAdjustment {
  return normalizeFace({ values });
}

export function allKeys(value: number): Partial<Record<FaceKey, number>> {
  return Object.fromEntries(FACE_KEYS.map((key) => [key, Math.min(value, key === "faceSymmetry" || key === "eyeLevel" || key === "eyeBalance" ? 100 : value)]));
}

export function realMap(values: Partial<Record<FaceKey, number>>, detection = realDetection()) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, faceWith(values), detection);
  return map;
}

export function realHandles(values: Partial<Record<FaceKey, number>>, detection = realDetection()): Handle[] {
  return buildFaceHandles(faceWith(values), realLandmarks, detection);
}

type Map2 = ReturnType<typeof realMap>;
const N = MAP_SIZE;
const at = (map: Map2, ix: number, iy: number, axis: 0 | 1) => map.data[(iy * N + ix) * 2 + axis];
export const cell = (i: number) => (i + 0.5) / N;

/** Displacement (source - output) at one map cell in normalized units. */
export function shiftAt(map: Map2, ix: number, iy: number): [number, number] {
  return [at(map, ix, iy, 0) - cell(ix), at(map, ix, iy, 1) - cell(iy)];
}

/** Minimum determinant of the output -> source Jacobian by central differences. */
export function minJacobian(map: Map2): number {
  let min = Infinity;
  for (let y = 1; y < N - 1; y += 1) for (let x = 1; x < N - 1; x += 1) {
    const sxx = (at(map, x + 1, y, 0) - at(map, x - 1, y, 0)) * N / 2;
    const sxy = (at(map, x, y + 1, 0) - at(map, x, y - 1, 0)) * N / 2;
    const syx = (at(map, x + 1, y, 1) - at(map, x - 1, y, 1)) * N / 2;
    const syy = (at(map, x, y + 1, 1) - at(map, x, y - 1, 1)) * N / 2;
    min = Math.min(min, sxx * syy - sxy * syx);
  }
  return min;
}

/** Largest shift (in map cells) of cells outside every handle ellipse. */
export function outsideHandleShift(map: Map2, handles: readonly Handle[]): number {
  let worst = 0;
  for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) {
    const px = cell(x);
    const py = cell(y);
    if (handles.some((h) => ((px - h.x) / h.rx) ** 2 + ((py - h.y) / h.ry) ** 2 < 1.0005)) continue;
    const [dx, dy] = shiftAt(map, x, y);
    worst = Math.max(worst, Math.hypot(dx, dy) * N);
  }
  return worst;
}

/** Largest shift (in map cells) where the segmentation says background with at least 95% confidence. */
export function backgroundShift(map: Map2, mask: SegmentationMasks): number {
  let worst = 0;
  for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) {
    const mx = Math.min(mask.width - 1, Math.floor(cell(x) * mask.width));
    const my = Math.min(mask.height - 1, Math.floor(cell(y) * mask.height));
    if (mask.classes[0][my * mask.width + mx] < 0.95) continue;
    const [dx, dy] = shiftAt(map, x, y);
    worst = Math.max(worst, Math.hypot(dx, dy) * N);
  }
  return worst;
}
