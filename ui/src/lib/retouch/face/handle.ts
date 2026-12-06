import { smooth, probability } from "./mask";
import type { SegmentationMasks } from "../detectTypes";

/**
 * One local deformation of the backward map. Content near (x, y) moves by (dx, dy) plus the linear part
 * scale * p + m * p, with p the offset from the centre; all in normalized image coordinates. The influence falls off
 * to zero with a flat rim at the ellipse (rx, ry), which is a circle in pixels.
 */
export interface Handle {
  x: number;
  y: number;
  rx: number;
  ry: number;
  dx: number;
  dy: number;
  /** Isotropic scale: positive enlarges the content around the centre. */
  scale: number;
  confidence: number;
  controlId?: string;
  group?: string;
  maskKind?: "skin" | "head";
  flatRadius?: number;
  skinMask?: SegmentationMasks;
  region?: FeatureRegion;
  coreRegion?: FeatureRegion;
  protectedRegions?: FeatureRegion[];
  /** Row-major 2x2 linear part for anisotropic scale and rotation, already converted to normalized coordinates. */
  m?: readonly [number, number, number, number];
}

const scratch: [number, number] = [0, 0];

export interface FeatureRegion {
  x: number; y: number; xx: number; xy: number; yx: number; yy: number;
  halfWidth: number; halfHeight: number; feather: number;
}

function regionWeight(x: number, y: number, region: FeatureRegion): number {
  const u = Math.abs((x - region.x) * region.xx + (y - region.y) * region.xy) - region.halfWidth;
  const v = Math.abs((x - region.x) * region.yx + (y - region.y) * region.yy) - region.halfHeight;
  return 1 - smooth(Math.hypot(Math.max(0, u), Math.max(0, v)) / region.feather);
}

function influence(x: number, y: number, handle: Handle): number {
  const distance = Math.hypot((x - handle.x) / handle.rx, (y - handle.y) / handle.ry);
  if (distance >= 1) return 0;
  const region = handle.region;
  const local = region ? regionWeight(x, y, region) : 1;
  const protectedWeight = handle.protectedRegions?.reduce((weight, item) => Math.max(weight, regionWeight(x, y, item)), 0) ?? 0;
  const skin = handle.skinMask ? smooth((probability(handle.skinMask, 3, x, y) - probability(handle.skinMask, 1, x, y) - 0.05) / 0.5) : 1;
  const core = handle.flatRadius ?? 0;
  const coreProtection = handle.coreRegion ? 1 - regionWeight(x, y, handle.coreRegion) : 1;
  return (1 - smooth((distance - core) / (1 - core))) * handle.confidence * local * (1 - protectedWeight * coreProtection) * skin;
}

/** Source position for one output position under one handle. The returned pair is shared and valid until the next call. */
export function shiftHandle(x: number, y: number, handle: Handle): [number, number] {
  scratch[0] = x;
  scratch[1] = y;
  const px = x - handle.x;
  const py = y - handle.y;
  const ox = px / handle.rx;
  const oy = py / handle.ry;
  if (ox >= 1 || ox <= -1 || oy >= 1 || oy <= -1) return scratch;
  const distance = Math.sqrt(ox * ox + oy * oy);
  if (distance >= 1) return scratch;
  const strength = influence(x, y, handle);
  let mx = handle.dx + px * handle.scale;
  let my = handle.dy + py * handle.scale;
  if (handle.m) {
    mx += handle.m[0] * px + handle.m[1] * py;
    my += handle.m[2] * px + handle.m[3] * py;
  }
  scratch[0] = x - mx * strength;
  scratch[1] = y - my * strength;
  return scratch;
}

/** Rim-flat radial falloff has zero derivative at the ring; a lone translation handle moves less than 0.45 radius. */
export function warpHandle(x: number, y: number, handle: Handle): [number, number] {
  const [sx, sy] = shiftHandle(x, y, handle);
  return [sx, sy];
}

export function composeHandles(x: number, y: number, handles: readonly Handle[]): [number, number] {
  let sx = x;
  let sy = y;
  for (let i = 0; i < handles.length;) {
    const group = handles[i].group;
    if (group === undefined) {
      const out = shiftHandle(sx, sy, handles[i++]);
      sx = out[0]; sy = out[1];
      continue;
    }
    let dx = 0, dy = 0, weight = 0;
    do {
      const handle = handles[i];
      const out = shiftHandle(sx, sy, handle);
      dx += out[0] - sx; dy += out[1] - sy;
      weight += influence(sx, sy, handle);
      i += 1;
    } while (group !== undefined && handles[i]?.group === group);
    const divisor = group === undefined ? 1 : Math.max(1, weight);
    sx += dx / divisor; sy += dy / divisor;
  }
  return [sx, sy];
}
