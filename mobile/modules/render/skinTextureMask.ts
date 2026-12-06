/**
 * 얼굴별 face-skin 평면. 정본 ui/src/lib/retouch/skinMask.ts의
 * buildSkinMasks(detection, faceIndex, "face", width, height,
 * { neck: false, outline: "legacy" }).skin 경로만 값이 같게 옮긴 것이다.
 * 계산 순서는 정본과 같다: 분할 확률 → 블러 → 랜드마크 타원(legacy) 곱 →
 * 눈·눈썹·입술·콧구멍 보호. neck 링크와 wide outline, eye·teeth·region
 * 평면은 skin 값에 영향이 없어 제외했다.
 */

import {
  blurPlane, faceWidth, fillDisc, fillPolygon, grow, newPlane, ring, type Plane,
} from "./skinTextureGeometry";
import { skinTextureTopologyForPoints } from "./skinTextureTopology";

/** SelfieMulticlass 클래스 순서(정본 SEGMENT_CLASSES). */
const HAIR = 1;
const FACE_SKIN = 3;

export interface TextureMaskSize {
  readonly width: number;
  readonly height: number;
}

/** 정본 SegmentationMasks의 클래스 평면들(SEGMENT_CLASSES 순서). */
export interface TextureMaskPlanes extends TextureMaskSize {
  readonly classes: readonly Float32Array[];
}

export interface TextureMaskPoint {
  readonly x: number;
  readonly y: number;
}

/** 정본 FaceSegmentation. masks는 crop 영역만 덮는다. */
export interface TextureMaskFaceSegmentation {
  readonly faceIndex: number;
  readonly crop: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly masks: TextureMaskPlanes;
}

export interface TextureMaskDetection {
  readonly faces: readonly (readonly TextureMaskPoint[] | null | undefined)[];
  readonly segmentation: TextureMaskPlanes | null;
  readonly faceSegmentations?: readonly TextureMaskFaceSegmentation[];
}

export type ClassSampler = (kind: number, u: number, v: number) => number;

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };

/** 한 클래스를 정규화 좌표에서 쌍선형으로 읽는다(가장자리에서 클램프). 정본 sampleClass와 같다. */
export function sampleClass(mask: TextureMaskPlanes, kind: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(mask.width - 1, x * mask.width - 0.5));
  const py = Math.max(0, Math.min(mask.height - 1, y * mask.height - 0.5));
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const x1 = Math.min(mask.width - 1, x0 + 1), y1 = Math.min(mask.height - 1, y0 + 1);
  const d = mask.classes[kind];
  const a = d[y0 * mask.width + x0] * (1 - (px - x0)) + d[y0 * mask.width + x1] * (px - x0);
  const b = d[y1 * mask.width + x0] * (1 - (px - x0)) + d[y1 * mask.width + x1] * (px - x0);
  return a * (1 - (py - y0)) + b * (py - y0);
}

const EDGE = 1e-6;
/** 크롭 안쪽 가장자리에서 크롭 확률이 전역 확률로 사라지는 폭(크롭 변의 비율). */
const FACE_CROP_BLEND = 0.1;

/** 정규화 점 (u, v)에서 크롭의 가중치: 밖은 0, 안은 1, 안쪽 가장자리에서만 사라진다. */
export function cropWeight(crop: TextureMaskFaceSegmentation["crop"], u: number, v: number): number {
  const cu = (u - crop.left) / crop.width, cv = (v - crop.top) / crop.height;
  if (cu <= 0 || cu >= 1 || cv <= 0 || cv >= 1) return 0;
  const gap = (t: number, atStart: boolean, atEnd: boolean) => Math.min(atStart ? Infinity : t, atEnd ? Infinity : 1 - t);
  const d = Math.min(
    gap(cu, crop.left <= EDGE, crop.left + crop.width >= 1 - EDGE),
    gap(cv, crop.top <= EDGE, crop.top + crop.height >= 1 - EDGE),
  );
  return d === Infinity ? 1 : smooth(d / FACE_CROP_BLEND);
}

/**
 * 한 얼굴의 클래스 샘플러: 크롭 안에서는 크롭 확률, 크롭 안쪽 가장자리에서 전역
 * 맵으로 사라지고, 그 밖이나 크롭이 없는 얼굴은 전역 맵 그대로다. 정본
 * createClassSampler와 같다.
 */
export function createClassSampler(detection: TextureMaskDetection, faceIndex: number): ClassSampler {
  const global = detection.segmentation;
  const entry: TextureMaskFaceSegmentation | undefined = detection.faceSegmentations?.find((item) => item.faceIndex === faceIndex);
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

/** 얼굴 피부 확률에서 머리카락을 뺀다. texture 평면은 몸통 피부를 섞지 않는다(scope "face"). */
function segmentSkin(sample: ClassSampler, width: number, height: number, data: Float32Array): void {
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    const face = sample(FACE_SKIN, u, v);
    const hair = sample(HAIR, u, v);
    data[y * width + x] = smooth((face - 0.3) / 0.4) * (1 - smooth((hair - 0.25) / 0.4));
  }
}

/**
 * 랜드마크 타원을 가중 평면으로 만든다. legacy outline은 옆으로 1.02배만
 * 늘리고 헤어라인 올림은 하지 않는다(정본 outlineWeight의 lift=false 경로).
 */
function legacyOutline(face: readonly TextureMaskPoint[], blur: number, width: number, height: number): Plane {
  const plane = newPlane(width, height);
  const oval = grow(ring(face, skinTextureTopologyForPoints(face).faceOval, width, height), 1.02, 1.0);
  fillPolygon(plane, oval);
  blurPlane(plane, blur);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] = Math.min(1, plane.data[i] * 1.5);
  return plane;
}

/** 눈·눈썹·입술·콧구멍을 평면에서 파낸다(정본 protect와 같다). */
function protect(plane: Plane, face: readonly TextureMaskPoint[], feather: number): void {
  const { width, height } = plane;
  const hole = newPlane(width, height);
  const rings = skinTextureTopologyForPoints(face);
  for (const eye of [rings.eyeRing[1], rings.eyeRing[0]]) fillPolygon(hole, grow(ring(face, eye, width, height), 1.3, 1.9));
  for (const brow of [rings.browRing[1], rings.browRing[0]]) fillPolygon(hole, grow(ring(face, brow, width, height), 1.08, 1.5));
  fillPolygon(hole, grow(ring(face, rings.lipsOuter, width, height), 1.12, 1.25));
  const fw = faceWidth(face) * width;
  for (const index of rings.nostrils) fillDisc(hole, { x: face[index].x * width, y: face[index].y * height }, fw * 0.045);
  blurPlane(hole, feather);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] *= 1 - smooth(hole.data[i] / 0.6);
}

/**
 * 얼굴 하나의 face-skin 평면(0..1 float, width x height). 얼굴이 유효하지
 * 않거나 분할이 없으면 null을 돌려주고 texture 팩은 그 얼굴을 건너뛴다.
 */
export function textureFaceSkinPlane(
  detection: TextureMaskDetection, faceIndex: number, width: number, height: number,
): Float32Array | null {
  const face = detection.faces[faceIndex];
  const valid = !!face && face.length === skinTextureTopologyForPoints(face).pointCount
    && face.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!valid || !detection.segmentation) return null;
  const fw = faceWidth(face) * width;
  const feather = Math.max(1, fw * 0.025);
  const data = new Float32Array(width * height);
  segmentSkin(createClassSampler(detection, faceIndex), width, height, data);
  blurPlane({ data, width, height }, Math.max(1, fw * 0.02));
  const legacy = legacyOutline(face, feather, width, height);
  for (let i = 0; i < data.length; i += 1) data[i] *= legacy.data[i];
  protect({ data, width, height }, face, feather);
  return data;
}
