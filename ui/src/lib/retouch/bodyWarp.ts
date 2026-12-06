import type { Landmark } from "./detectTypes";
import { mediapipeBodyJoints } from "./bodyJoints";
import { legLengthStretchFromSlider } from "./referenceRanges.ts";

export interface BodyAdjustment {
  neck: number;
  waist: number;
  feet: number;
  torso: number;
  /** -1..1, the reference neck length; missing in older recipes. */
  neckLength?: number;
  /** 1 draws neck length with the head-shaped column of torsoLength.ts; missing keeps the older straight column. */
  neckLengthVersion?: 1;
  /** 1 draws the upper-body length with the head and body columns of torsoLength.ts; missing keeps the single column. */
  torsoVersion?: 1;
  /** -1..1, the reference waist length; missing in older recipes. */
  waistLength?: number;
  /** -1..1, the body panel's head size (bodyHeadSize.ts): the whole head, hair included, about the eyes; missing in older recipes, and left out of DEFAULT_BODY so the generated Rust tables stay as they are. */
  headSize?: number;
  /** The face index headSize belongs to (shortcut: one head size per photo, move to per-face storage when two people need different values); missing means the selected face. */
  headSizeFace?: number;
  /** 0..1, the reference height; missing in older recipes. */
  height?: number;
  /** Local keys drawn in bodyBlobs.ts; missing in older recipes. 0..1 except chest and arm (-1..1). */
  shoulder?: number;
  trapezius?: number;
  neckWidth?: number;
  chest?: number;
  pelvis?: number;
  arm?: number;
  /** 1 draws thigh and shank with reference-fitted blobs (bodyBlobs.ts); missing keeps the older limb squeeze. */
  legWidthVersion?: 1;
  legs: number;
  /** -1..1. 0 leaves the horizontal map untouched. */
  bodyWidth: number;
  /** Missing keeps the first body shape; 1 adds the torso-centre damping; 2 also centres the remap on the nose x. */
  bodyWidthVersion?: 1 | 2;
  waistLeft: number;
  waistRight: number;
  thigh: number;
  shank: number;
  legThigh?: number;
  legShin?: number;
  legSegment?: number;
  legReference?: number;
  waistContourLeft?: number;
  waistContourRight?: number;
  waistContourLinked?: boolean;
  /** 1 draws the waist bulge lower and shorter (waistContour.ts); missing keeps the first waist contour. */
  waistContourVersion?: 1;
  keepHeight: boolean;
  manual: boolean;
}

export const DEFAULT_BODY: BodyAdjustment = {
  neck: 0.2, waist: 0.5, feet: 0.9, torso: 0, torsoVersion: 1, neckLength: 0, neckLengthVersion: 1, waistLength: 0, height: 0, legs: 0,
  shoulder: 0, trapezius: 0, neckWidth: 0, chest: 0, pelvis: 0, arm: 0, legWidthVersion: 1,
  bodyWidth: 0, bodyWidthVersion: 2, waistLeft: 0, waistRight: 0, thigh: 0, shank: 0,
  waistContourLeft: 0, waistContourRight: 0, waistContourLinked: true, waistContourVersion: 1,
  keepHeight: false, manual: false,
};

const VISIBILITY_MIN = 0.6;
const TRANSITION = 0.012;
const SAMPLES = 2048;

function smooth(a: number, b: number, y: number): number {
  const t = Math.max(0, Math.min(1, (y - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** An automatic boundary requires both visible ankles: seated and cropped poses stay manual. */
export function bodyBoundaries(pose: readonly Landmark[]): Pick<BodyAdjustment, "neck" | "waist" | "feet"> | null {
  const joints = mediapipeBodyJoints(pose);
  const required = [joints("leftShoulder"), joints("rightShoulder"), joints("leftHip"), joints("rightHip"), joints("leftAnkle"), joints("rightAnkle")];
  if (required.some((point) => !point || (point.visibility ?? 0) < VISIBILITY_MIN)) return null;
  const shoulders = ((required[0]?.y ?? 0) + (required[1]?.y ?? 0)) / 2;
  const hips = ((required[2]?.y ?? 0) + (required[3]?.y ?? 0)) / 2;
  const ankles = ((required[4]?.y ?? 0) + (required[5]?.y ?? 0)) / 2;
  const neck = Math.max(0.04, shoulders - (hips - shoulders) * 0.12);
  const waist = hips - (hips - shoulders) * 0.1;
  const feet = Math.min(0.98, ankles + (ankles - hips) * 0.07);
  return neck + 0.06 < waist && waist + 0.06 < feet ? { neck, waist, feet } : null;
}

function weight(y: number, start: number, end: number): number {
  return smooth(start - TRANSITION, start + TRANSITION, y)
    * (1 - smooth(end - TRANSITION, end + TRANSITION, y));
}

/**
 * Leg zones as fractions of waist..feet and per-zone gains over the 407 stretch, fitted to the reference build 718 exports
 * (juri-fullbody-leglen*): the thigh stretch starts below the hip, the calf stretch ends at
 * the ankle, and both scale with leg length times the thigh or calf value. The sub-sliders default to 100.
 */
const LEG_THIGH_START = 0.122;
const LEG_KNEE = 0.611;
const LEG_ANKLE = 0.939;
const LEG_THIGH_GAIN = 0.33;
const LEG_CALF_GAIN = 1.39;

function legZones(body: BodyAdjustment): { thigh: number; calf: number; start: number; knee: number; ankle: number } {
  const span = body.feet - body.waist;
  const zones = {
    start: body.waist + span * LEG_THIGH_START,
    knee: body.waist + span * LEG_KNEE,
    ankle: body.waist + span * LEG_ANKLE,
  };
  let stretch = legLengthStretchFromSlider(body.legs);
  // The same short-segment gate as legGlobalStretch: a visible leg under 30% of the reference is not stretched.
  if (body.legSegment !== undefined && body.legReference !== undefined
    && !(body.legReference > 0 && body.legSegment / body.legReference >= 0.3)) stretch = 0;
  return { ...zones, thigh: stretch * LEG_THIGH_GAIN * (body.legThigh ?? 1), calf: stretch * LEG_CALF_GAIN * (body.legShin ?? 1) };
}

/**
 * the reference 408 (Heighten), fitted to juri-fullbody-height-p100: at 100 everything from the
 * thigh start of the leg zones down to the bottom edge stretches by 10.1% across the full width, the bottom edge stays,
 * and the image keeps its size, so the content above moves up rigidly and the top rows leave the canvas.
 */
const HEIGHT_STRETCH = 0.101;

/**
 * Integrate a strictly positive derivative; its inverse samples the original from each output row. Only the legs and
 * height remap rows across the full width: the upper body (`torso`) moves inside the body column in torsoLength.ts.
 * `forward` is in output rows, so with height the first source rows map above zero.
 */
export function bodyMapping(body: BodyAdjustment): { inverse: Float32Array; forward: Float32Array; heightScale: number } {
  const forward = new Float32Array(SAMPLES + 1);
  const legs = legZones(body);
  const height = HEIGHT_STRETCH * Math.max(0, Math.min(1, body.height ?? 0));
  const totals = [0, 0, 0];
  for (let i = 0; i < SAMPLES; i += 1) {
    const y = (i + 0.5) / SAMPLES;
    totals[0] += weight(y, legs.start, legs.knee) / SAMPLES;
    totals[1] += weight(y, legs.knee, legs.ankle) / SAMPLES;
    totals[2] += weight(y, body.feet, 1) / SAMPLES;
  }
  const compensation = body.keepHeight
    ? -(totals[0] * legs.thigh + totals[1] * legs.calf) / totals[2]
    : 0;
  const strength = compensation < -0.75 ? -0.75 / compensation : 1;
  const derivative = (y: number) => 1
    + legs.thigh * strength * weight(y, legs.start, legs.knee)
    + legs.calf * strength * weight(y, legs.knee, legs.ankle)
    + compensation * strength * weight(y, body.feet, 1)
    + height * smooth(legs.start - TRANSITION, legs.start + TRANSITION, y);
  for (let i = 1; i <= SAMPLES; i += 1) {
    const a = (i - 1) / SAMPLES;
    const b = i / SAMPLES;
    forward[i] = forward[i - 1] + (derivative(a) + derivative(b)) / (2 * SAMPLES);
  }
  if (height > 0) {
    // The bottom edge stays: shift by everything the height term added, so the top rows leave the canvas.
    const term = (y: number) => height * smooth(legs.start - TRANSITION, legs.start + TRANSITION, y);
    let crop = 0;
    for (let i = 1; i <= SAMPLES; i += 1) crop += (term((i - 1) / SAMPLES) + term(i / SAMPLES)) / (2 * SAMPLES);
    for (let i = 0; i <= SAMPLES; i += 1) forward[i] -= crop;
  }
  const heightScale = forward[SAMPLES];
  const inverse = new Float32Array(SAMPLES + 1);
  let source = 0;
  while (source < SAMPLES - 1 && forward[source + 1] < 0) source += 1;
  for (let i = 0; i <= SAMPLES; i += 1) {
    const output = i * heightScale / SAMPLES;
    while (source < SAMPLES - 1 && forward[source + 1] < output) source += 1;
    const span = forward[source + 1] - forward[source];
    inverse[i] = Math.min(1, (source + (output - forward[source]) / span) / SAMPLES);
  }
  return { inverse, forward, heightScale };
}

/** Pixel-center backward coordinates, shared by the body, face and brush tools. */
export function bodyDisplacement(body: BodyAdjustment, width = 256, height = 512) {
  const { inverse, heightScale } = bodyMapping(body);
  const data = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y += 1) {
    const row = (y + 0.5) * (inverse.length - 1) / height;
    const first = Math.min(inverse.length - 2, Math.floor(row));
    const sourceY = inverse[first] + (inverse[first + 1] - inverse[first]) * (row - first);
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 2;
      data[offset] = (x + 0.5) / width;
      data[offset + 1] = sourceY;
    }
  }
  return { data, width, height, heightScale };
}
