import type { Landmark } from "../detectTypes";
import { MEDIAPIPE_478, type FaceTopology } from "./topology";

/**
 * reference-style face contour on MediaPipe landmarks.
 * the reference keeps 56 contour points (native 109..164) and three outer bands pushed 0.1 / 0.22 / 0.35 away from an inner
 * anchor. Its native ordering is unknown here; this module builds our own 56 points by arc-length resampling of the
 * MediaPipe face oval between the temples, photo-left to photo-right through the chin. Everything is in pixels.
 */
export const CONTOUR_COUNT = 56;
export const BAND_SCALES = [0.1, 0.22, 0.35] as const;

/** MediaPipe face oval from the photo-left temple down through the chin to the photo-right temple. */
export const CONTOUR_PATH = MEDIAPIPE_478.contourPath;

/** Inner anchor: the nose tip. */
export const CONTOUR_ANCHOR = MEDIAPIPE_478.noseTip;

export interface Point { x: number; y: number }

export interface FaceContour {
  /** CONTOUR_COUNT points in pixels, photo-left temple to photo-right temple. */
  points: Point[];
  /** Unit normals pointing away from the anchor side of the contour. */
  normals: Point[];
  /** Unit tangents along the path direction. */
  tangents: Point[];
  anchor: Point;
  /** Face width in pixels (landmarks 234..454), the length unit of the templates. */
  faceWidth: number;
}

/** Resamples a polyline to `count` points evenly spaced by arc length, keeping both ends. */
export function resample(path: readonly Point[], count: number): Point[] {
  const lengths = [0];
  for (let i = 1; i < path.length; i += 1) lengths.push(lengths[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const total = lengths[lengths.length - 1];
  const out: Point[] = [];
  let segment = 1;
  for (let k = 0; k < count; k += 1) {
    const target = total * k / (count - 1);
    while (segment < path.length - 1 && lengths[segment] < target) segment += 1;
    const span = lengths[segment] - lengths[segment - 1] || 1;
    const t = Math.max(0, Math.min(1, (target - lengths[segment - 1]) / span));
    out.push({ x: path[segment - 1].x + (path[segment].x - path[segment - 1].x) * t, y: path[segment - 1].y + (path[segment].y - path[segment - 1].y) * t });
  }
  return out;
}

export function faceContour(landmarks: readonly Landmark[], width: number, height: number, topo: FaceTopology = MEDIAPIPE_478): FaceContour | null {
  if (landmarks.length < topo.minPoints) return null;
  const px = (index: number): Point => ({ x: landmarks[index].x * width, y: landmarks[index].y * height });
  const points = resample(topo.contourPath.map(px), CONTOUR_COUNT);
  const anchor = px(topo.noseTip);
  const left = px(topo.widthEnds[0]);
  const right = px(topo.widthEnds[1]);
  const faceWidth = Math.hypot(right.x - left.x, right.y - left.y);
  if (!(faceWidth > 8)) return null;
  const tangents = points.map((_, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  });
  const normals = tangents.map((t, i) => {
    const n = { x: t.y, y: -t.x };
    const away = (points[i].x - anchor.x) * n.x + (points[i].y - anchor.y) * n.y;
    return away < 0 ? { x: -n.x, y: -n.y } : n;
  });
  return { points, normals, tangents, anchor, faceWidth };
}

/** The three outer bands, each CONTOUR_COUNT points: contour pushed away from the anchor by BAND_SCALES. */
export function contourBands(contour: FaceContour): Point[][] {
  return BAND_SCALES.map((scale) => contour.points.map((p) => ({
    x: p.x + (p.x - contour.anchor.x) * scale,
    y: p.y + (p.y - contour.anchor.y) * scale,
  })));
}

/** Compact kernel of the contour rule: 1 at the point, 0 from `radius` on, smooth in between. */
export function contourKernel(distance: number, radius: number): number {
  const r = distance / radius;
  return r >= 1 ? 0 : (1 - r * r) ** 2;
}

/**
 * Per-point offsets of one key at one end of the slider: `normal` and `tangent` are in face widths and give the
 * backward displacement (output -> source) carried by each contour point; `radius` is the kernel radius in face widths.
 */
export interface ContourTemplate {
  radius: number;
  /** MediaPipe landmarks this end of the slider leaves in place; the rule pins them. */
  still: readonly number[];
  normal: readonly number[];
  tangent: readonly number[];
}

/**
 * Backward displacement in pixels at pixel (x, y): the sum of every contour point's offset, weighted by the kernel.
 * `amount(i)` scales point i (the slider fraction of the side the point belongs to).
 */
export function contourField(contour: FaceContour, template: ContourTemplate, amount: (index: number) => number, x: number, y: number): Point {
  const radius = template.radius * contour.faceWidth;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < contour.points.length; i += 1) {
    const p = contour.points[i];
    const w = contourKernel(Math.hypot(x - p.x, y - p.y), radius);
    if (w === 0) continue;
    const a = amount(i) * w * contour.faceWidth;
    if (a === 0) continue;
    const n = contour.normals[i];
    const t = contour.tangents[i];
    dx += a * (template.normal[i] * n.x + template.tangent[i] * t.x);
    dy += a * (template.normal[i] * n.y + template.tangent[i] * t.y);
  }
  return { x: dx, y: dy };
}

const YAW_DEADBAND = 0.08, YAW_LIMIT = 0.5, FAR_GAIN = 2;

/**
 * Head turn from the visible half widths either side of the nose bridge (168; the tip overstates the protrusion).
 * share is -1..1 scaled to +-YAW_LIMIT: positive when the photo-right side is the nearer one. Inside the deadband it is
 * exactly 0 and at() is 1, so frontal photos keep their bits. at(p) scales a per-side amount: it is 1 on the nearer side
 * and the midline, and falls to 1 - FAR_GAIN*|share| (0 once |e| >= 0.58) at the farther width end. The nearer silhouette is
 * the same side face as in a frontal photo, while the farther one is the face front, so only the far side is damped.
 * A near-profile can put the far width end past the bridge (half width <= 0); the ramp then runs over a finite span (a quarter of the near half width) so that end is still damped.
 * axis is the unit eye-line direction; foreshortening only shortens along it.
 */
export function yawScale(landmarks: readonly Landmark[], width: number, height: number, topo: FaceTopology = MEDIAPIPE_478): { share: number; axis: Point; at(p: Point): number } {
  const px = (index: number): Point => ({ x: landmarks[index].x * width, y: landmarks[index].y * height });
  const mid = (pair: readonly number[]) => { const a = px(pair[0]), b = px(pair[1]); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  const e0 = mid([topo.eyeOuter[0], topo.eyeInner[0]]), e1 = mid([topo.eyeOuter[1], topo.eyeInner[1]]);
  const length = Math.hypot(e1.x - e0.x, e1.y - e0.y) || 1;
  const a = { x: (e1.x - e0.x) / length, y: (e1.y - e0.y) / length };
  const o = px(topo.noseBridgeTop), l = px(topo.widthEnds[0]), r = px(topo.widthEnds[1]);
  const hR = -((l.x - o.x) * a.x + (l.y - o.y) * a.y), hL = (r.x - o.x) * a.x + (r.y - o.y) * a.y;
  const e = hR > 0 && hL > 0 ? (hL - hR) / (hL + hR) : Math.sign(hL - hR);
  const share = Math.sign(e) * Math.min(YAW_LIMIT, Math.max(0, Math.abs(e) - YAW_DEADBAND));
  // far side: share > 0 means the photo-right is nearer, so the far side lies toward negative t
  const far = share > 0 ? { dir: -1, half: hR, near: hL } : { dir: 1, half: hL, near: hR };
  // the ramp ends at the far width end; when that end sits at or past the bridge (half <= 0) it still gets a finite ramp
  const run = Math.max(far.half, 0.25 * far.near, 1e-6), start = far.half - run;
  return { share, axis: a, at: (p) => {
    if (share === 0) return 1;
    const d = far.dir * ((p.x - o.x) * a.x + (p.y - o.y) * a.y);
    return 1 - FAR_GAIN * Math.abs(share) * Math.max(0, Math.min(1, (d - start) / run));
  } };
}
