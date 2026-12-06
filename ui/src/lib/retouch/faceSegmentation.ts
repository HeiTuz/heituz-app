import type { DetectionResult, FaceCropRect, FaceSegmentation, Landmark, SegmentationMasks, Size } from "./detectTypes";
import { MASK_SIZE } from "./detectTypes";
import { topologyForPoints } from "./face/topology";

/** A face whose bounding box covers fewer than this many pixels of the 256 mask grid (on its shorter side) gets its own crop pass. */
export const SMALL_FACE_GRID_PX = 96;
/** The crop side is this many times the longer side of the face box, in real pixels, so hair, neck and shoulders stay in context. */
export const FACE_CROP_SCALE = 2;
/** Fraction of the crop side, measured from an interior crop edge, over which the crop probability fades into the global one. */
export const FACE_CROP_BLEND = 0.1;
const EDGE = 1e-6;

interface Box { left: number; top: number; width: number; height: number }

function faceBox(face: readonly Landmark[]): Box | null {
  const mesh = topologyForPoints(face).meshPointCount;
  if (face.length < mesh) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < mesh; i += 1) {
    const { x, y } = face[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return right - left > 0.01 && bottom - top > 0.01 ? { left, top, width: right - left, height: bottom - top } : null;
}

/** True when the face box has too few pixels on the 256 grid for the global mask to describe its parts. */
export function isSmallFace(box: Box): boolean {
  return Math.min(box.width, box.height) * MASK_SIZE < SMALL_FACE_GRID_PX;
}

/**
 * A square crop (in real pixels of `size`) centered on the face box, FACE_CROP_SCALE times its longer side, shifted
 * inside the image when it would cross an edge and shrunk only when the image itself is smaller. Returned normalized.
 */
export function faceCropRect(box: Box, size: Size): FaceCropRect {
  const side = Math.min(Math.max(box.width * size.width, box.height * size.height) * FACE_CROP_SCALE, size.width, size.height);
  const cx = (box.left + box.width / 2) * size.width, cy = (box.top + box.height / 2) * size.height;
  const left = Math.max(0, Math.min(size.width - side, cx - side / 2));
  const top = Math.max(0, Math.min(size.height - side, cy - side / 2));
  return { left: left / size.width, top: top / size.height, width: side / size.width, height: side / size.height };
}

/** A square crop shorter than the face box would show only part of that face, so such a face keeps the global map. */
function containsBox(crop: FaceCropRect, box: Box): boolean {
  return crop.left <= box.left + EDGE && crop.top <= box.top + EDGE
    && crop.left + crop.width >= box.left + box.width - EDGE
    && crop.top + crop.height >= box.top + box.height - EDGE;
}

/** Up to `max` small faces, in detection order, with the crop each one needs. */
export function selectFaceCrops(faces: readonly (readonly Landmark[])[], size: Size, max: number): { faceIndex: number; crop: FaceCropRect }[] {
  const picked: { faceIndex: number; crop: FaceCropRect }[] = [];
  faces.forEach((face, faceIndex) => {
    const box = picked.length < max ? faceBox(face) : null;
    if (!box || !isSmallFace(box)) return;
    const crop = faceCropRect(box, size);
    if (containsBox(crop, box)) picked.push({ faceIndex, crop });
  });
  return picked;
}

/** Bilinear read of one class at normalized (x, y), clamped at the map edge. */
export function sampleClass(mask: SegmentationMasks, kind: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(mask.width - 1, x * mask.width - 0.5));
  const py = Math.max(0, Math.min(mask.height - 1, y * mask.height - 0.5));
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const x1 = Math.min(mask.width - 1, x0 + 1), y1 = Math.min(mask.height - 1, y0 + 1);
  const d = mask.classes[kind];
  const a = d[y0 * mask.width + x0] * (1 - (px - x0)) + d[y0 * mask.width + x1] * (px - x0);
  const b = d[y1 * mask.width + x0] * (1 - (px - x0)) + d[y1 * mask.width + x1] * (px - x0);
  return a * (1 - (py - y0)) + b * (py - y0);
}

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };

/** Weight of the crop at normalized image point (u, v): 0 outside, 1 inside the blend band, fading over interior edges only. */
export function cropWeight(crop: FaceCropRect, u: number, v: number): number {
  const cu = (u - crop.left) / crop.width, cv = (v - crop.top) / crop.height;
  if (cu <= 0 || cu >= 1 || cv <= 0 || cv >= 1) return 0;
  const gap = (t: number, atStart: boolean, atEnd: boolean) => Math.min(atStart ? Infinity : t, atEnd ? Infinity : 1 - t);
  const d = Math.min(
    gap(cu, crop.left <= EDGE, crop.left + crop.width >= 1 - EDGE),
    gap(cv, crop.top <= EDGE, crop.top + crop.height >= 1 - EDGE),
  );
  return d === Infinity ? 1 : smooth(d / FACE_CROP_BLEND);
}

export type ClassSampler = (kind: number, u: number, v: number) => number;

/**
 * Class sampler for one selected face: inside its crop the crop probability, fading to the global map over the crop's
 * interior edges, and the global map unchanged everywhere else or when the face has no crop.
 */
export function createClassSampler(detection: DetectionResult | null, faceIndex: number): ClassSampler {
  const global = detection?.segmentation;
  const entry: FaceSegmentation | undefined = detection?.faceSegmentations?.find((item) => item.faceIndex === faceIndex);
  if (!global) return () => 0;
  if (!entry) return (kind, u, v) => sampleClass(global, kind, u, v);
  const { crop, masks } = entry;
  return (kind, u, v) => {
    const w = cropWeight(crop, u, v);
    if (w === 0) return sampleClass(global, kind, u, v);
    const inner = sampleClass(masks, kind, (u - crop.left) / crop.width, (v - crop.top) / crop.height);
    return w === 1 ? inner : sampleClass(global, kind, u, v) * (1 - w) + inner * w;
  };
}
