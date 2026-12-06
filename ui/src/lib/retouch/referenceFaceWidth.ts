import {
  EXPANDED_TO_RAW,
  FACE_WIDTH_DIRECT_AFTER,
  FACE_WIDTH_DIRECT_BEFORE,
  FACE_WIDTH_WINDOWS,
  piecewiseDegree,
} from "./referenceRanges.ts";

export type Vec2 = { x: number; y: number };

const f32 = (value: number): number => Math.fround(value);

export function resampleLagrange(points: readonly Vec2[], sampleCount: number): Vec2[] {
  if (points.length < 2 || sampleCount < 2) throw new Error("face width resample: need at least 2 points and 2 samples");
  const src = points.map((point) => ({ x: f32(point.x), y: f32(point.y) }));
  const originX = src[0].x;
  const originY = src[0].y;
  const last = src[src.length - 1];
  const dx = f32(last.x - originX);
  const dy = f32(last.y - originY);
  let length = f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy))));
  if (length <= 0.001) length = f32(0.001);
  const axis = f32(dx / length);
  const perp = f32(-dy / length);
  const local = src.map((point, index) => {
    if (index === 0) return { x: f32(0), y: f32(0) };
    const rx = f32(point.x - originX);
    const ry = f32(point.y - originY);
    return {
      x: f32(f32(rx * axis) - f32(ry * perp)),
      y: f32(f32(rx * perp) + f32(axis * ry)),
    };
  });
  const steps = f32(sampleCount - 1);
  const firstX = local[0].x;
  const span = f32(f32(f32(1) / steps) * f32(local[local.length - 1].x - firstX));
  const out: Vec2[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const x = f32(firstX + f32(span * f32(i)));
    let y = f32(0);
    for (let j = 0; j < local.length; j += 1) {
      let basis = f32(1);
      for (let k = 0; k < local.length; k += 1) {
        if (j === k) continue;
        const diff = f32(local[j].x - local[k].x);
        const denom = Math.abs(diff) >= 0.0001 ? diff : f32(0.0001);
        basis = f32(f32(f32(x - local[k].x) * basis) / denom);
      }
      y = f32(y + f32(basis * local[j].y));
    }
    out.push({
      x: f32(originX + f32(f32(x * axis) + f32(y * perp))),
      y: f32(f32(originY - f32(x * perp)) + f32(y * axis)),
    });
  }
  return out;
}

function rawPoint(raw: ArrayLike<Vec2 | undefined>, expanded: number): Vec2 {
  const index = EXPANDED_TO_RAW[expanded];
  const point = index === undefined ? undefined : raw[index];
  if (!point) throw new Error("face width raw point missing");
  return { x: point.x, y: point.y };
}

export function faceWidthBasis(raw: ArrayLike<Vec2 | undefined>): Vec2[] {
  const out: Vec2[] = [];
  for (const expanded of FACE_WIDTH_DIRECT_BEFORE) out.push(rawPoint(raw, expanded));
  for (const window of FACE_WIDTH_WINDOWS) {
    const samples = resampleLagrange(window.inputs.map((expanded) => rawPoint(raw, expanded)), 8);
    for (const slot of window.slots) {
      const sample = samples[slot];
      if (!sample) throw new Error("face width resample slot missing");
      out.push(sample);
    }
  }
  for (const expanded of FACE_WIDTH_DIRECT_AFTER) out.push(rawPoint(raw, expanded));
  return out;
}

export function signedSquare(value: number): number {
  const square = value * value;
  return value > 0 ? square : -square;
}

export function faceWidthShrinkDegree(param: number): number {
  return piecewiseDegree(param, [0, 0.5, 1], [1, 0, 0]);
}

export function faceWidthParamClass(param: number): -1 | 0 | 1 {
  const magnitude = Math.abs(param);
  if (magnitude <= 0.01) return -1;
  if (magnitude <= 0.75) return 1;
  return 0;
}

export function faceWidthParamClasses(params: readonly number[]): Array<-1 | 0 | 1> {
  if (params.length !== 27) throw new Error("face width param list must have 27 values");
  return params.map(faceWidthParamClass);
}

export function faceWidthEndpoint(start: Vec2, direction: Vec2, param: number): Vec2 {
  return {
    x: start.x + 2 * param * (direction.x - start.x),
    y: start.y + 2 * param * (direction.y - start.y),
  };
}

export type FaceWidthPair = { s: Vec2; e: Vec2 };

export function faceWidthDeform(point: Vec2, pairs: readonly FaceWidthPair[], degree: number, factors: readonly number[]): Vec2 {
  if (pairs.length !== factors.length) throw new Error("face width factor length mismatch");
  let q = { x: point.x, y: point.y };
  const gain = signedSquare(degree);
  for (let i = 0; i < pairs.length; i += 1) {
    const source = pairs[i].s;
    const end = pairs[i].e;
    const radius = Math.hypot(end.x - source.x, end.y - source.y);
    const distance = Math.hypot(q.x - source.x, q.y - source.y);
    if (!(distance < radius)) continue;
    const window = (Math.cos(Math.PI * distance / radius) + 1) / 2;
    const scale = gain * factors[i] * window;
    q = { x: q.x + (end.x - source.x) * scale, y: q.y + (end.y - source.y) * scale };
  }
  return q;
}
