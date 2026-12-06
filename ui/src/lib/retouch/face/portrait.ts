import type { Landmark } from "../detectTypes";
import type { FaceKey } from "../faceKeys";
import type { Builder } from "./builders";
import type { At, FaceCtx } from "./context";
import type { FeatureRegion, Handle } from "./handle";
import { probability } from "./mask";

/**
 * R11 portrait keys: neckLeft, neckRight, doubleChin, cheekPlump,
 * foreheadPlump, headZoom. Signs: neck + is a wider neck on that side of the person (neckLeft is the photo's right);
 * doubleChin + pulls the skin under the chin up; plump + enlarges the cheeks or forehead; headZoom + is a bigger head.
 * Lengths are face widths (landmark 234 to 454), like every other face builder.
 */

const MIN_SHOULDER_VISIBILITY = 0.5;
const WRIST_REACH = 0.12;
const NECK_HALF_WIDTH = 0.34;
const NECK_MIN_LENGTH = 0.25;
const HEAD_RADIUS = 1.3;
const HEAD_MIN_RADIUS = 0.5;

interface Axis { ux: number; uy: number }
interface Point { x: number; y: number }

/** Unit vector of the eye line (234 to 454) in pixels; "down the face" is (-uy, ux). */
function axisOf(ctx: FaceCtx): Axis {
  const a = ctx.at(ctx.topo.widthEnds[0]);
  const b = ctx.at(ctx.topo.widthEnds[1]);
  const dx = (b.x - a.x) * ctx.W;
  const dy = (b.y - a.y) * ctx.H;
  const length = Math.hypot(dx, dy) || 1;
  return { ux: dx / length, uy: dy / length };
}

/** Point at (du along the face axis, dv down the face) face widths from the origin. */
function offsetPoint(ctx: FaceCtx, origin: At, du: number, dv: number): Point {
  const { ux, uy } = axisOf(ctx);
  const o = ctx.at(origin);
  return {
    x: o.x + (du * ux - dv * uy) * ctx.fw / ctx.W,
    y: o.y + (du * uy + dv * ux) * ctx.fw / ctx.H,
  };
}

/** Oriented rectangle in face widths around a centre, tilted with the face; handle.region clips a handle to it. */
export function rectRegion(ctx: FaceCtx, centre: Point, halfWidth: number, halfHeight: number, feather: number): FeatureRegion {
  const { ux: c, uy: s } = axisOf(ctx);
  return { x: centre.x, y: centre.y, xx: ctx.W * c / ctx.fw, xy: ctx.H * s / ctx.fw, yx: -ctx.W * s / ctx.fw, yy: ctx.H * c / ctx.fw,
    halfWidth, halfHeight, feather };
}

/** Bounding rectangle of landmark indices, in the face frame. */
function ringRegion(ctx: FaceCtx, indices: readonly number[], feather: number): FeatureRegion {
  const { ux, uy } = axisOf(ctx);
  const o = ctx.at(ctx.topo.noseTip);
  const us: number[] = [];
  const vs: number[] = [];
  for (const index of indices) {
    const p = ctx.at(index);
    const px = (p.x - o.x) * ctx.W;
    const py = (p.y - o.y) * ctx.H;
    us.push((px * ux + py * uy) / ctx.fw);
    vs.push((-px * uy + py * ux) / ctx.fw);
  }
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const centre = offsetPoint(ctx, ctx.topo.noseTip, (u0 + u1) / 2, (v0 + v1) / 2);
  return rectRegion(ctx, centre, (u1 - u0) / 2 + 0.005, (v1 - v0) / 2 + 0.005, feather);
}

/** The eyes, brows, nose and mouth, kept still by the volume keys. */
function featureGuards(ctx: FaceCtx): FeatureRegion[] {
  const t = ctx.topo;
  return [t.eyeRing[0], t.eyeRing[1], t.browRing[0], t.browRing[1], t.noseRing, t.lipsOuter].map((ring) => ringRegion(ctx, ring, 0.06));
}

/** Everything from the forehead down to the chin line: neck and chin handles never move the face above it. */
function faceAboveChin(ctx: FaceCtx): FeatureRegion {
  return rectRegion(ctx, offsetPoint(ctx, ctx.topo.chin, 0, -0.55), 0.55, 0.55, 0.04);
}

/** Everything at or below the chin line: head zoom leaves the neck and shoulders where they are. */
function belowChin(ctx: FaceCtx): FeatureRegion {
  return rectRegion(ctx, offsetPoint(ctx, ctx.topo.chin, 0, 1.5), 4, 1.5, 0.15);
}

function wristNear(ctx: FaceCtx, p: Point): boolean {
  return [...ctx.wrists, ctx.pose?.[15], ctx.pose?.[16]].some((w) => {
    return Boolean(w) && ((w as Landmark).visibility ?? 0) > MIN_SHOULDER_VISIBILITY
      && Math.hypot((w as Landmark).x - p.x, (w as Landmark).y - p.y) < WRIST_REACH;
  });
}

/** A skin-pass handle: explicit confidence (0 next to a wrist) because body skin would read as a hand to ctx.move. */
function skinHandle(ctx: FaceCtx, key: FaceKey, handle: Handle, guards: FeatureRegion[]): Handle {
  return { ...handle, group: key, maskKind: "skin", flatRadius: 0.25, protectedRegions: guards, confidence: wristNear(ctx, handle) ? 0 : 1 };
}

function neckEdge(ctx: FaceCtx, side: number, depth: number): number | null {
  if (!ctx.segmentation) return NECK_HALF_WIDTH;
  let last: number | null = null;
  for (let u = 0; u <= 0.6; u += 0.01) {
    const p = offsetPoint(ctx, ctx.topo.chin, side * u, depth);
    const skin = Math.max(probability(ctx.segmentation, 2, p.x, p.y), probability(ctx.segmentation, 3, p.x, p.y));
    if (skin < 0.5) break;
    last = u;
  }
  return last !== null && last >= 0.08 ? last : null;
}

function withGuards(key: FaceKey, handles: Handle[], guards: FeatureRegion[]): Handle[] {
  return handles.map((handle) => ({ ...handle, group: key, protectedRegions: guards }));
}

/** One side of the neck. Needs a visible shoulder under the chin; the handle stays between chin and shoulder. */
function neckSide(ctx: FaceCtx, key: FaceKey, person: "left" | "right", amount: number): Handle[] {
  const shoulder = ctx.pose?.[person === "left" ? 11 : 12];
  if (!shoulder || (shoulder.visibility ?? 0) <= MIN_SHOULDER_VISIBILITY || amount === 0) return [];
  const { ux, uy } = axisOf(ctx);
  const gap = ctx.delta(ctx.topo.chin, shoulder);
  const length = -gap.u * uy + gap.v * ux;
  if (length < NECK_MIN_LENGTH) return [];
  const sx = person === "left" ? 1 : -1;
  const depth = Math.min(0.45 * length, 0.32);
  const edge = neckEdge(ctx, sx, depth);
  if (edge === null) return [];
  const anchor = offsetPoint(ctx, ctx.topo.chin, sx * edge, depth);
  const toShoulder = ctx.delta(anchor, shoulder);
  const R = Math.min(0.28, 0.45 * length, 0.8 * Math.hypot(toShoulder.u, toShoulder.v));
  const step = Math.min(0.06, 0.3 * R) * amount * sx;
  return [skinHandle(ctx, key, ctx.move(anchor, step * ux, step * uy, R), [faceAboveChin(ctx)])];
}

/** Under-chin skin moves up and the sides of the fold move in, below the chin line only. */
function doubleChin(ctx: FaceCtx, amount: number): Handle[] {
  const { ux, uy } = axisOf(ctx);
  const guards = [faceAboveChin(ctx)];
  const up = 0.045 * amount;
  const middle = ctx.move(offsetPoint(ctx, ctx.topo.chin, 0, 0.17), uy * up, -ux * up, 0.2);
  const sides = [-1, 1].map((sx) => {
    const inward = -sx * 0.02 * amount;
    return ctx.move(offsetPoint(ctx, ctx.topo.chin, sx * 0.14, 0.13), inward * ux + uy * 0.02 * amount, inward * uy - ux * 0.02 * amount, 0.14);
  });
  return [middle, ...sides].map((handle) => skinHandle(ctx, "doubleChin", handle, guards));
}

/** Head scales about a point between forehead and chin; the radius stops short of the shoulders. */
function headZoom(ctx: FaceCtx, amount: number): Handle[] {
  const top = ctx.at(ctx.topo.foreheadTop);
  const chin = ctx.at(ctx.topo.chin);
  const centre = { x: top.x + (chin.x - top.x) * 0.6, y: top.y + (chin.y - top.y) * 0.6 };
  const shoulders = [11, 12].map((i) => ctx.pose?.[i]).filter((p): p is Landmark => Boolean(p) && (p?.visibility ?? 0) > MIN_SHOULDER_VISIBILITY);
  const reach = shoulders.map((p) => ctx.delta(centre, p)).map((d) => Math.hypot(d.u, d.v));
  const R = Math.min(HEAD_RADIUS, ...reach.map((r) => 0.85 * r));
  if (R < HEAD_MIN_RADIUS) return [];
  return withGuards("headZoom", [{ ...ctx.grow(centre, 0.1 * amount, R), flatRadius: 0.65, maskKind: "head" }], [belowChin(ctx)]);
}

const neck = (person: "left" | "right", key: FaceKey): Builder => (ctx, input) => neckSide(ctx, key, person, input.left);

export const PORTRAIT_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  neckLeft: neck("left", "neckLeft"),
  neckRight: neck("right", "neckRight"),
  doubleChin: (ctx, input) => doubleChin(ctx, input.left),
  cheekPlump: (ctx, input) => withGuards("cheekPlump", ctx.topo.cheekPlump.map((i) => ctx.grow(i, 0.14 * input.left, 0.17)), featureGuards(ctx)),
  foreheadPlump: (ctx, input) => withGuards("foreheadPlump", [ctx.grow(ctx.mid(ctx.topo.foreheadTop, ctx.topo.betweenBrows), 0.12 * input.left, 0.2)], featureGuards(ctx)),
  headZoom: (ctx, input) => headZoom(ctx, input.left),
};
