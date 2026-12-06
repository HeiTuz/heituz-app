import type { CurvePoint } from "./recipe";

export const IDENTITY_CURVE: CurvePoint[] = [{ x: 0, y: 0 }, { x: 1, y: 1 }];

/**
 * Fritsch-Carlson tangents. A tangent is zeroed wherever the neighbouring secants change
 * sign, so the cubic never leaves the range of its two end values; the radius clamp keeps
 * monotone data monotone. The result needs strictly increasing x.
 */
function buildTangents(points: CurvePoint[]): number[] {
  const n = points.length;
  const slopes: number[] = [];
  for (let k = 0; k < n - 1; k += 1) {
    slopes.push((points[k + 1].y - points[k].y) / (points[k + 1].x - points[k].x));
  }
  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let k = 1; k < n - 1; k += 1) {
    tangents[k] = slopes[k - 1] * slopes[k] <= 0 ? 0 : (slopes[k - 1] + slopes[k]) / 2;
  }
  for (let k = 0; k < n - 1; k += 1) {
    if (slopes[k] === 0) {
      tangents[k] = 0;
      tangents[k + 1] = 0;
      continue;
    }
    const alpha = tangents[k] / slopes[k];
    const beta = tangents[k + 1] / slopes[k];
    const radius = alpha * alpha + beta * beta;
    if (radius > 9) {
      const tau = 3 / Math.sqrt(radius);
      tangents[k] = tau * alpha * slopes[k];
      tangents[k + 1] = tau * beta * slopes[k];
    }
  }
  return tangents;
}

function hermite(p0: CurvePoint, p1: CurvePoint, m0: number, m1: number, x: number): number {
  const h = p1.x - p0.x;
  const t = (x - p0.x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p0.y + (t3 - 2 * t2 + t) * h * m0
    + (-2 * t3 + 3 * t2) * p1.y + (t3 - t2) * h * m1;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Builds the evaluator once (tangents included); flat outside the first and last point. */
export function makeCurve(points: CurvePoint[]): (x: number) => number {
  const tangents = buildTangents(points);
  const last = points[points.length - 1];
  return (x) => {
    if (x <= points[0].x) return points[0].y;
    if (x >= last.x) return last.y;
    let low = 0;
    let high = points.length - 2;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (points[mid].x <= x) low = mid;
      else high = mid - 1;
    }
    return clamp01(hermite(points[low], points[low + 1], tangents[low], tangents[low + 1], x));
  };
}

export function evaluateCurve(points: CurvePoint[], x: number): number {
  return makeCurve(points)(x);
}

/** Samples the curve at `count` evenly spaced x values in [0, 1] for drawing. */
export function sampleCurve(points: CurvePoint[], count: number): Float64Array {
  const curve = makeCurve(points);
  const out = new Float64Array(count);
  for (let i = 0; i < count; i += 1) out[i] = curve(i / (count - 1));
  return out;
}
