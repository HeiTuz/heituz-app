/**
 * texture 슬라이더가 쓰는 얼굴 팩(plan 8.2 V3). 정본
 * ui/src/lib/retouch/skinTexturePack.ts의 타입과 계산을 옮긴다.
 *
 * S1의 buildSkinBase는 이 팩을 만들지 않는다. 이 팩에 필요한 것은 두 가지다.
 * 1. 얼굴별 face-skin 평면: 정본 buildSkinMasks(detection, faceIndex, "face",
 *    grid.width, grid.height, { neck: false, outline: "legacy" }).skin과 같은 값
 *    (0..1 float, grid 크기). S1(Rust)은 이 판을 build_skin_masks에 같은 옵션으로
 *    두 번째로 계산해 분석 팩에 얹는다. 기본 팩의 mask 평면(neck=true, wide
 *    outline)과 값이 다르므로 재사용할 수 없다.
 * 2. 검출 입력: 랜드마크(원본 크기에 대한 0..1 비율, 478점)와 분할 얼굴 피부
 *    클래스 평면(SEGMENT_CLASSES[3] = "faceSkin", 0..1 float)이다.
 * region·pore 가중치·extraMask 계산은 이 모듈이 한다. pore material 텍스처는
 * skinPoreMaterial.ts가 만든다.
 */

/** 이미지 분수 좌표의 영역(정본 skinSurfaceRegion.ts SurfaceRegion과 같다). */
export interface SurfaceRegion {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SkinTextureFace {
  readonly region: SurfaceRegion;
  readonly mask: Uint8Array;
  readonly poreMask: Uint8Array;
}

export interface SkinTexturePack {
  readonly width: number;
  readonly height: number;
  readonly extraMask: Uint8Array;
  readonly faces: readonly SkinTextureFace[];
}

export interface SkinTextureFacePoints {
  readonly x: number;
  readonly y: number;
}

/** 검출 입력. faceSkin은 SEGMENT_CLASSES[3] "faceSkin" 평면(0..1 float)이다. */
export interface SkinTextureDetection {
  readonly original: { readonly width: number; readonly height: number };
  readonly faces: readonly (readonly SkinTextureFacePoints[] | null | undefined)[];
  readonly segmentation: {
    readonly width: number;
    readonly height: number;
    readonly faceSkin: Float32Array;
  } | null;
}

/**
 * 얼굴 피부 평면. S1이 얼굴 번호순으로 만들어 주며, 없는 번호는 null이다.
 * 값은 0..1 float이고 길이는 grid.width * grid.height여야 한다.
 */
export type FaceSkinPlane = Float32Array | null;

export type SkinTextureScope = "face" | "all";

/**
 * pore 가중치가 읽는 랜드마크 번호만 담은 조각이다. 정본
 * ui/src/lib/retouch/face/topology.ts의 MEDIAPIPE_478 값 그대로다.
 */
export interface SkinTextureTopology {
  readonly pointCount: number;
  readonly foreheadTop: number;
  readonly betweenBrows: number;
  readonly cheekPlump: readonly [number, number];
  readonly chin: number;
  readonly lowerLipBottom: number;
  readonly noseBridgeTop: number;
  readonly noseTip: number;
}

export const SKIN_TEXTURE_TOPOLOGY: SkinTextureTopology = {
  pointCount: 478,
  foreheadTop: 10,
  betweenBrows: 9,
  cheekPlump: [205, 425],
  chin: 152,
  lowerLipBottom: 17,
  noseBridgeTop: 168,
  noseTip: 1,
};

const MAX_EDGE = 512;
const BOX_PAD = 0.06;

const poreLobes = (t: SkinTextureTopology) => [
  [t.foreheadTop, t.betweenBrows, 0.36, 0.21],
  [t.cheekPlump[0], t.cheekPlump[0], 0.22, 0.18],
  [t.cheekPlump[1], t.cheekPlump[1], 0.22, 0.18],
  [t.chin, t.lowerLipBottom, 0.24, 0.12],
  [t.noseBridgeTop, t.noseTip, 0.1, 0.18],
] as const;

function gridSize(width: number, height: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const nextWidth = Math.max(1, Math.round(width * scale));
  const nextHeight = Math.max(1, Math.round(height * scale));
  return Number.isSafeInteger(nextWidth) && Number.isSafeInteger(nextHeight) ? { width: nextWidth, height: nextHeight } : null;
}

function finiteFace(face: readonly SkinTextureFacePoints[] | null | undefined): face is readonly SkinTextureFacePoints[] {
  return !!face && face.length === SKIN_TEXTURE_TOPOLOGY.pointCount
    && face.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function bounds(face: readonly SkinTextureFacePoints[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of face) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { minX, minY, maxX, maxY } : null;
}

function span(min: number, max: number, pad: number): { origin: number; size: number } | null {
  const origin = Math.min(1, Math.max(0, min - (max - min) * pad));
  const end = Math.min(1, Math.max(origin, max + (max - min) * pad));
  let size = Math.min(1 - origin, end - origin);
  if (origin + size > 1) size = 1 - origin;
  if (!Number.isFinite(origin) || !Number.isFinite(size) || origin < 0 || !(size > 0) || origin + size > 1) return null;
  return { origin, size };
}

function regionOf(box: { minX: number; minY: number; maxX: number; maxY: number }): SurfaceRegion | null {
  const horizontal = span(box.minX, box.maxX, BOX_PAD);
  const vertical = span(box.minY, box.maxY, BOX_PAD);
  return horizontal && vertical ? { left: horizontal.origin, top: vertical.origin, width: horizontal.size, height: vertical.size } : null;
}

function byte(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 255 ? 255 : Math.round(value);
}

function sampleFaceSkin(segmentation: NonNullable<SkinTextureDetection["segmentation"]>, u: number, v: number): number {
  const plane = segmentation.faceSkin;
  if (segmentation.width < 1 || segmentation.height < 1) return 0;
  const px = Math.max(0, Math.min(segmentation.width - 1, u * segmentation.width - 0.5));
  const py = Math.max(0, Math.min(segmentation.height - 1, v * segmentation.height - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(segmentation.width - 1, x0 + 1);
  const y1 = Math.min(segmentation.height - 1, y0 + 1);
  const tx = px - x0;
  const ty = py - y0;
  const read = (x: number, y: number): number => {
    const value = plane[y * segmentation.width + x] ?? 0;
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  };
  const top = read(x0, y0) * (1 - tx) + read(x1, y0) * tx;
  const bottom = read(x0, y1) * (1 - tx) + read(x1, y1) * tx;
  return top * (1 - ty) + bottom * ty;
}

function extraPlane(segmentation: NonNullable<SkinTextureDetection["segmentation"]>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4;
    out[offset] = byte(sampleFaceSkin(segmentation, (x + 0.5) / width, (y + 0.5) / height) * 255);
    out[offset + 3] = 255;
  }
  return out;
}

function poreWeight(face: readonly SkinTextureFacePoints[], boxWidth: number, boxHeight: number, u: number, v: number): number {
  let best = 0;
  for (const [first, second, radiusX, radiusY] of poreLobes(SKIN_TEXTURE_TOPOLOGY)) {
    const a = face[first];
    const b = face[second];
    const rx = radiusX * boxWidth;
    const ry = radiusY * boxHeight;
    if (!a || !b || !(rx > 0) || !(ry > 0)) continue;
    const nx = (u - (a.x + b.x) / 2) / rx;
    const ny = (v - (a.y + b.y) / 2) / ry;
    const radius = nx * nx + ny * ny;
    if (!Number.isFinite(radius)) continue;
    const weight = Math.exp(-2 * radius);
    if (weight > best) best = weight;
  }
  return best > 1 ? 1 : best > 0 ? best : 0;
}

function buildFace(
  detection: SkinTextureDetection,
  faceSkin: Float32Array,
  faceIndex: number,
  width: number,
  height: number,
): SkinTextureFace | null {
  const face = detection.faces?.[faceIndex];
  if (!finiteFace(face)) return null;
  const box = bounds(face);
  const region = box ? regionOf(box) : null;
  if (!box || !region || faceSkin.length !== width * height) return null;
  const mask = new Uint8Array(width * height * 4);
  const poreMask = new Uint8Array(width * height * 4);
  const boxWidth = box.maxX - box.minX;
  const boxHeight = box.maxY - box.minY;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4;
    const red = byte((faceSkin[y * width + x] ?? 0) * 255);
    mask[offset] = red;
    mask[offset + 3] = 255;
    poreMask[offset] = red === 0 ? 0 : byte(red * poreWeight(face, boxWidth, boxHeight, (x + 0.5) / width, (y + 0.5) / height));
    poreMask[offset + 3] = 255;
  }
  return { region, mask, poreMask };
}

/**
 * texture 얼굴 팩을 만든다. faceSkinPlanes는 S1이 얼굴 번호순으로 넣어 준
 * face-skin 평면(위 계약)이다. 얼굴이 없거나 평면이 비어 있으면 null을 돌려주고
 * 렌더는 texture 없이 진행된다(정본 run의 보호 가드와 같다).
 */
export function buildSkinTextureStagePack(
  detection: SkinTextureDetection | null,
  faceSkinPlanes: readonly FaceSkinPlane[],
  selected: number,
  scope: SkinTextureScope,
): SkinTexturePack | null {
  if (!detection || !detection.segmentation || !detection.faces || detection.faces.length === 0) return null;
  if (scope !== "face" && scope !== "all") return null;
  const grid = gridSize(detection.original.width, detection.original.height);
  if (!grid) return null;
  if (scope === "face" && (!Number.isInteger(selected) || selected < 0 || selected >= detection.faces.length)) return null;
  const built: SkinTextureFace[] = [];
  const last = scope === "all" ? detection.faces.length - 1 : selected;
  for (let faceIndex = scope === "all" ? 0 : selected; faceIndex <= last; faceIndex += 1) {
    const faceSkin = faceSkinPlanes[faceIndex] ?? null;
    if (!faceSkin) continue;
    const face = buildFace(detection, faceSkin, faceIndex, grid.width, grid.height);
    if (face) built.push(face);
  }
  if (built.length === 0) return null;
  return { width: grid.width, height: grid.height, extraMask: extraPlane(detection.segmentation, grid.width, grid.height), faces: built };
}

/**
 * 워프가 켜지면 얼굴 영역을 맵이 실제로 읽는 원본 좌표로 넓힌다. 정본
 * skinTextureWarp.ts의 skinTextureWarpedRegion과 같다. field는 워프 맵
 * (width·height·data, 칸마다 x·y)이다.
 */
export function skinTextureWarpedRegion(
  region: SurfaceRegion,
  field: { width: number; height: number; data: Float32Array } | null,
): SurfaceRegion {
  if (!field) return region;
  let left = 1, top = 1, right = 0, bottom = 0, count = 0;
  const sourceRight = region.left + region.width, sourceBottom = region.top + region.height;
  for (let y = 0; y < field.height; y++) for (let x = 0; x < field.width; x++) {
    const index = (y * field.width + x) * 2, u = field.data[index], v = field.data[index + 1];
    if (u < region.left || u > sourceRight || v < region.top || v > sourceBottom) continue;
    left = Math.min(left, (x - 0.5) / field.width);
    top = Math.min(top, (y - 0.5) / field.height);
    right = Math.max(right, (x + 1.5) / field.width);
    bottom = Math.max(bottom, (y + 1.5) / field.height);
    count++;
  }
  if (!count) return region;
  if (Math.abs(left - region.left) <= 2 / field.width && Math.abs(right - sourceRight) <= 2 / field.width
    && Math.abs(top - region.top) <= 2 / field.height && Math.abs(bottom - sourceBottom) <= 2 / field.height) return region;
  left = Math.max(0, left); top = Math.max(0, top);
  right = Math.min(1, right); bottom = Math.min(1, bottom);
  return { left, top, width: right - left, height: bottom - top };
}
