/**
 * Per-pixel skin maths, written once here and mirrored by skinShaders.ts (which reads these constants), so the
 * unit tests can check the behaviour that the GPU applies.
 */
import { LUMA } from "./colorMath";

/** Share of fine detail that survives at the maximum smoothing slider: skin never goes plastic. */
export const MIN_DETAIL_KEEP = 0.3;
/** Luma difference (0..1) between a pixel and its blur where detail counts as an edge and is kept whole. */
export const EDGE_LOW = 0.06;
export const EDGE_HIGH = 0.16;
/** Blur sigmas as a fraction of the face width. */
export const SMALL_SIGMA = 0.012;
export const LARGE_SIGMA = 0.035;
export const TONE_STRENGTH = 0.85;
/** Colour differences this big are real colour (lipstick, nails, clothes), not blotches, and are left alone. */
export const TONE_LIMIT_LOW = 0.05;
export const TONE_LIMIT_HIGH = 0.14;
/**
 * Eye brightness lifts luma and keeps the colour (the reference build 732 eye brightness 100 on juri-frontal: whites +5.8 L,
 * iris +5.5 L, a/b within 0.3). The darkest eye pixels (pupil, lash line) go down a little, as the reference's do (L<20: -1.6).
 */
export const EYE_BRIGHTEN = 0.2;
export const EYE_DEEPEN = 0.15;
export const EYE_WHITE_DESATURATE = 0.1;
export const TEETH_DESATURATE = 0.6;
export const TEETH_BRIGHTEN = 0.14;
/** An open mouth: the gap between the inner lips, as a fraction of the face width. */
export const MOUTH_OPEN_RATIO = 0.018;
/** Most of a wrinkle line that the slider removes; the rest (with all pore detail) stays, so skin keeps 30 percent or more. */
export const WRINKLE_MAX = 1 - MIN_DETAIL_KEEP;
/** Wrinkle lines are the luma detail against the wide skin blur, blurred along four directions: sigma along a line (face width fraction), taps per side, the directions. */
export const LINE_SIGMA = 0.03;
export const LINE_TAPS = 8;
export const LINE_DIRECTIONS: readonly (readonly [number, number])[] = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071]];
/** A line shows in one direction only: its strongest response over the sum of the four. Noise sits near 0.3, a clean line near 0.55. */
export const LINE_RATIO_LOW = 0.34;
export const LINE_RATIO_HIGH = 0.5;
/** Responses this large are real edges (brow, lid, hair), not wrinkles. */
export const LINE_EDGE_LOW = 0.08;
export const LINE_EDGE_HIGH = 0.18;
export const LINE_FLOOR = 0.003;
export const SHINE_MAX = 0.85;
/** the reference's shine removal also darkens the whole face a little (build 732, 100: -0.4 L at every skin brightness). */
export const SHINE_BASE = 0.0075;
export const RADIANCE_BOOST = 0.12;
export const ROSY_SHIFT = 0.06;
/** Red-green axis that leaves luma alone: [1, -0.2126/0.7152, 0] with the Rec.709 weights. */
export const ROSY_AXIS: Rgb = [1, -LUMA[0] / LUMA[1], 0];
/** How much the red excess (r - g) changes per unit of shift along ROSY_AXIS. */
export const ROSY_EXCESS_PER_SHIFT = 1 - ROSY_AXIS[1];
/**
 * Where the negative rosy slider stops: red excess (r - g) over yellow excess (g - b). Natural skin keeps at least this
 * much red for its yellow (the 1st percentile on the audit photos runs 1.07 to 2.1), so pulling redness out ends at the
 * yellowest natural skin and never reaches olive or green. A pixel at or below the ratio is left alone. The axis also
 * raises g, so the limit is solved for the pixel after the move.
 */
export const ROSY_NEUTRAL_RATIO = 1;
/** Shift that brings a pixel exactly onto the ratio is (excess - ratio * yellow) / this. */
export const ROSY_ROOM_DIVISOR = ROSY_EXCESS_PER_SHIFT - ROSY_NEUTRAL_RATIO * ROSY_AXIS[1];
export const BAGS_STRENGTH = 0.9;
export const IRIS_BRIGHTEN = 0.45;
export const IRIS_CONTRAST = 0.35;
export const IRIS_PIVOT = 0.2;
export const WHITES_BRIGHTEN = 0.3;
export const WHITES_CLEANSE = 0.9;
/** the reference lip makeup 100 on juri-frontal: darker, redder and slightly yellower lips. */
export const LIP_DARKEN = 0.12;
export const LIP_RED = 0.027;
export const LIP_GREEN = -0.002;
export const LIP_BLUE = -0.004;
/** Red excess (r - g) of a white pixel where cleansing starts and where it is full: veins, not the white's own warmth. */
export const VEIN_LOW = 0.1;
export const VEIN_HIGH = 0.16;

export type Rgb = [number, number, number];

const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

export function smoothstep(low: number, high: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

/** Fraction of fine detail kept for a slider value 0..1. */
export function detailKeep(amount: number): number {
  return 1 - (1 - MIN_DETAIL_KEEP) * amount;
}

/** Frequency separation: blur plus the detail scaled down, big edges untouched. amount 0 returns the pixel itself. */
export function smoothPixel(c: Rgb, blur: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const detail: Rgb = [c[0] - blur[0], c[1] - blur[1], c[2] - blur[2]];
  const edge = smoothstep(EDGE_LOW, EDGE_HIGH, Math.abs(luma(detail)));
  const keep = detailKeep(amount) + (1 - detailKeep(amount)) * edge;
  return c.map((v, i) => v + (blur[i] + detail[i] * keep - v) * weight) as Rgb;
}

/** Pulls only the colour difference (not the brightness) of a pixel's neighbourhood toward the skin average. */
export function toneChroma(c: Rgb, area: Rgb, mean: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const ya = luma(area);
  const ym = luma(mean);
  const shift = area.map((v, i) => (v - ya) - (mean[i] - ym));
  const real = smoothstep(TONE_LIMIT_LOW, TONE_LIMIT_HIGH, Math.hypot(shift[0], shift[1], shift[2]));
  const k = amount * TONE_STRENGTH * weight * (1 - real);
  return c.map((v, i) => v - shift[i] * k) as Rgb;
}

export function brightenEyes(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const y = luma(c);
  const e = amount * weight;
  const desat = 1 - EYE_WHITE_DESATURATE * e * smoothstep(0.45, 0.75, y);
  const lift = y * e * (EYE_BRIGHTEN - EYE_DEEPEN * (1 - smoothstep(0.05, 0.15, y)));
  return c.map((v) => Math.min(1, y + (v - y) * desat + lift)) as Rgb;
}

export function liftCircles(c: Rgb, amount: number, weight: number, ratio: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  return c.map((v) => Math.min(1, v * (1 + ratio * amount * weight))) as Rgb;
}

export function whitenTeeth(c: Rgb, brighten: number, desaturate: number, weight: number): Rgb {
  if ((brighten <= 0 && desaturate <= 0) || weight <= 0) return c;
  const y = luma(c);
  const toothy = smoothstep(0.3, 0.5, y) * (1 - smoothstep(0.1, 0.25, c[0] - c[1]));
  const grey = 1 - TEETH_DESATURATE * desaturate * weight * toothy;
  const lift = 1 + TEETH_BRIGHTEN * brighten * weight * toothy;
  return c.map((v) => Math.min(1, (y + (v - y) * grey) * lift)) as Rgb;
}

/** The wrinkle line a pixel carries from its four directional responses (signed luma detail blurred along each direction). */
export function lineSignal(responses: readonly number[]): number {
  let best = 0;
  let sum = 0;
  responses.forEach((r, k) => { sum += Math.abs(r); if (Math.abs(r) > Math.abs(responses[best])) best = k; });
  const peak = Math.abs(responses[best]);
  if (peak < LINE_FLOOR) return 0;
  const direction = smoothstep(LINE_RATIO_LOW, LINE_RATIO_HIGH, peak / sum);
  return responses[best] * direction * (1 - smoothstep(LINE_EDGE_LOW, LINE_EDGE_HIGH, peak));
}

export function reduceLines(c: Rgb, line: number, amount: number): Rgb {
  if (amount <= 0) return c;
  return c.map((v) => v - line * WRINKLE_MAX * amount) as Rgb;
}

/** Pulls bright, whitish patches down to the brightness of the skin around them and dims all skin slightly; colour is kept. */
export function compressShine(c: Rgb, areaLuma: number, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const y = luma(c);
  const top = Math.max(...c);
  const sat = (top - Math.min(...c)) / Math.max(top, 1e-3);
  const spot = smoothstep(0.03, 0.1, y - areaLuma) * (1 - smoothstep(0.3, 0.5, sat)) * smoothstep(0.5, 0.65, y);
  const k = amount * weight * spot * SHINE_MAX;
  const dim = 1 - SHINE_BASE * amount * weight;
  return c.map((v) => (v - (y - areaLuma) * k) * dim) as Rgb;
}

export function radiance(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  return c.map((v) => Math.min(1, v * (1 + RADIANCE_BOOST * amount * weight))) as Rgb;
}

/**
 * amount is -1..1, brightness unchanged. Positive pushes skin toward red. Negative takes redness out only down to
 * ROSY_NEUTRAL_RATIO and never past it, so the skin goes pale and never green. The shader mirrors this line for line.
 */
export function rosy(c: Rgb, amount: number, weight: number): Rgb {
  if (amount === 0 || weight <= 0) return c;
  const room = Math.max(c[0] - c[1] - ROSY_NEUTRAL_RATIO * Math.max(c[1] - c[2], 0), 0) / ROSY_ROOM_DIVISOR;
  const shift = Math.max(ROSY_SHIFT * amount * weight, -room);
  return c.map((v, i) => Math.max(0, Math.min(1, v + ROSY_AXIS[i] * shift))) as Rgb;
}

/** Flattens the light and shadow of the eye-bag band toward the brightness of the skin around it, leaving pore detail (pixel minus fine blur) alone. */
export function flattenBags(c: Rgb, fineLuma: number, areaLuma: number, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const ratio = Math.max(0.75, Math.min(1.35, areaLuma / Math.max(fineLuma, 0.02)));
  return c.map((v) => Math.min(1, v * (1 + (ratio - 1) * amount * BAGS_STRENGTH * weight))) as Rgb;
}

/** The iris gets the contrast and lift on its luma only; the same amount is added to all three channels, so the colour (b* included) stays. */
export function brightenIris(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const d = amount * weight;
  const y = luma(c);
  const delta = ((y - IRIS_PIVOT) * (1 + IRIS_CONTRAST * d) + IRIS_PIVOT) * (1 + IRIS_BRIGHTEN * d) - y;
  return c.map((v) => Math.max(0, Math.min(1, v + delta))) as Rgb;
}

export function brightenWhites(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const k = amount * weight * smoothstep(0.35, 0.7, luma(c)) * WHITES_BRIGHTEN;
  return c.map((v) => v + (1 - v) * k) as Rgb;
}

/** Takes the red veins out of the whites: only red beyond the white's own warmth goes, brightness kept. */
export function cleanseWhites(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const red = c[0] - c[1];
  const cut = amount * weight * WHITES_CLEANSE * smoothstep(VEIN_LOW, VEIN_HIGH, red) * red;
  const back = cut * LUMA[0];
  return [c[0] - cut + back, c[1] + back, c[2] + back];
}

/** One measured default lip colour layer; amount is 0..1 and weight is the lip mask. */
export function stainLips(c: Rgb, amount: number, weight: number): Rgb {
  if (amount <= 0 || weight <= 0) return c;
  const e = amount * weight;
  const y = luma(c);
  return [c[0], c[1], c[2]].map((v, i) => Math.max(0, Math.min(1, v + e * ([LIP_RED, LIP_GREEN, LIP_BLUE][i] - LIP_DARKEN * y)))) as Rgb;
}
