import { makeCurve } from "./monotoneSpline";
import { insertCurvePoint, MIN_POINT_GAP } from "./picks";
import type { CurvePoint } from "./recipe";

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Moves one point; the end points keep x = 0 and x = 1, inner points stay between their neighbours. */
export function movePoint(points: CurvePoint[], index: number, x: number, y: number): CurvePoint[] {
  const last = points.length - 1;
  let nextX = x;
  if (index === 0) nextX = 0;
  else if (index === last) nextX = 1;
  else nextX = clamp(x, points[index - 1].x + MIN_POINT_GAP, points[index + 1].x - MIN_POINT_GAP);
  return points.map((point, i) => (i === index ? { x: nextX, y: clamp(y, 0, 1) } : point));
}

export function removePoint(points: CurvePoint[], index: number): CurvePoint[] {
  if (index <= 0 || index >= points.length - 1) return points;
  return points.filter((_, i) => i !== index);
}

/** Adds a point on the curve at x (so the shape does not jump); unchanged when the spot is taken. */
export function addPointOnCurve(points: CurvePoint[], x: number): CurvePoint[] {
  return insertCurvePoint(points, { x, y: makeCurve(points)(x) });
}

/** Middle of the widest x gap, where the "add point" button puts a new point. */
export function widestGapMiddle(points: CurvePoint[]): number {
  let best = 0;
  let middle = 0.5;
  for (let i = 0; i < points.length - 1; i += 1) {
    const gap = points[i + 1].x - points[i].x;
    if (gap > best) {
      best = gap;
      middle = (points[i].x + points[i + 1].x) / 2;
    }
  }
  return middle;
}

/** Index a point has after an insert at x, so the editor can select the new point. */
export function indexAtX(points: CurvePoint[], x: number): number {
  return points.findIndex((point) => Math.abs(point.x - x) < 1e-9);
}
