import type { DetectionResult } from "../detectTypes";
import { faceValue, RIGID_FEATURE_KEYS, type FaceAdjustment, type FaceKey } from "../faceKeys";
import { CONTOUR_COUNT, contourKernel, faceContour, yawScale, type ContourTemplate } from "./referenceContour";
import { REFERENCE_CONTOUR_TEMPLATES } from "./referenceContourTemplates";
import { MEDIAPIPE_478, type FaceTopology } from "./topology";
import { sampleWeight, type WeightGrid } from "./weights";

/**
 * Keys drawn by the contour rule instead of their handle builders when a recipe opts in with `contourVersion` (1 or
 * later; a template's `since` raises it for that key).
 */
export const REFERENCE_CONTOUR_KEYS = Object.keys(REFERENCE_CONTOUR_TEMPLATES) as FaceKey[];

function drawn(face: FaceAdjustment, key: FaceKey) {
  if (face.rigidFeatureVersion === 1 && RIGID_FEATURE_KEYS.includes(key)) return undefined;
  const template = REFERENCE_CONTOUR_TEMPLATES[key];
  return template && (face.contourVersion ?? 0) >= (template.since ?? 1) ? template : undefined;
}

/** True when the rule draws this key at this ImgGen2 slider value (-1..1); a key with one fitted end keeps its handle at the other. */
export function usesContourRule(face: FaceAdjustment, key: FaceKey, value: number): boolean {
  const template = drawn(face, key);
  if (!template) return false;
  return !!(template.sign * value > 0 ? template.plus : template.minus);
}

/**
 * Landmarks the reference exports keep still (measured 2026-10-22): the eyes and brows stay
 * under 0.1 px for every contour key, while the nose and mouth stay only for the pure contour keys; the lower-face,
 * philtrum, jawline-length, mid-face and head keys carry them along by 3..11 px.
 */
// faceLift's plus end carries them too: guarded, the chin-down field folds at the lips (J floor 0.40, juri +100 2.3% instead of 3.7% fw).
const MOVES_NOSE_AND_MOUTH = new Set<FaceKey>(["lowerSection", "philtrum", "jawlineLength", "middleSection", "headZoom"]);
/** Protection reaches zero within 0.035 face widths of a protected landmark and lets go by 0.09. */
const PROTECT = [0.035, 0.09] as const;
/**
 * contourVersion 4 tightens the temple eye/brow halo. the reference's temple field keeps the eye and brow points (probe under
 * 0.1 px) yet still moves the cells around them by 1..2.4 px at 20..40 px away (measured 2026-10-23, dense flow), while
 * the shared [0.035, 0.09] halo zeroes a 14..37 px band and starved the key (render cos 0.77/0.79, ratio 0.70/0.55;
 * without the guard cos 0.89/0.83, ratio 0.89/0.81, but the eye points then move ~8 px). v4 keeps the broad ramp end
 * (0.08 fw) and only shrinks the solid zero core to 0.02 fw, which still covers every map cell within one cell diagonal
 * (~7 px) of an eye or brow landmark, so the points themselves stay still and the ramp stays fold-free.
 */
const TEMPLE_PROTECT = [0.02, 0.08] as const;
/** Still contour landmarks of a key are pinned tighter: zero within 0.008 face widths, free from 0.03. */
const PIN = [0.008, 0.03] as const;
/** The summed field is scaled down until the warp keeps this much local area everywhere. */
const MIN_JACOBIAN = 0.4;
/**
 * Provisional response fitted to one subject's build-732 midpoints and build-718 endpoints; not the reference formula.
 * Version 3 preserves older recipes and the endpoints.
 */
const CONTOUR_RESPONSE: Partial<Record<FaceKey, number>> = { jaw: 1.74, faceWidth: 1.83 };

/** Slimming end (reference minus): linear and raised to the reference strength; dense flow 2026-11-19 puts the field at
 * 0.65-0.79x (faceWidth), 0.76x (jaw), 0.54x (jawlineLength) with cosine 0.85-0.96, so only the strength was short. Capped so all three at -100/+100/-100
 * together keep the cheek edge at J >= 0.4 (1.35/1.3/1.4 gave 0.26). temple's minus end joined in round 3 (x1.38).
 * Harness, juri, before -> after (MIN_JACOBIAN 0.25 -> 0.4, these gains, averaged faceWidth/jaw minus ends):
 * faceWidth -100 ratio/cos 0.48/0.68 -> 0.83/0.95; jawlineLength -100 0.45/0.81 -> 0.72/0.85; temple -100 0.58/0.57 -> 0.85/0.90;
 * min J: temple +100 0.253 -> 0.400, chinLength +100 0.250 -> 0.400, three keys -100 0.476 -> 0.400. */
const SLIM_GAIN: Partial<Record<FaceKey, number>> = { faceWidth: 1.75, jaw: 1.15, jawlineLength: 1.25, temple: 1.38 };

/**
 * Slimming-end chin lift (face widths of backward displacement along the face vertical, perpendicular to the eye line),
 * ramped in over the lowest quarter of the path (chinRamp). The reference head -100 leaves the chin almost still (fitted chin
 * knot -0.0013 fw against 0.0087 fw at the jaw angle), so faceLift - pulled the jaw into a V under a fixed chin (juri chin
 * 2.0 px, jaw angle 15.4 px). The lift has no eye-line part, so the head-turn foreshortening leaves it whole and it does not
 * push the chin sideways. Harness, -100 chin / jaw angle: juri 0.13 -> 0.75, aiba 0.39 -> 0.81, hana 0.61 -> 0.88, full
 * 0.14 -> 0.75.
 */
const CHIN_LIFT: Partial<Record<FaceKey, number>> = { faceLift: 0.00575 };
/** 0 at u <= 0.75, 1 at the chin (u = 1), linear between; u is 0 at the path ends and 1 at the chin. */
/** Same as the 5-knot head profile chin knot hat (u 0.75 to 1). */
const chinRamp = (index: number) => Math.max(0, 4 * Math.min(index, CONTOUR_COUNT - 1 - index) / ((CONTOUR_COUNT - 1) / 2) - 3);

/**
 * The fitted minus-end offsets flip sign between neighbouring points (fit conditioning), which steepens the field at the
 * path ends and under the cheek. The slimming ends of these keys read the 1-2-3-2-1 neighbour mean instead; the other
 * keys keep the raw offsets because their alternation is the measured motion (temple -100 cos 0.57 -> 0.32 smoothed).
 * The temple plus end reads the mean too (round 4 harness: juri temple +100 IoU 0.304 -> 0.375; min J on aiba/hana/full
 * 0.40 -> 0.76/0.58/0.46). The temple minus end keeps the raw offsets: averaging it would change the round 3 -100 result.
 */
const AVERAGED_SLIM: ReadonlySet<FaceKey> = new Set<FaceKey>(["faceWidth", "jaw"]);
const AVERAGED_PLUS: ReadonlySet<FaceKey> = new Set<FaceKey>(["temple"]);
const NEIGHBOURS = [1, 2, 3, 2, 1] as const;
/** Path ends renormalize over the neighbours that exist. */
function averaged(values: readonly number[], index: number): number {
  let sum = 0, weight = 0;
  NEIGHBOURS.forEach((w, k) => {
    const j = index + k - 2;
    if (j < 0 || j >= values.length) return;
    sum += w * values[j];
    weight += w;
  });
  return sum / weight;
}

function response(face: FaceAdjustment, key: FaceKey, referenceValue: number): number {
  const magnitude = Math.abs(referenceValue), slim = referenceValue < 0 ? SLIM_GAIN[key] : undefined;
  if (slim) return slim * magnitude;
  const gamma = (face.contourVersion ?? 0) >= 3 ? CONTOUR_RESPONSE[key] : undefined;
  return gamma ? magnitude ** gamma : magnitude;
}

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Points 0..27 run down the photo-left side, which is the person's right. */
const personSide = (index: number): "left" | "right" => (index < CONTOUR_COUNT / 2 ? "right" : "left");

/**
 * Adds the contour rule of every opted-in key to a backward map (normalized x, y per cell), evaluated at each cell's
 * current source position like the handle warp. Each contour point takes the slider value of its side of the face.
 */
export function applyContourRule(data: Float32Array, width: number, height: number, face: FaceAdjustment, detection: DetectionResult, topo: FaceTopology = MEDIAPIPE_478, person?: WeightGrid): void {
  if (!face.contourVersion) return;
  const points = detection.faces?.[face.selected];
  if (!points) return;
  const W = detection.original.width;
  const H = detection.original.height;
  const contour = faceContour(points, W, H, topo);
  if (!contour) return;
  const yaw = yawScale(points, W, H, topo);
  const version = face.contourVersion ?? 0;
  // One group per key end in use: its contour points (offset in pixels, backward), its still landmarks, and whether it
  // may move the nose and mouth.
  type Active = { x: number; y: number; ox: number; oy: number; radius: number };
  const groups: { points: Active[]; still: { x: number; y: number }[]; free: boolean; eyes?: readonly [number, number] }[] = [];
  const pixel = (index: number) => ({ x: points[index].x * W, y: points[index].y * H });
  for (const key of REFERENCE_CONTOUR_KEYS) {
    const template = drawn(face, key);
    if (!template) continue;
    const byEnd = new Map<ContourTemplate, Active[]>();
    for (let i = 0; i < CONTOUR_COUNT; i += 1) {
      const referenceValue = template.sign * faceValue(face, key, personSide(i)) / 100;
      if (referenceValue === 0) continue;
      const end = referenceValue > 0 ? template.plus : template.minus;
      if (!end) continue;
      const amount = response(face, key, referenceValue) * contour.faceWidth;
      const n = contour.normals[i];
      const t = contour.tangents[i];
      const even = referenceValue < 0 ? AVERAGED_SLIM.has(key) : AVERAGED_PLUS.has(key);
      const along = even ? averaged(end.normal, i) : end.normal[i], across = even ? averaged(end.tangent, i) : end.tangent[i];
      let vx = amount * (along * n.x + across * t.x);
      let vy = amount * (along * n.y + across * t.y);
      const lift = referenceValue < 0 ? CHIN_LIFT[key] : undefined;
      if (lift) {
        const rise = amount * lift * chinRamp(i);
        vx -= rise * yaw.axis.y;
        vy += rise * yaw.axis.x;
      }
      // Head turn foreshortens along the eye line only; the vertical part (chin length, V shape) stays as drawn.
      const extra = (yaw.at(contour.points[i]) - 1) * (vx * yaw.axis.x + vy * yaw.axis.y);
      const ox = vx + extra * yaw.axis.x;
      const oy = vy + extra * yaw.axis.y;
      if (ox === 0 && oy === 0) continue;
      const list = byEnd.get(end) ?? [];
      list.push({ x: contour.points[i].x, y: contour.points[i].y, ox, oy, radius: end.radius * contour.faceWidth });
      byEnd.set(end, list);
    }
    const tightEyes = key === "temple" && version >= 4;
    for (const [end, list] of byEnd) {
      const group = { points: list, still: end.still.map(pixel), free: MOVES_NOSE_AND_MOUTH.has(key) || (key === "faceLift" && end === template.plus) };
      groups.push(tightEyes ? { ...group, eyes: TEMPLE_PROTECT } : group);
    }
  }
  const all = groups.flatMap((group) => group.points);
  if (!all.length) return;
  const reach = Math.max(...all.map((p) => p.radius));
  const left = Math.min(...all.map((p) => p.x)) - reach;
  const right = Math.max(...all.map((p) => p.x)) + reach;
  const top = Math.min(...all.map((p) => p.y)) - reach;
  const bottom = Math.max(...all.map((p) => p.y)) + reach;
  const eyes = topo.eyesAndBrows.map(pixel);
  const noseMouth = topo.noseAndMouth.map(pixel);
  const guard = (list: { x: number; y: number }[], x: number, y: number, edges: readonly [number, number]) => {
    let nearest = Infinity;
    for (const p of list) nearest = Math.min(nearest, Math.hypot(x - p.x, y - p.y));
    return smooth(edges[0] * contour.faceWidth, edges[1] * contour.faceWidth, nearest);
  };
  const delta = new Float32Array(width * height * 2);
  for (let i = 0; i < width * height; i += 1) {
    const x = data[i * 2] * W;
    const y = data[i * 2 + 1] * H;
    if (x < left || x > right || y < top || y > bottom) continue;
    let fx = 0;
    let fy = 0;
    let gx = 0;
    let gy = 0;
    let nfx = 0;
    let nfy = 0;
    let ngx = 0;
    let ngy = 0;
    for (const group of groups) {
      let sx = 0;
      let sy = 0;
      for (const p of group.points) {
        const w = contourKernel(Math.hypot(x - p.x, y - p.y), p.radius);
        if (w === 0) continue;
        sx += w * p.ox;
        sy += w * p.oy;
      }
      if (sx === 0 && sy === 0) continue;
      const pin = group.still.length ? guard(group.still, x, y, PIN) : 1;
      if (group.eyes) { if (group.free) { ngx += pin * sx; ngy += pin * sy; } else { nfx += pin * sx; nfy += pin * sy; } }
      else if (group.free) { gx += pin * sx; gy += pin * sy; } else { fx += pin * sx; fy += pin * sy; }
    }
    if (fx === 0 && fy === 0 && gx === 0 && gy === 0 && nfx === 0 && nfy === 0 && ngx === 0 && ngy === 0) continue;
    if (nfx === 0 && nfy === 0 && ngx === 0 && ngy === 0) {
      // contourVersion 1..3 keep this exact arithmetic so saved recipes render the same pixels.
      const eyeGuard = guard(eyes, x, y, PROTECT);
      const mouthGuard = fx === 0 && fy === 0 ? 1 : guard(noseMouth, x, y, PROTECT);
      delta[i * 2] = eyeGuard * (fx * mouthGuard + gx);
      delta[i * 2 + 1] = eyeGuard * (fy * mouthGuard + gy);
    } else {
      const eyeGuard = guard(eyes, x, y, PROTECT);
      const eyeGuardTight = guard(eyes, x, y, TEMPLE_PROTECT);
      const mouthGuard = fx === 0 && fy === 0 ? 1 : guard(noseMouth, x, y, PROTECT);
      const mouthGuardTight = nfx === 0 && nfy === 0 ? 1 : guard(noseMouth, x, y, PROTECT);
      delta[i * 2] = eyeGuard * (fx * mouthGuard + gx) + eyeGuardTight * (nfx * mouthGuardTight + ngx);
      delta[i * 2 + 1] = eyeGuard * (fy * mouthGuard + gy) + eyeGuardTight * (nfy * mouthGuardTight + ngy);
    }
  }
  if (person) for (let i = 0; i < width * height; i += 1) {
    if (delta[i * 2] === 0 && delta[i * 2 + 1] === 0) continue;
    const weight = sampleWeight(person, data[i * 2], data[i * 2 + 1]);
    delta[i * 2] *= weight;
    delta[i * 2 + 1] *= weight;
  }
  const scale = foldFreeScale(delta, width, height, W / width, H / height, MIN_JACOBIAN);
  for (let i = 0; i < width * height; i += 1) {
    const dx = delta[i * 2] * scale;
    const dy = delta[i * 2 + 1] * scale;
    if (dx === 0 && dy === 0) continue;
    data[i * 2] = Math.max(0, Math.min(1, data[i * 2] + dx / W));
    data[i * 2 + 1] = Math.max(0, Math.min(1, data[i * 2 + 1] + dy / H));
  }
}

/** Smallest Jacobian determinant of identity + s * delta over the grid (cell sizes in pixels). */
function minJacobian(delta: Float32Array, width: number, height: number, cellX: number, cellY: number, s: number): number {
  let lowest = Infinity;
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const i = (y * width + x) * 2;
      const r = i + 2;
      const d = i + width * 2;
      const a = 1 + s * (delta[r] - delta[i]) / cellX;
      const b = s * (delta[d] - delta[i]) / cellY;
      const c = s * (delta[r + 1] - delta[i + 1]) / cellX;
      const e = 1 + s * (delta[d + 1] - delta[i + 1]) / cellY;
      lowest = Math.min(lowest, a * e - b * c);
    }
  }
  return lowest;
}

/** 1 when the summed field keeps `floor`; otherwise the largest scale (bisection) that does. */
function foldFreeScale(delta: Float32Array, width: number, height: number, cellX: number, cellY: number, floor: number): number {
  if (minJacobian(delta, width, height, cellX, cellY, 1) >= floor) return 1;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) / 2;
    if (minJacobian(delta, width, height, cellX, cellY, mid) >= floor) low = mid; else high = mid;
  }
  return low;
}
