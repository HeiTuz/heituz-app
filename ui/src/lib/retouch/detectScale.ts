import type { Landmark, Size } from "./detectTypes";

export interface ScaledSize extends Size {
  scale: number;
}

/** Shrinks the long side to `maxEdge` keeping the aspect ratio. Never enlarges. */
export function scaleToMaxEdge(width: number, height: number, maxEdge: number): ScaledSize {
  if (!(width > 0) || !(height > 0)) throw new RangeError(`image size must be positive, got ${width}x${height}`);
  if (!(maxEdge > 0)) throw new RangeError(`maxEdge must be positive, got ${maxEdge}`);
  const longSide = Math.max(width, height);
  if (longSide <= maxEdge) return { width, height, scale: 1 };
  const scale = maxEdge / longSide;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

export function normalizedToPixel(point: Pick<Landmark, "x" | "y">, size: Size): { x: number; y: number } {
  return { x: point.x * size.width, y: point.y * size.height };
}

/** Area-average resampling of a single-channel map. Averages when shrinking and interpolates when enlarging. */
export function resampleMask(src: Float32Array, srcW: number, srcH: number, dstW: number, dstH: number): Float32Array {
  if (srcW === dstW && srcH === dstH) return src.slice();
  const out = new Float32Array(dstW * dstH);
  const xScale = srcW / dstW;
  const yScale = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = y * yScale;
    const sy1 = (y + 1) * yScale;
    for (let x = 0; x < dstW; x++) {
      out[y * dstW + x] = boxAverage(src, srcW, srcH, x * xScale, sy0, (x + 1) * xScale, sy1);
    }
  }
  return out;
}

function boxAverage(src: Float32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): number {
  // Enlarging: the box is narrower than one source pixel, so sample around its center bilinearly instead.
  if (x1 - x0 < 1 || y1 - y0 < 1) return bilinear(src, w, h, (x0 + x1) / 2 - 0.5, (y0 + y1) / 2 - 0.5);
  let sum = 0;
  let weight = 0;
  for (let sy = Math.floor(y0); sy < Math.min(h, Math.ceil(y1)); sy++) {
    const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
    for (let sx = Math.floor(x0); sx < Math.min(w, Math.ceil(x1)); sx++) {
      const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
      sum += src[sy * w + sx] * wx * wy;
      weight += wx * wy;
    }
  }
  return weight > 0 ? sum / weight : 0;
}

function bilinear(src: Float32Array, w: number, h: number, fx: number, fy: number): number {
  const x = Math.min(w - 1, Math.max(0, fx));
  const y = Math.min(h - 1, Math.max(0, fy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const top = src[y0 * w + x0] * (1 - tx) + src[y0 * w + x1] * tx;
  const bottom = src[y1 * w + x0] * (1 - tx) + src[y1 * w + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}
