import type { DetectionResult, Landmark } from "./detectTypes";
import { MOUTH_OPEN_RATIO } from "./skinMath";
import { MEDIAPIPE_478, topologyForPoints } from "./face/topology";

/** MediaPipe face-mesh index rings (canonical order, closed polygons). */
export const FACE_OVAL = [...MEDIAPIPE_478.faceOval];
export const EYE_RIGHT = [...MEDIAPIPE_478.eyeRing[0]];
export const EYE_LEFT = [...MEDIAPIPE_478.eyeRing[1]];
export const BROW_RIGHT = [...MEDIAPIPE_478.browRing[0]];
export const BROW_LEFT = [...MEDIAPIPE_478.browRing[1]];
export const LIPS_OUTER = [...MEDIAPIPE_478.lipsOuter];
export const LIPS_INNER = [...MEDIAPIPE_478.lipsInner];
export const NOSTRILS = [...MEDIAPIPE_478.nostrils];

/** Closed index rings of one face, in the numbering of its detector (person's right, photo left, first in each pair). */
export interface FaceRings {
  faceOval: readonly number[];
  eyes: readonly [readonly number[], readonly number[]];
  brows: readonly [readonly number[], readonly number[]];
  lipsOuter: readonly number[];
  lipsInner: readonly number[];
  nostrils: readonly number[];
}

export function ringsOf(face: readonly Landmark[]): FaceRings {
  const t = topologyForPoints(face);
  return { faceOval: t.faceOval, eyes: t.eyeRing, brows: t.browRing, lipsOuter: t.lipsOuter, lipsInner: t.lipsInner, nostrils: t.nostrils };
}

export interface Pt {
  x: number;
  y: number;
}

export interface Plane {
  data: Float32Array;
  width: number;
  height: number;
}

export function newPlane(width: number, height: number): Plane {
  return { data: new Float32Array(width * height), width, height };
}

/** Landmarks of one ring in pixel units of a width x height grid. */
export function ring(face: readonly Landmark[], indices: readonly number[], width: number, height: number): Pt[] {
  return indices.map((i) => ({ x: face[i].x * width, y: face[i].y * height }));
}

/** Scales a polygon around its centre; sx and sy grow it (or shrink it below 1). */
export function grow(points: readonly Pt[], sx: number, sy: number): Pt[] {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  return points.map((p) => ({ x: cx + (p.x - cx) * sx, y: cy + (p.y - cy) * sy }));
}

/** Even-odd scanline fill, writing value into plane (max with what is there). */
export function fillPolygon(plane: Plane, points: readonly Pt[], value = 1): void {
  if (points.length < 3) return;
  const { width, height, data } = plane;
  const top = Math.max(0, Math.floor(Math.min(...points.map((p) => p.y))));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...points.map((p) => p.y))));
  for (let y = top; y <= bottom; y += 1) {
    const cross: number[] = [];
    const sy = y + 0.5;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) cross.push(a.x + ((sy - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    cross.sort((p, q) => p - q);
    for (let k = 0; k + 1 < cross.length; k += 2) {
      const from = Math.max(0, Math.ceil(cross[k] - 0.5));
      const to = Math.min(width - 1, Math.floor(cross[k + 1] - 0.5));
      for (let x = from; x <= to; x += 1) data[y * width + x] = Math.max(data[y * width + x], value);
    }
  }
}

export function fillDisc(plane: Plane, center: Pt, radius: number, value = 1): void {
  const { width, height, data } = plane;
  const y0 = Math.max(0, Math.floor(center.y - radius));
  const y1 = Math.min(height - 1, Math.ceil(center.y + radius));
  const x0 = Math.max(0, Math.floor(center.x - radius));
  const x1 = Math.min(width - 1, Math.ceil(center.x + radius));
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
    if ((x + 0.5 - center.x) ** 2 + (y + 0.5 - center.y) ** 2 <= radius * radius) data[y * width + x] = Math.max(data[y * width + x], value);
  }
}

/** Separable box blur repeated three times (close to a Gaussian); radius in pixels. */
export function blurPlane(plane: Plane, radius: number): void {
  const r = Math.round(radius);
  if (r < 1) return;
  const { width, height, data } = plane;
  const tmp = new Float32Array(data.length);
  const pass = (src: Float32Array, dst: Float32Array, length: number, lines: number, stride: number, step: number) => {
    const norm = 1 / (2 * r + 1);
    for (let line = 0; line < lines; line += 1) {
      const offset = line * stride;
      let sum = 0;
      for (let i = -r; i <= r; i += 1) sum += src[offset + Math.min(length - 1, Math.max(0, i)) * step];
      for (let i = 0; i < length; i += 1) {
        dst[offset + i * step] = sum * norm;
        sum += src[offset + Math.min(length - 1, i + r + 1) * step] - src[offset + Math.max(0, i - r) * step];
      }
    }
  };
  for (let n = 0; n < 3; n += 1) {
    pass(data, tmp, width, height, width, 1);
    pass(tmp, data, height, width, 1, width);
  }
}

/** Horizontal distance between the cheek landmarks, as a fraction of the image width. */
export function faceWidth(face: readonly Landmark[]): number {
  const ends = topologyForPoints(face).widthEnds;
  const [right, left] = [face[ends[0]], face[ends[1]]];
  return Math.hypot(left.x - right.x, left.y - right.y);
}

export function mouthOpen(face: readonly Landmark[], detection: DetectionResult): boolean {
  const ratio = detection.original.width / detection.original.height;
  const t = topologyForPoints(face);
  const [upper, lower] = [face[t.upperLipInner], face[t.lowerLipInner]];
  const gap = Math.hypot(upper.x - lower.x, (upper.y - lower.y) / ratio);
  return gap >= faceWidth(face) * MOUTH_OPEN_RATIO;
}
