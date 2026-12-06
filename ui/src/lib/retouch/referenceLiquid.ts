export interface Vec2 {
  x: number;
  y: number;
}

export function cosineWindow(r: number, R: number): number {
  if (R === 0) throw new RangeError("cosineWindow radius must not be 0");
  return 0.5 * (Math.cos(Math.PI * r / R) + 1);
}

export function liquidRadius(src: Vec2, dst: Vec2, invAspect: number): number {
  return Math.hypot((dst.x - src.x) * invAspect, (dst.y - src.y) * invAspect);
}

export function liquidSmoothCoord(point: Vec2): number {
  const fade = Math.min(2.49 - Math.abs(4.98 * (point.x - 0.5)), 2.49 - Math.abs(4.98 * (point.y - 0.5)));
  return Math.min(1, Math.max(0, fade));
}

export function bodyLiquidAtPoint(point: Vec2, src: Vec2, dst: Vec2, deg: number, invAspect: number, scale: number): Vec2 {
  const R = liquidRadius(src, dst, invAspect);
  const r = Math.hypot((point.x - src.x) * invAspect, (point.y - src.y) * invAspect);
  if (!(r < R)) return { x: 0, y: 0 };
  const w = cosineWindow(r, R);
  const gain = deg * w * scale * scale;
  return { x: (dst.x - src.x) * gain, y: (dst.y - src.y) * gain };
}

export function bodyLiquidSample(point: Vec2, src: Vec2, dst: Vec2, deg: number, invAspect: number, scale: number): Vec2 {
  const offset = bodyLiquidAtPoint(point, src, dst, deg, invAspect, scale);
  const edge = liquidSmoothCoord(point);
  return { x: point.x - offset.x * edge, y: point.y - offset.y * edge };
}

export function bodyLiquidSamplePoints(
  point: Vec2,
  src: readonly Vec2[],
  dst: readonly Vec2[],
  degrees: readonly number[],
  invAspect: number,
  scale: number,
): Vec2 {
  if (src.length !== dst.length || src.length !== degrees.length) throw new Error("body liquid point length mismatch");
  if (src.length > 6) throw new Error("body liquid accepts at most 6 points");
  let ox = 0;
  let oy = 0;
  for (let i = 0; i < src.length; i += 1) {
    const offset = bodyLiquidAtPoint(point, src[i], dst[i], degrees[i], invAspect, scale);
    ox += offset.x;
    oy += offset.y;
  }
  const edge = liquidSmoothCoord(point);
  return { x: point.x - ox * edge, y: point.y - oy * edge };
}

export function bodySelfRefreshLiquidSample(
  point: Vec2,
  src: readonly Vec2[],
  dst: readonly Vec2[],
  degrees: readonly number[],
  invAspect: number,
  scale: number,
  zoom: number,
): Vec2 {
  if (src.length !== dst.length || src.length !== degrees.length) throw new Error("body self refresh point length mismatch");
  if (src.length > 25) throw new Error("body self refresh accepts at most 25 points");
  let sample = { x: point.x, y: point.y };
  const scale2 = scale * scale;
  for (let i = 0; i < src.length; i += 1) {
    const diffX = dst[i].x - src[i].x;
    const diffY = dst[i].y - src[i].y;
    const threshold = (diffX * invAspect) ** 2 + diffY ** 2;
    const curX = (sample.x - src[i].x) * invAspect;
    const curY = sample.y - src[i].y;
    const current = curX * curX + curY * curY;
    if (!(threshold > current)) continue;
    const ratio = Math.sqrt(current / threshold);
    const factor = (Math.cos(ratio * Math.PI) + 1) * 0.5;
    const gain = degrees[i] * factor * scale2 * liquidSmoothCoord(sample) * zoom;
    sample = { x: sample.x - diffX * gain, y: sample.y - diffY * gain };
  }
  return sample;
}

export function bodyLiquidOffset(
  src: Vec2,
  dst: Vec2,
  deg: number,
  R: number,
  scale: number,
): Vec2 {
  const r = Math.hypot(dst.x - src.x, dst.y - src.y);
  if (!(r < R)) return { x: 0, y: 0 };
  const w = cosineWindow(r, R);
  return { x: (dst.x - src.x) * deg * w * scale * scale, y: (dst.y - src.y) * deg * w * scale * scale };
}

export function bodyMultipleDegreeLiquidOffset(
  src: Vec2,
  dst: Vec2,
  size: number,
  r: number,
  R: number,
  deg: number,
): Vec2 {
  const w = cosineWindow(r, R);
  const gain = deg * Math.abs(deg);
  return { x: (dst.x - src.x) * size * w * gain, y: (dst.y - src.y) * size * w * gain };
}

export function protectedOffset(offset: Vec2, maskR: number): Vec2 {
  const protection = 1 - maskR;
  return { x: offset.x * protection, y: offset.y * protection };
}

function edgeFade(value: number, factor: number): number {
  return Math.min(1, Math.max(0, factor * 0.5 - Math.abs(factor * (value - 0.5))));
}

export function bodyMultipleDegreeLiquidSample(args: {
  point: Vec2;
  src: readonly Vec2[];
  dst: readonly Vec2[];
  sizes: readonly number[];
  degrees: readonly number[];
  invAspect: number;
  zoom: number;
  protectX?: boolean;
  protectY?: boolean;
  edgeSuppression?: number;
  maskR?: number;
}): Vec2 {
  const { point, src, dst, sizes, degrees, invAspect, zoom } = args;
  if (src.length !== dst.length || src.length !== sizes.length || src.length !== degrees.length) {
    throw new Error("body multiple liquid point length mismatch");
  }
  if (src.length > 25) throw new Error("body multiple liquid accepts at most 25 points");
  let sample = { x: point.x, y: point.y };
  const mask = args.maskR ?? 0;
  for (let i = 0; i < src.length; i += 1) {
    const diffX = dst[i].x - src[i].x;
    const diffY = dst[i].y - src[i].y;
    const threshold = (diffX * invAspect) ** 2 + diffY ** 2;
    const curX = (sample.x - src[i].x) * invAspect;
    const curY = sample.y - src[i].y;
    const current = curX * curX + curY * curY;
    if (!(threshold > current)) continue;
    const ratio = Math.sqrt(current / threshold);
    const factor = (Math.cos(ratio * Math.PI) + 1) * 0.5;
    const degree = degrees[i];
    const signed = degree < 0 ? degree * -degree : degree * degree;
    let ox = diffX * sizes[i] * factor * signed;
    let oy = diffY * sizes[i] * factor * signed;
    if (args.protectX) {
      const fade = edgeFade(sample.x, args.edgeSuppression ?? 0);
      ox *= fade;
      oy *= fade;
    }
    if (args.protectY) {
      const fade = edgeFade(sample.y, args.edgeSuppression ?? 0);
      ox *= fade;
      oy *= fade;
    }
    ox *= 1 - mask;
    oy *= 1 - mask;
    sample = { x: sample.x - ox * zoom, y: sample.y - oy * zoom };
  }
  return sample;
}
