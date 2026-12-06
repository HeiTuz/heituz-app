import type { DetectionResult, Landmark } from "../detectTypes";
import { faceValue, type FaceAdjustment } from "../faceKeys";
import { createFaceCtx } from "./context";
import { MEDIAPIPE_478, topologyOf, type FaceTopology } from "./topology";
import { buildPersonWeights, sampleWeight, type WeightGrid } from "./weights";

type Point = { readonly x: number; readonly y: number };
type Keepout = { readonly x: number; readonly y: number; readonly radius: number };

/** Control points around the head, sampled evenly by angle; the detected oval has only 36 unevenly spaced ones. */
export const HEAD_CONTOUR_POINTS = 120;
const STRENGTH = 0.12;
const FEATURE_MARGIN = 0.06;
const CORE_SHARE = 0.3;
const MIN_MOVE_SHARE = 0.6;
const CORE_GAP = 1.6;
const OUTER_RATIO = 1.7;
const SMOOTH_PASSES = 3;
const KEEPOUT_FEATHER = 1.6;

export interface HeadContourMesh {
  /** Shared centre of the polar rings, in x scaled by the aspect ratio so angles are true on the photo. */
  readonly centre: Point;
  readonly aspect: number;
  /** Radius of the fixed features, of the detected contour, and of where the contour lands, per angle. */
  readonly core: Float64Array;
  readonly contour: Float64Array;
  readonly moved: Float64Array;
  readonly keepouts: readonly Keepout[];
}

function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: readonly Point[]) => {
    const chain: Point[] = [];
    for (const point of list) {
      while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) chain.pop();
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** Distance from the centre to the polygon along each sampled angle; the farthest crossing keeps a dented outline whole. */
function radii(polygon: readonly Point[], centre: Point): Float64Array {
  const out = new Float64Array(HEAD_CONTOUR_POINTS);
  for (let k = 0; k < HEAD_CONTOUR_POINTS; k += 1) {
    const angle = k / HEAD_CONTOUR_POINTS * Math.PI * 2, dx = Math.cos(angle), dy = Math.sin(angle);
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const ax = polygon[j].x - centre.x, ay = polygon[j].y - centre.y, ex = polygon[i].x - polygon[j].x, ey = polygon[i].y - polygon[j].y;
      const determinant = dx * ey - dy * ex;
      if (Math.abs(determinant) < 1e-12) continue;
      const along = (ax * ey - ay * ex) / determinant, edge = (ax * dy - ay * dx) / determinant;
      if (along > 0 && edge >= 0 && edge <= 1) out[k] = Math.max(out[k], along);
    }
  }
  return out;
}

function smoothRing(values: Float64Array): Float64Array {
  let current = values;
  for (let pass = 0; pass < SMOOTH_PASSES; pass += 1) {
    const next = new Float64Array(current.length);
    for (let k = 0; k < current.length; k += 1) {
      const at = (offset: number) => current[(k + offset + current.length) % current.length];
      next[k] = (at(-2) + at(-1) + at(0) + at(1) + at(2)) / 5;
    }
    current = next;
  }
  return current;
}

function ringAt(ring: Float64Array, angle: number): number {
  const position = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * ring.length;
  const k = Math.floor(position), t = position - k;
  return ring[k % ring.length] * (1 - t) + ring[(k + 1) % ring.length] * t;
}

/** Inner features stay put, the whole contour moves along its own normal direction, and an outer ring stays fixed. */
export function buildHeadContourMesh(points: readonly Landmark[], value: number, aspect: number, topo: FaceTopology = MEDIAPIPE_478, keepouts: readonly Keepout[] = []): HeadContourMesh | null {
  if (value === 0) return null;
  const pick = (indices: readonly number[]) => indices.flatMap((index) => points[index] ? [{ x: points[index].x * aspect, y: points[index].y }] : []);
  const features = pick([...topo.eyesAndBrows, ...topo.noseAndMouth]), oval = pick(topo.faceOval);
  if (features.length < 3 || oval.length !== topo.faceOval.length) return null;
  const centre = { x: features.reduce((sum, p) => sum + p.x, 0) / features.length, y: features.reduce((sum, p) => sum + p.y, 0) / features.length };
  const contour = smoothRing(radii(oval, centre));
  const hull = smoothRing(radii(convexHull(features), centre));
  const amount = Math.max(-1, Math.min(1, value / 100));
  // A turned face leaves little skin beside the near eye: the contour moves less there, but never drops out of the outline.
  const leastTravel = contour.reduce((sum, radius) => sum + radius, 0) / contour.length * STRENGTH * MIN_MOVE_SHARE;
  const travel = contour.map((radius, k) => Math.max(leastTravel, Math.min(radius * STRENGTH, (radius - hull[k]) / 2)));
  const core = hull.map((radius, k) => Math.min(radius + Math.min(radius * FEATURE_MARGIN, Math.max(0, contour[k] - radius) * CORE_SHARE), contour[k] - travel[k] * CORE_GAP));
  const moved = contour.map((radius, k) => radius + amount * travel[k]);
  return { centre, aspect, core, contour, moved, keepouts };
}

/** The contour's own control points at an angle index, for tests and overlays. */
export function headContourPoint(mesh: HeadContourMesh, k: number): Point {
  const angle = k / HEAD_CONTOUR_POINTS * Math.PI * 2;
  return { x: (mesh.centre.x + Math.cos(angle) * mesh.contour[k]) / mesh.aspect, y: mesh.centre.y + Math.sin(angle) * mesh.contour[k] };
}

function keepoutWeight(mesh: HeadContourMesh, x: number, y: number): number {
  let weight = 1;
  for (const keepout of mesh.keepouts) {
    const distance = Math.hypot((x - keepout.x) * mesh.aspect, y - keepout.y) / keepout.radius;
    const t = Math.max(0, Math.min(1, (distance - 1) / (KEEPOUT_FEATHER - 1)));
    weight *= t * t * (3 - 2 * t);
  }
  return weight;
}

/** Source position for an output point. Everything inside the feature ring and outside the fixed ring reads itself. */
export function headContourSource(mesh: HeadContourMesh, x: number, y: number): [number, number] {
  const dx = x * mesh.aspect - mesh.centre.x, dy = y - mesh.centre.y;
  const radius = Math.hypot(dx, dy);
  if (radius === 0) return [x, y];
  const angle = Math.atan2(dy, dx);
  const core = ringAt(mesh.core, angle), contour = ringAt(mesh.contour, angle), moved = ringAt(mesh.moved, angle), outer = contour * OUTER_RATIO;
  if (radius <= core || radius >= outer) return [x, y];
  const source = radius < moved ? core + (radius - core) * (contour - core) / (moved - core)
    : contour + (radius - moved) * (outer - contour) / (outer - moved);
  const gain = (source / radius - 1) * keepoutWeight(mesh, x, y);
  return [x + dx * gain / mesh.aspect, y + dy * gain];
}

function applyMesh(data: Float32Array, width: number, height: number, mesh: HeadContourMesh, person: WeightGrid | null): void {
  for (let i = 0; i < width * height; i += 1) {
    const x = data[i * 2], y = data[i * 2 + 1];
    const weight = person ? sampleWeight(person, x, y) : 1;
    if (weight === 0) continue;
    const [sx, sy] = headContourSource(mesh, x, y);
    data[i * 2] = Math.max(0, Math.min(1, x + (sx - x) * weight));
    data[i * 2 + 1] = Math.max(0, Math.min(1, y + (sy - y) * weight));
  }
}

/** Hands and other people stay out of the band, so a hand on the cheek or a neighbour never resizes with this head. */
function keepoutsFor(points: readonly Landmark[], detection: DetectionResult, selected: number, topo: FaceTopology): Keepout[] {
  const ctx = createFaceCtx(points, detection, topo);
  const hands = (ctx?.wrists ?? []).filter((wrist) => (wrist.visibility ?? 0) > 0.5).map((wrist) => ({ x: wrist.x, y: wrist.y, radius: 0.05 }));
  const others = (detection.faces ?? []).flatMap((face, index) => {
    if (index === selected) return [];
    const oval = topo.faceOval.flatMap((key) => face[key] ? [face[key]] : []);
    if (oval.length !== topo.faceOval.length) return [];
    const xs = oval.map((p) => p.x), ys = oval.map((p) => p.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
    return [{ x, y, radius: Math.max(Math.max(...ys) - Math.min(...ys), 0.05) * 0.75 }];
  });
  return [...hands, ...others];
}

export function headContourMeshFor(options: FaceAdjustment, detection: DetectionResult): HeadContourMesh | null {
  const points = detection.faces?.[options.selected];
  if (!points) return null;
  const topo = topologyOf(detection);
  return buildHeadContourMesh(points, faceValue(options, "headZoom"), detection.original.width / detection.original.height, topo, keepoutsFor(points, detection, options.selected, topo));
}

/** Mutates a normalized backward map, including maps already warped by the other face and body controls. */
export function applyHeadContourWarp(data: Float32Array, width: number, height: number, options: FaceAdjustment, detection: DetectionResult): void {
  const mesh = headContourMeshFor(options, detection);
  if (!mesh) return;
  const outer = Math.max(...mesh.contour) * OUTER_RATIO;
  const box = [(mesh.centre.x - outer) / mesh.aspect, (mesh.centre.x + outer) / mesh.aspect, mesh.centre.y - outer, mesh.centre.y + outer];
  applyMesh(data, width, height, mesh, detection.segmentation ? buildPersonWeights(detection.segmentation, box) : null);
}
