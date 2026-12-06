import {
  SEGMENT_CLASSES, type DetectionResult, type Landmark, type SegmentationMasks,
} from "./detectTypes";
import { buildSkinMasks } from "./skinMask";
import type { SkinScope } from "./skinRecipe";
import type { SurfaceRegion } from "./skinSurfaceRegion";
import { topologyForPoints, type FaceTopology } from "./face/topology";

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

const MAX_EDGE = 512;
const BOX_PAD = 0.06;
const FACE_SKIN = 3;
const poreLobes = (t: FaceTopology) => [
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

function finiteFace(face: readonly Landmark[] | undefined): face is readonly Landmark[] {
  return !!face && face.length === topologyForPoints(face).pointCount
    && face.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function bounds(face: readonly Landmark[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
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

function usableSegmentation(mask: SegmentationMasks): boolean {
  const plane = mask.classes[FACE_SKIN];
  return SEGMENT_CLASSES[FACE_SKIN] === "faceSkin" && Number.isInteger(mask.width) && Number.isInteger(mask.height)
    && mask.width > 0 && mask.height > 0 && !!plane && plane.length === mask.width * mask.height;
}

function sampleFaceSkin(mask: SegmentationMasks, u: number, v: number): number {
  const plane = mask.classes[FACE_SKIN];
  if (!plane || mask.width < 1 || mask.height < 1) return 0;
  const px = Math.max(0, Math.min(mask.width - 1, u * mask.width - 0.5));
  const py = Math.max(0, Math.min(mask.height - 1, v * mask.height - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(mask.width - 1, x0 + 1);
  const y1 = Math.min(mask.height - 1, y0 + 1);
  const tx = px - x0;
  const ty = py - y0;
  const read = (x: number, y: number): number => {
    const value = plane[y * mask.width + x] ?? 0;
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  };
  const top = read(x0, y0) * (1 - tx) + read(x1, y0) * tx;
  const bottom = read(x0, y1) * (1 - tx) + read(x1, y1) * tx;
  return top * (1 - ty) + bottom * ty;
}

function extraPlane(mask: SegmentationMasks, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4;
    out[offset] = byte(sampleFaceSkin(mask, (x + 0.5) / width, (y + 0.5) / height) * 255);
    out[offset + 3] = 255;
  }
  return out;
}

function poreWeight(face: readonly Landmark[], boxWidth: number, boxHeight: number, u: number, v: number): number {
  let best = 0;
  for (const [first, second, radiusX, radiusY] of poreLobes(topologyForPoints(face))) {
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

function buildFace(detection: DetectionResult, faceIndex: number, width: number, height: number): SkinTextureFace | null {
  const face = detection.faces?.[faceIndex];
  if (!finiteFace(face)) return null;
  const box = bounds(face);
  const region = box ? regionOf(box) : null;
  if (!box || !region) return null;
  const skin = buildSkinMasks(detection, faceIndex, "face", width, height, { neck: false, outline: "legacy" }).skin.data;
  const mask = new Uint8Array(width * height * 4);
  const poreMask = new Uint8Array(width * height * 4);
  const boxWidth = box.maxX - box.minX;
  const boxHeight = box.maxY - box.minY;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4;
    const red = byte((skin[y * width + x] ?? 0) * 255);
    mask[offset] = red;
    mask[offset + 3] = 255;
    poreMask[offset] = red === 0 ? 0 : byte(red * poreWeight(face, boxWidth, boxHeight, (x + 0.5) / width, (y + 0.5) / height));
    poreMask[offset + 3] = 255;
  }
  return { region, mask, poreMask };
}

export function buildSkinTexturePack(detection: DetectionResult | null, selected: number, scope: SkinScope): SkinTexturePack | null {
  const segmentation = detection?.segmentation;
  const faces = detection?.faces;
  if (!detection || !segmentation || !usableSegmentation(segmentation) || !faces || faces.length === 0) return null;
  if (scope !== "face" && scope !== "all") return null;
  const grid = gridSize(detection.original.width, detection.original.height);
  if (!grid) return null;
  if (scope === "face" && (!Number.isInteger(selected) || selected < 0 || selected >= faces.length)) return null;
  const built: SkinTextureFace[] = [];
  const last = scope === "all" ? faces.length - 1 : selected;
  for (let faceIndex = scope === "all" ? 0 : selected; faceIndex <= last; faceIndex += 1) {
    const face = buildFace(detection, faceIndex, grid.width, grid.height);
    if (face) built.push(face);
  }
  if (built.length === 0) return null;
  return { width: grid.width, height: grid.height, extraMask: extraPlane(segmentation, grid.width, grid.height), faces: built };
}
