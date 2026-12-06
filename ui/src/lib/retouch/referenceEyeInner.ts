import { EYE_CALL_102264080_MOVE } from "./referenceEyeScales.ts";

export type Vec2 = { x: number; y: number };

export function eyeInnerOffset(src: Vec2, center: Vec2, param: number): Vec2 {
  return {
    x: src.x + (src.x - center.x) * param * 0.2,
    y: src.y + (src.y - center.y) * param * 0.2,
  };
}

export function eyeRecordDirection(point: Vec2, scale: number, target: Vec2): Vec2 {
  const dx = target.x - point.x * scale;
  const dy = target.y - point.y * scale;
  const length = Math.hypot(dx, dy);
  if (length === 0) throw new Error("eye record direction is zero");
  return { x: dx / length, y: dy / length };
}

export function eyePositiveDelta(direction: Vec2, param38: number, param40: number, min38: number, min40: number): { d38: Vec2; d40: Vec2 } {
  return {
    d38: { x: param38 * min38 * direction.x, y: param38 * min38 * direction.y },
    d40: { x: param40 * min40 * direction.x, y: param40 * min40 * direction.y },
  };
}

export function eyeRotate(point: Vec2, center: Vec2, angle: number): Vec2 {
  if (angle === 0) return { x: point.x, y: point.y };
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos + dy * sin,
    y: center.y - dx * sin + dy * cos,
  };
}

export function eyeWeightedOffset(src: Vec2, center: Vec2, param: number, weight: number): Vec2 {
  return {
    x: src.x + (src.x - center.x) * weight * param,
    y: src.y + (src.y - center.y) * weight * param,
  };
}

export function eyeCall102264080Offset(src: Vec2, center: Vec2, param: number): Vec2 {
  return eyeWeightedOffset(src, center, param, EYE_CALL_102264080_MOVE);
}

export function eyeCenterDelta(
  center38: Vec2,
  center40: Vec2,
  param38: number,
  param40: number,
  min38: number,
  min40: number,
): { d38: Vec2; d40: Vec2 } {
  const dx = center40.x - center38.x;
  const dy = center40.y - center38.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) throw new Error("eye center delta is zero");
  const ux = dx / length;
  const uy = dy / length;
  return {
    d38: { x: -param38 * min38 * ux, y: -param38 * min38 * uy },
    d40: { x: param40 * min40 * ux, y: param40 * min40 * uy },
  };
}

export function eyeWeightedDestinations(points: readonly Vec2[], center: Vec2, param: number, weights: readonly number[]): Vec2[] {
  if (points.length !== weights.length) throw new Error("eye weight length mismatch");
  return points.map((src, index) => eyeWeightedOffset(src, center, param, weights[index]));
}

export function eyeInnerDestinations(points: readonly Vec2[], center: Vec2, param: number): Vec2[] {
  if (points.length !== 15) throw new Error("eye inner ring expects 15 points");
  return points.map((src) => eyeInnerOffset(src, center, param));
}
