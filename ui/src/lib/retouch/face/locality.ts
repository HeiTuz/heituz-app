import type { FaceKey } from "../faceKeys";
import type { SegmentationMasks } from "../detectTypes";
import type { FaceCtx } from "./context";
import type { Handle } from "./handle";
import type { FaceTopology } from "./topology";

const featuresOf = (t: FaceTopology) => [t.browRing[0], t.browRing[1], t.eyeRing[0], t.eyeRing[1], t.noseRing, t.lipsOuter];
const MOUTH_KEYS = new Set(["mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "lipMShape", "mouthTilt", "upperLip", "lowerLip", "smile"]);

function rings(key: FaceKey, t: FaceTopology): readonly (readonly number[])[] {
  if (key.startsWith("brow")) return [t.browRing[0], t.browRing[1]];
  if (key.startsWith("eye") && key !== "eyeLevel" && key !== "eyeBalance") return [t.eyeRing[0], t.eyeRing[1]];
  if (key.startsWith("nose")) return [t.noseRing];
  return MOUTH_KEYS.has(key) ? [t.lipsOuter] : [];
}

function frame(ctx: FaceCtx) {
  const t = ctx.topo;
  const a = ctx.mid(t.eyeOuter[0], t.eyeInner[0]), b = ctx.mid(t.eyeOuter[1], t.eyeInner[1]);
  const dx = (b.x - a.x) * ctx.W, dy = (b.y - a.y) * ctx.H;
  const length = Math.hypot(dx, dy);
  return length > 0.001 ? { c: dx / length, s: dy / length } : { c: 1, s: 0 };
}

function regionOf(ctx: FaceCtx, indices: readonly number[], c: number, s: number, feather = 0.14): NonNullable<Handle["region"]> {
  const points = indices.map(index => ctx.at(index));
  const u = points.map(p => p.x * ctx.W * c + p.y * ctx.H * s);
  const v = points.map(p => -p.x * ctx.W * s + p.y * ctx.H * c);
  const left = Math.min(...u), right = Math.max(...u), top = Math.min(...v), bottom = Math.max(...v);
  const cu = (left + right) / 2, cv = (top + bottom) / 2;
  return { x: (cu * c - cv * s) / ctx.W, y: (cu * s + cv * c) / ctx.H,
    xx: ctx.W * c / ctx.fw, xy: ctx.H * s / ctx.fw, yx: -ctx.W * s / ctx.fw, yy: ctx.H * c / ctx.fw,
    halfWidth: (right - left) / (2 * ctx.fw) + 0.005, halfHeight: (bottom - top) / (2 * ctx.fw) + 0.005, feather };
}

function rotateMatrix(m: NonNullable<Handle["m"]>, ctx: FaceCtx, c: number, s: number): NonNullable<Handle["m"]> {
  const [a, b, d, e] = [m[0], m[1] * ctx.W / ctx.H, m[2] * ctx.H / ctx.W, m[3]];
  return [c * c * a - c * s * (b + d) + s * s * e,
    (c * s * (a - e) + c * c * b - s * s * d) * ctx.H / ctx.W,
    (c * s * (a - e) + c * c * d - s * s * b) * ctx.W / ctx.H,
    s * s * a + c * s * (b + d) + c * c * e];
}

export function protectFacialFeatures(handles: Handle[], ctx: FaceCtx): Handle[] {
  const { c, s } = frame(ctx);
  const protectedRegions = featuresOf(ctx.topo).map(indices => regionOf(ctx, indices, c, s, 0.06));
  return handles.map(handle => ({ ...handle, protectedRegions }));
}

export function localizeFeature(key: FaceKey, handles: Handle[], ctx: FaceCtx, mask: SegmentationMasks | null): Handle[] {
  const groups = rings(key, ctx.topo);
  if (!groups.length) return handles;
  const { c, s } = frame(ctx);
  const regions = groups.map(indices => regionOf(ctx, indices, c, s));
  const protectedRegions = featuresOf(ctx.topo).filter(indices => !groups.includes(indices)).map(indices => regionOf(ctx, indices, c, s, 0.06));
  return handles.map(handle => {
    const region = regions.reduce((nearest, item) => Math.hypot((item.x - handle.x) * ctx.W, (item.y - handle.y) * ctx.H)
      < Math.hypot((nearest.x - handle.x) * ctx.W, (nearest.y - handle.y) * ctx.H) ? item : nearest);
    return { ...handle, group: key, region, protectedRegions, ...(mask ? { skinMask: mask } : {}),
      dx: (handle.dx * ctx.W * c - handle.dy * ctx.H * s) / ctx.W,
      dy: (handle.dx * ctx.W * s + handle.dy * ctx.H * c) / ctx.H,
      ...(handle.m ? { m: rotateMatrix(handle.m, ctx, c, s) } : {}) };
  });
}
