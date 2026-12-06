import type { DetectionResult, Landmark, SegmentationMasks } from "./detectTypes";
import { mediapipeBodyJoints, type BodyJointMap, type BodyPoint } from "./bodyJoints";
import { SEGMENT_CLASSES } from "./detectTypes";
import type { BodyAdjustment } from "./bodyWarp";

/** Stored slider fraction, -1..1. The geometric scale at either end is BODY_WIDTH_CAP. */
export const BODY_WIDTH_CAP = 0.15;
export const BODY_WIDTH_KEYS = ["bodyWidth", "waistLeft", "waistRight", "thigh", "shank"] as const;
export type BodyWidthKey = (typeof BODY_WIDTH_KEYS)[number];

const VISIBILITY_MIN = 0.6;
const EYE_L = 33;
const EYE_R = 263;

export function bodyWidthActive(body: BodyAdjustment): boolean {
  return BODY_WIDTH_KEYS.some((key) => body[key] !== 0)
    || (body.waistContourLeft ?? 0) !== 0 || (body.waistContourRight ?? 0) !== 0;
}

function clamp01(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

function seen(point: BodyPoint | undefined): point is BodyPoint {
  return !!point && (point.visibility ?? 1) >= VISIBILITY_MIN;
}

function span(a: BodyPoint, b: BodyPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Zero inside 0.36 of the face span, feathered out to 0.55 so the neck can still narrow. */
export function headCircle(face: readonly Landmark[] | null | undefined): { x: number; y: number; solid: number; outer: number } | null {
  if (!face || face.length < EYE_R + 1) return null;
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (let i = 0; i < face.length; i += 4) {
    const point = face[i];
    if (!point) continue;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const box = Math.max(maxX - minX, maxY - minY);
  const eyes = face[EYE_L] && face[EYE_R] ? span(face[EYE_L], face[EYE_R]) : 0;
  const size = Math.max(box, eyes * 2.5);
  if (size < 0.02) return null;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, solid: size * 0.36, outer: size * 0.55 };
}

/**
 * The head of the person the pose describes. The body warp follows poses[0], so with several faces the head to spare is the one
 * the pose nose sits in, not whichever face the detector listed first. One face is taken as is; with several and no seen nose
 * there is nothing to match on, so no head is spared rather than a stranger's.
 */
export function poseHead(faces: readonly (readonly Landmark[])[] | null | undefined, nose: BodyPoint | undefined): ReturnType<typeof headCircle> {
  const heads = (faces ?? []).map(headCircle).filter((head) => head !== null);
  if (heads.length <= 1) return heads[0] ?? null;
  if (!seen(nose)) return null;
  let best: ReturnType<typeof headCircle> = null;
  let bestDistance = Infinity;
  for (const head of heads) {
    const distance = Math.hypot(nose.x - head.x, nose.y - head.y);
    if (distance <= head.outer && distance < bestDistance) [best, bestDistance] = [head, distance];
  }
  return best;
}

function personAt(mask: SegmentationMasks | null | undefined, x: number, y: number): number {
  if (!mask || mask.classes.length !== SEGMENT_CLASSES.length) return 0;
  const px = Math.max(0, Math.min(mask.width - 1, Math.floor(x * mask.width)));
  const py = Math.max(0, Math.min(mask.height - 1, Math.floor(y * mask.height)));
  const background = mask.classes[0][py * mask.width + px] ?? 1;
  return Math.max(0, Math.min(1, 1 - background));
}

interface Limb {
  y0: number;
  y1: number;
  cx: number;
  halfW: number;
  side: -1 | 0 | 1;
  amount: number;
}

function limb(y0: number, y1: number, cx: number, halfW: number, side: -1 | 0 | 1, amount: number): Limb | null {
  if (!(halfW > 0.01) || Math.abs(y1 - y0) < 0.02 || amount === 0) return null;
  return { y0: Math.min(y0, y1), y1: Math.max(y0, y1), cx, halfW, side, amount };
}

function limbs<T extends BodyPoint>(pose: BodyJointMap<T>, body: BodyAdjustment): Limb[] {
  const shoulderL = pose("leftShoulder");
  const shoulderR = pose("rightShoulder");
  const hipL = pose("leftHip");
  const hipR = pose("rightHip");
  if (!seen(shoulderL) || !seen(shoulderR) || !seen(hipL) || !seen(hipR)) return [];
  const shoulderY = (shoulderL.y + shoulderR.y) / 2;
  const hipY = (hipL.y + hipR.y) / 2;
  const centerX = (shoulderL.x + shoulderR.x + hipL.x + hipR.x) / 4;
  const torsoW = Math.max(Math.abs(shoulderL.x - shoulderR.x), Math.abs(hipL.x - hipR.x));
  const out: Limb[] = [];
  const push = (item: Limb | null) => {
    if (item) out.push(item);
  };
  const ribY = shoulderY + (hipY - shoulderY) * 0.55;
  const waistW = Math.max(0.04, Math.abs(hipL.x - hipR.x) * 0.7);
  push(limb(ribY, hipY, centerX, waistW, -1, clamp01(body.waistLeft) * BODY_WIDTH_CAP));
  push(limb(ribY, hipY, centerX, waistW, 1, clamp01(body.waistRight) * BODY_WIDTH_CAP));
  const legacyLegs = body.legWidthVersion !== 1;
  const thigh = legacyLegs ? clamp01(body.thigh) * BODY_WIDTH_CAP : 0;
  const shank = legacyLegs ? clamp01(body.shank) * BODY_WIDTH_CAP : 0;
  for (const [hip, knee, ankle] of [[hipL, pose("leftKnee"), pose("leftAnkle")], [hipR, pose("rightKnee"), pose("rightAnkle")]] as const) {
    if (!seen(knee)) continue;
    const legW = Math.max(0.035, Math.abs(hip.x - knee.x) + torsoW * 0.18);
    push(limb(hip.y, knee.y, (hip.x + knee.x) / 2, legW, 0, thigh));
    if (seen(ankle)) push(limb(knee.y, ankle.y, (knee.x + ankle.x) / 2, legW, 0, shank));
  }
  return out;
}

function regionWeight(item: Limb, x: number, y: number): number {
  const pad = (item.y1 - item.y0) * 0.18;
  const vertical = smooth(item.y0 - pad, item.y0 + pad * 0.2, y) * (1 - smooth(item.y1 - pad * 0.2, item.y1 + pad, y));
  const radial = 1 - smooth(item.halfW * 0.55, item.halfW, Math.abs(x - item.cx));
  const feather = item.halfW * 0.22;
  const left = 1 - smooth(item.cx - feather, item.cx + feather, x);
  const side = item.side === 0 ? 1 : item.side < 0 ? left : 1 - left;
  return vertical * radial * side;
}

/**
 * the reference 405 (BodyRefine), fitted to juri-fullbody-shape-*: one horizontal remap shared by
 * every row, about the body axis. Within 1.1 shoulder spans the body is squeezed (sine profile); beyond it the
 * background takes the shift back (cosine falloff to zero at the image edge). The peak shift is 9.9% of the shoulder
 * span when narrowing and 8.3% when widening. The head circle keeps its pixels.
 */
const SHAPE_REACH = 1.1;
const SHAPE_NARROW = 0.099;
const SHAPE_WIDE = 0.083;
/**
 * bodyWidthVersion 2: in the same exports the reference's zero line sits about 17px left of the torso axis, near the nose
 * (fitted per band on body cells only; the fence behind the body is unreliable). The axis follows the nose x, at most
 * 10% of the shoulder span away from the torso axis so a turned head cannot drag the remap off the body.
 */
const SHAPE_AXIS_SHIFT = 0.1;

function shapeAxis<T extends BodyPoint>(pose: BodyJointMap<T>, torsoAxis: number, span: number, version?: 1 | 2): number {
  const nose = pose("nose");
  if (version !== 2 || !seen(nose)) return torsoAxis;
  const limit = SHAPE_AXIS_SHIFT * span;
  return torsoAxis + Math.max(-limit, Math.min(limit, nose.x - torsoAxis));
}

function applyBodyShape<T extends BodyPoint>(
  map: { data: Float32Array; width: number; height: number },
  value: number,
  pose: BodyJointMap<T>,
  head: ReturnType<typeof headCircle>,
  version?: 1 | 2,
): void {
  const amount = clamp01(value);
  const joints = [pose("leftShoulder"), pose("rightShoulder"), pose("leftHip"), pose("rightHip")];
  if (amount === 0 || !joints.every(seen)) return;
  const span = Math.abs((joints[0]?.x ?? 0) - (joints[1]?.x ?? 0));
  const axis = shapeAxis(pose, joints.reduce((sum, point) => sum + (point?.x ?? 0), 0) / 4, span, version);
  if (!(span > 0.01) || axis <= 0 || axis >= 1) return;
  const peak = amount * (amount > 0 ? SHAPE_NARROW : SHAPE_WIDE) * span;
  const shoulderY = (joints[0]!.y + joints[1]!.y) / 2;
  const hipY = (joints[2]!.y + joints[3]!.y) / 2;
  const shift = (x: number, y: number) => {
    const d = x - axis;
    const edge = d < 0 ? axis : 1 - axis;
    const reach = Math.min(SHAPE_REACH * span, edge * 0.8);
    const t = Math.abs(d);
    const profile = t <= reach
      ? Math.sin((Math.PI / 2) * t / reach)
      : Math.cos((Math.PI / 2) * Math.min(1, (t - reach) / (edge - reach)));
    const centreWeight = version !== undefined ? 1 - (1 - smooth(0, reach, t)) * (1 - smooth(shoulderY, hipY, y)) : 1;
    return Math.sign(d) * peak * profile * centreWeight;
  };
  const { data, width, height } = map;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 2;
      const sampleX = data[offset];
      let delta = shift(sampleX, data[offset + 1]);
      if (head) delta *= smooth(head.solid, head.outer, Math.hypot(sampleX - head.x, data[offset + 1] - head.y));
      if (delta !== 0) data[offset] = Math.max(0, Math.min(1, sampleX + delta));
    }
  }
}

/**
 * Backward x shift on the already vertically remapped map.
 * Positive slider samples farther from the limb axis, so the body looks narrower.
 * The whole-body shape needs a pose; the waist and leg widths also need the person mask.
 */
export function applyBodyWidth(
  map: { data: Float32Array; width: number; height: number },
  body: BodyAdjustment,
  result: DetectionResult | null,
): void {
  if (!bodyWidthActive(body)) return;
  const pose = result?.poses?.[0];
  if (!pose) return;
  const head = poseHead(result?.faces, pose[0]);
  const joints = mediapipeBodyJoints(pose);
  applyBodyShape(map, body.bodyWidth, joints, head, body.bodyWidthVersion);
  const mask = result?.segmentation;
  if (!mask) return;
  const regions = limbs(joints, body);
  if (!regions.length) return;
  const { data, width, height } = map;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 2;
      const sampleX = data[offset];
      const sampleY = data[offset + 1];
      let delta = 0;
      for (const item of regions) {
        const weight = regionWeight(item, sampleX, sampleY);
        if (weight <= 0) continue;
        const gain = item.amount / (1 - item.amount);
        delta += (sampleX - item.cx) * gain * weight;
      }
      if (delta === 0) continue;
      const person = personAt(mask, sampleX, sampleY);
      if (person <= 0) continue;
      let gate = person;
      if (head) {
        const distance = Math.hypot(sampleX - head.x, sampleY - head.y);
        gate *= smooth(head.solid, head.outer, distance);
      }
      if (gate <= 0) continue;
      data[offset] = Math.max(0, Math.min(1, sampleX + delta * gate));
    }
  }
}
