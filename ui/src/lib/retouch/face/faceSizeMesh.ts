import type { DetectionResult, Landmark } from "../detectTypes";
import { faceValue, type FaceAdjustment } from "../faceKeys";
import { MEDIAPIPE_478, topologyOf, type FaceTopology } from "./topology";
import { buildPersonWeights, FACE_SIZE_FEATHER, sampleWeight, type WeightGrid } from "./weights";
import { relaxFolds } from "./foldGuard";

type Point = { readonly x: number; readonly y: number };
type Triangle = readonly [Point, Point, Point];
type Box = { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number };

export interface FaceSizeTriangle {
  readonly dst: Triangle;
  readonly src: Triangle;
  readonly area: number;
  readonly box: Box;
}
export interface FaceSizeMesh {
  readonly anchor: Point;
  readonly scale: number;
  readonly triangles: readonly FaceSizeTriangle[];
  readonly box: Box;
  readonly bins: readonly (readonly FaceSizeTriangle[])[];
  readonly protectedFaces: readonly Box[];
}

const BIN_COUNT = 16;
/** The scaled core reaches past the detected oval, so hairline, ears and jaw edge shrink with the face. */
export const FACE_SIZE_CORE_RATIO = 1.3;
export const FACE_SIZE_OUTER_RATIO = 2;

/** Candidate landmark correspondence: 10 and 151 are both on the upper forehead. */
export function faceSizeAnchor(points: readonly Landmark[], topo: FaceTopology = MEDIAPIPE_478): Point | null {
  const a = points[topo.foreheadTop], b = points[topo.foreheadMid];
  return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
}

/** REA HeadNarrow degree remap; the MediaPipe anchor correspondence remains provisional. */
export function faceSizeScale(value: number, anchorY: number): number {
  return 1 + Math.max(-100, Math.min(100, value)) * 0.001 * Math.max(0, Math.min(1, 0.8 + 0.5 * anchorY));
}

function bounds(points: readonly Point[]): Box {
  return { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
    top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) };
}
function area([a, b, c]: Triangle): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function bin(value: number, start: number, end: number): number {
  return Math.max(0, Math.min(BIN_COUNT - 1, Math.floor((value - start) / (end - start) * BIN_COUNT)));
}
function indexTriangles(triangles: readonly FaceSizeTriangle[], box: Box): FaceSizeTriangle[][] {
  const bins: FaceSizeTriangle[][] = Array.from({ length: BIN_COUNT * BIN_COUNT }, () => []);
  for (const triangle of triangles) {
    const loX = bin(triangle.box.left, box.left, box.right), hiX = bin(triangle.box.right, box.left, box.right);
    const loY = bin(triangle.box.top, box.top, box.bottom), hiY = bin(triangle.box.bottom, box.top, box.bottom);
    for (let y = loY; y <= hiY; y++) for (let x = loX; x <= hiX; x++) bins[y * BIN_COUNT + x].push(triangle);
  }
  return bins;
}

/**
 * Independent mesh used by version 2 of Face Size.
 * A core ring outside the detected oval moves affinely; an expanded outer ring stays fixed.
 * Outer expansion is an independent approximation, not the reference's contour table.
 */
export function buildFaceSizeMesh(points: readonly Landmark[], value: number, version: 2 | 3 = 2, topo: FaceTopology = MEDIAPIPE_478): FaceSizeMesh | null {
  const anchor = version === 3 ? points[topo.faceSizeAnchorAlt] : faceSizeAnchor(points, topo);
  if (!anchor || value === 0) return null;
  const ring: Point[] = [];
  for (const index of topo.faceOval) {
    const point = points[index];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    ring.push({ x: point.x, y: point.y });
  }
  const scale = faceSizeScale(value, anchor.y);
  const box = bounds(ring);
  const centre = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  const grow = (point: Point, origin: Point, factor: number): Point =>
    ({ x: origin.x + (point.x - origin.x) * factor, y: origin.y + (point.y - origin.y) * factor });
  const core = ring.map(point => grow(point, centre, FACE_SIZE_CORE_RATIO));
  const moved = core.map(point => grow(point, anchor, scale));
  const outer = ring.map(point => grow(point, centre, FACE_SIZE_OUTER_RATIO));
  const movedCentre = grow(centre, anchor, scale);
  const triangles: FaceSizeTriangle[] = [];
  const add = (dst: Triangle, src: Triangle) => {
    const determinant = area(dst);
    if (Math.abs(determinant) > 1e-12 && determinant * area(src) > 0)
      triangles.push({ dst, src, area: determinant, box: bounds(dst) });
  };
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    add([movedCentre, moved[i], moved[j]], [centre, core[i], core[j]]);
    add([moved[i], outer[i], outer[j]], [core[i], outer[i], outer[j]]);
    add([moved[i], outer[j], moved[j]], [core[i], outer[j], core[j]]);
  }
  if (triangles.length !== ring.length * 3) return null;
  const meshBox = bounds(outer);
  return { anchor, scale, triangles, box: meshBox, bins: indexTriangles(triangles, meshBox), protectedFaces: [] };
}

function smooth(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}
function protection(mesh: FaceSizeMesh, x: number, y: number): number {
  let weight = smooth(Math.min(x, y, 1 - x, 1 - y) / 0.08);
  for (const box of mesh.protectedFaces) {
    const dx = Math.max(box.left - x, 0, x - box.right);
    const dy = Math.max(box.top - y, 0, y - box.bottom);
    const feather = Math.max(box.right - box.left, box.bottom - box.top) * 0.3;
    weight *= smooth(Math.hypot(dx, dy) / Math.max(1e-6, feather));
  }
  return weight;
}

/** Source position for an output point, using only triangles in its spatial bin. */
export function faceSizeMeshSource(mesh: FaceSizeMesh, x: number, y: number): [number, number] {
  const { box } = mesh;
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return [x, y];
  const weight = protection(mesh, x, y);
  if (weight === 0) return [x, y];
  const candidates = mesh.bins[bin(y, box.top, box.bottom) * BIN_COUNT + bin(x, box.left, box.right)];
  for (const triangle of candidates) {
    const [a, b, c] = triangle.dst;
    const w0 = ((b.x - x) * (c.y - y) - (b.y - y) * (c.x - x)) / triangle.area;
    const w1 = ((c.x - x) * (a.y - y) - (c.y - y) * (a.x - x)) / triangle.area;
    const w2 = 1 - w0 - w1;
    if (Math.min(w0, w1, w2) < -1e-9) continue;
    const [sa, sb, sc] = triangle.src;
    const sx = w0 * sa.x + w1 * sb.x + w2 * sc.x;
    const sy = w0 * sa.y + w1 * sb.y + w2 * sc.y;
    return [x + (sx - x) * weight, y + (sy - y) * weight];
  }
  return [x, y];
}

/** Mutates an existing normalized backward map, including maps already warped by body controls. */
export function applyFaceSizeMesh(data: Float32Array, width: number, height: number, mesh: FaceSizeMesh | null, person?: WeightGrid): void {
  if (!mesh) return;
  for (let i = 0; i < width * height; i++) {
    const offset = i * 2;
    const x = data[offset], y = data[offset + 1];
    const weight = person ? sampleWeight(person, x, y) : 1;
    if (weight === 0) continue;
    const [sx, sy] = faceSizeMeshSource(mesh, x, y);
    data[offset] = Math.max(0, Math.min(1, x + (sx - x) * weight));
    data[offset + 1] = Math.max(0, Math.min(1, y + (sy - y) * weight));
  }
}

export function faceSizeMeshForFace(faces: readonly (readonly Landmark[])[] | null, value: number, selected: number, version: 2 | 3 = 2, topo: FaceTopology = MEDIAPIPE_478): FaceSizeMesh | null {
  const points = faces?.[selected];
  if (!points) return null;
  const mesh = buildFaceSizeMesh(points, value, version, topo);
  if (!mesh || !faces) return null;
  const protectedFaces = faces.flatMap((other, index) => {
    if (index === selected) return [];
    const oval = topo.faceOval.flatMap(key => other[key] ? [other[key]] : []);
    return oval.length === topo.faceOval.length ? [bounds(oval)] : [];
  });
  return { ...mesh, protectedFaces };
}

export function applyFaceSizeWarp(data: Float32Array, width: number, height: number, options: FaceAdjustment, detection: DetectionResult | null): void {
  if (!detection) return;
  const mesh = faceSizeMeshForFace(detection.faces, faceValue(options, "faceSize"), options.selected, options.faceSizeVersion === 3 ? 3 : 2, topologyOf(detection));
  if (!mesh) return;
  const { left, right, top, bottom } = mesh.box;
  const person = detection.segmentation ? buildPersonWeights(detection.segmentation, [left, right, top, bottom], FACE_SIZE_FEATHER) : undefined;
  const before = data.slice();
  applyFaceSizeMesh(data, width, height, mesh, person);
  relaxFolds(data, before, width, height);
}
