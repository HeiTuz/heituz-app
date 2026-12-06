import { eyeEval1020ee1a0, type EyeEval1020ee1a0 } from "./referenceEyeEval1020ee1a0.ts";

export type Vec2 = { x: number; y: number };

export const EYE_SPLINE_TYPE = 0x1e;
export const EYE_SPLINE_SECOND_DERIV = 2;

function solveTridiagonal(lower: number[], diag: number[], upper: number[], rhs: number[]): number[] {
  const n = diag.length;
  const d = diag.slice();
  const r = rhs.slice();
  for (let i = 1; i < n; i += 1) {
    const factor = lower[i] / d[i - 1];
    d[i] -= factor * upper[i - 1];
    r[i] -= factor * r[i - 1];
  }
  const out = new Array<number>(n);
  out[n - 1] = r[n - 1] / d[n - 1];
  for (let i = n - 2; i >= 0; i -= 1) out[i] = (r[i] - upper[i] * out[i + 1]) / d[i];
  return out;
}

export function eyeSpline1020ed238(knots: readonly number[], values: readonly number[], leftValue = 0, rightValue = 0): EyeEval1020ee1a0 {
  const n = knots.length;
  if (n < 2) throw new Error("0x1020ed238 needs two knots");
  if (values.length !== n) throw new Error("0x1020ed238 knot/value length mismatch");
  const lower = new Array<number>(n).fill(0);
  const diag = new Array<number>(n).fill(0);
  const upper = new Array<number>(n).fill(0);
  const rhs = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i += 1) {
    lower[i] = (knots[i] - knots[i - 1]) / 3;
    diag[i] = ((knots[i + 1] - knots[i - 1]) * 2) / 3;
    upper[i] = (knots[i + 1] - knots[i]) / 3;
    rhs[i] = (values[i + 1] - values[i]) / (knots[i + 1] - knots[i]) - (values[i] - values[i - 1]) / (knots[i] - knots[i - 1]);
  }
  diag[0] = 2;
  upper[0] = 0;
  rhs[0] = leftValue;
  diag[n - 1] = 2;
  lower[n - 1] = 0;
  rhs[n - 1] = rightValue;
  const c = solveTridiagonal(lower, diag, upper, rhs);
  const b = new Array<number>(n).fill(0);
  const d = new Array<number>(n).fill(0);
  for (let i = 0; i < n - 1; i += 1) {
    const h = knots[i + 1] - knots[i];
    d[i] = (c[i + 1] - c[i]) / 3 / h;
    b[i] = (values[i + 1] - values[i]) / h - ((2 * c[i] + c[i + 1]) * h) / 3;
  }
  const h = knots[n - 1] - knots[n - 2];
  d[n - 1] = 0;
  b[n - 1] = b[n - 2] + h * (2 * c[n - 2] + 3 * d[n - 2] * h);
  return { knots: knots.slice(), at18: values.slice(), at30: b, at48: c, at60: d, at78: c[0] };
}

export function eyeResample1020ea2d8(points: readonly Vec2[], steps: number): Vec2[] {
  const n = points.length;
  if (n < 2) throw new Error("0x1020ea2d8 needs two points");
  const arc = [0];
  for (let i = 1; i < n; i += 1) arc.push(arc[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const xs = eyeSpline1020ed238(arc, points.map((p) => p.x));
  const ys = eyeSpline1020ed238(arc, points.map((p) => p.y));
  const out: Vec2[] = [];
  if (steps >= 0) {
    const inv = 1 / (steps + 1);
    for (let segment = 1; segment < n; segment += 1) {
      const start = arc[segment - 1];
      const span = arc[segment] - start;
      for (let j = 0; j <= steps; j += 1) {
        const key = span * j * inv + start;
        out.push({ x: eyeEval1020ee1a0(key, xs), y: eyeEval1020ee1a0(key, ys) });
      }
    }
  }
  out.push({ x: points[n - 1].x, y: points[n - 1].y });
  return out;
}

/** 0x1020eb428. Samples the open chord, excluding both endpoints. */
export function chordSamples1020eb428(points: readonly Vec2[], sampleCount: number): Vec2[] {
  if (!Number.isInteger(sampleCount)) throw new Error("0x1020eb428 sample count is not an integer");
  if (sampleCount < 1) return [];
  const n = points.length;
  if (n < 2) throw new Error("0x1020eb428 needs two points");
  const knots = [0];
  for (let i = 1; i < n; i += 1) {
    knots.push(knots[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const xs = eyeSpline1020ed238(knots, points.map((p) => p.x));
  const ys = eyeSpline1020ed238(knots, points.map((p) => p.y));
  const span = knots[n - 1] - knots[0];
  const out: Vec2[] = [];
  for (let i = 1; i <= sampleCount; i += 1) {
    const key = knots[0] + span * i / (sampleCount + 1);
    out.push({ x: eyeEval1020ee1a0(key, xs), y: eyeEval1020ee1a0(key, ys) });
  }
  return out;
}

/** 0x1020eafc8. key = knot0 + weight * (knotLast - knot0). Weights are caller input. */
export function weightedChordSamples1020eafc8(points: readonly Vec2[], weights: readonly number[]): Vec2[] {
  if (weights.length < 1) return [];
  const n = points.length;
  if (n < 2) throw new Error("0x1020eafc8 needs two points");
  const knots = [0];
  for (let i = 1; i < n; i += 1) {
    knots.push(knots[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const xs = eyeSpline1020ed238(knots, points.map((p) => p.x));
  const ys = eyeSpline1020ed238(knots, points.map((p) => p.y));
  const span = knots[n - 1] - knots[0];
  return weights.map((weight) => {
    const key = knots[0] + weight * span;
    return { x: eyeEval1020ee1a0(key, xs), y: eyeEval1020ee1a0(key, ys) };
  });
}

/** 0x1020eabb0. Includes both endpoints. The divisor is sampleCount - 1. */
export function chordSamplesInclusive1020eabb0(points: readonly Vec2[], sampleCount: number): Vec2[] {
  if (!Number.isInteger(sampleCount)) throw new Error("0x1020eabb0 sample count is not an integer");
  if (sampleCount < 1) return [];
  const n = points.length;
  if (n < 2) throw new Error("0x1020eabb0 needs two points");
  const knots = [0];
  for (let i = 1; i < n; i += 1) {
    knots.push(knots[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const xs = eyeSpline1020ed238(knots, points.map((p) => p.x));
  const ys = eyeSpline1020ed238(knots, points.map((p) => p.y));
  const span = knots[n - 1] - knots[0];
  const out: Vec2[] = [];
  for (let i = 0; i <= sampleCount - 1; i += 1) {
    const key = knots[0] + span * i / (sampleCount - 1);
    out.push({ x: eyeEval1020ee1a0(key, xs), y: eyeEval1020ee1a0(key, ys) });
  }
  return out;
}

/** 0x1020ea728. One weight list per segment. A length mismatch uses 0x1020eabb0. */
export function segmentChordSamples1020ea728(
  points: readonly Vec2[],
  segments: readonly (readonly number[])[],
  sampleCount: number,
): Vec2[] {
  const n = points.length;
  if (n < 2 || segments.length !== n - 1) return chordSamplesInclusive1020eabb0(points, sampleCount);
  const knots = [0];
  for (let i = 1; i < n; i += 1) {
    knots.push(knots[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const xs = eyeSpline1020ed238(knots, points.map((p) => p.x));
  const ys = eyeSpline1020ed238(knots, points.map((p) => p.y));
  const out: Vec2[] = [];
  for (let segment = 0; segment < n - 1; segment += 1) {
    const start = knots[segment];
    const span = knots[segment + 1] - start;
    for (const weight of segments[segment]) {
      const key = start + weight * span;
      out.push({ x: eyeEval1020ee1a0(key, xs), y: eyeEval1020ee1a0(key, ys) });
    }
  }
  return out;
}

/** 0x1021260c8. Two polylines, 13 inclusive samples each. The second curve drops both endpoints. */
export function eyeRing1021260c8(first: readonly Vec2[], second: readonly Vec2[]): Vec2[] {
  if (first.length < 2 || second.length !== first.length) {
    throw new Error("0x1021260c8 uses the same point count for both curves");
  }
  const a = chordSamplesInclusive1020eabb0(first, 13);
  const b = chordSamplesInclusive1020eabb0(second, 13);
  return [...a, ...b.slice(1, 12)];
}
