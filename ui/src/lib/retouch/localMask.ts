/**
 * Pure local-adjustment mask data and rasteriser (brush / linear / radial).
 *
 * Coordinates: every point, handle, centre and radius is normalised to the image (x by width,
 * y by height, 0..1). Brush `size` is the stamp diameter as a fraction of the SHORTER image
 * side, so a brush stays round on non-square images. Radial radiusX/radiusY are fractions of
 * width/height. `feather` is 0..100 (0 = hard edge); `invert` flips the finished mask last.
 */

export interface MaskPoint { x: number; y: number }

export interface MaskStroke {
  points: MaskPoint[];
  /** Diameter, fraction of min(width, height). */
  size: number;
  /** 0 = soft falloff from the centre, 1 = hard edge. */
  hardness: number;
  /** Per-stroke alpha 0..1. Erasing subtracts from accumulated coverage. */
  opacity: number;
  mode?: "paint" | "erase";
}

interface MaskCommon { feather: number; invert: boolean }
import { createSemanticMask, decodeSemanticData, semanticDigest, semanticField, type SemanticData, type SemanticPresence, type SemanticTarget, type WarpField } from "./semanticMask";

export type { SemanticData, SemanticPresence, SemanticTarget, WarpField } from "./semanticMask";
export { semanticHasData } from "./semanticMask";

export interface BrushMask extends MaskCommon { type: "brush"; strokes: MaskStroke[] }
export interface LinearMask extends MaskCommon { type: "linear"; from: MaskPoint; to: MaskPoint }
export interface RadialMask extends MaskCommon { type: "radial"; center: MaskPoint; radiusX: number; radiusY: number }
export interface SemanticMask extends MaskCommon { type: "semantic"; target: SemanticTarget; presence: SemanticPresence; data: SemanticData; digest: string }
export type LocalMask = BrushMask | LinearMask | RadialMask | SemanticMask;
export type LocalMaskKind = LocalMask["type"];

/** Brush feather blur sigma at feather=100, as a fraction of the shorter image side. */
const MAX_FEATHER_SIGMA = 0.05;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

export function createLocalMask(kind: LocalMaskKind = "brush"): LocalMask {
  const common = { feather: kind === "brush" ? 0 : kind === "linear" ? 100 : 50, invert: false };
  if (kind === "linear") return { type: kind, from: { x: 0.5, y: 0.3 }, to: { x: 0.5, y: 0.7 }, ...common };
  if (kind === "radial") return { type: kind, center: { x: 0.5, y: 0.5 }, radiusX: 0.25, radiusY: 0.25, ...common };
  if (kind === "semantic") return createSemanticMask("person");
  return { type: "brush", strokes: [], ...common };
}

function point(v: unknown, fallback: MaskPoint): MaskPoint {
  const o = (v ?? {}) as Record<string, unknown>;
  return { x: clamp(num(o.x, fallback.x), 0, 1), y: clamp(num(o.y, fallback.y), 0, 1) };
}

function stroke(v: unknown): MaskStroke | null {
  const o = (v ?? {}) as Record<string, unknown>;
  if (!Array.isArray(o.points) || !o.points.length) return null;
  return {
    points: o.points.map((p) => point(p, { x: 0, y: 0 })),
    size: clamp(num(o.size, 0.05), 0.001, 2),
    hardness: clamp(num(o.hardness, 0.5), 0, 1),
    opacity: clamp(num(o.opacity, 1), 0, 1),
    ...(o.mode === "erase" ? { mode: "erase" as const } : {}),
  };
}

/** Validates untrusted data (saved state, IPC); clamps numbers, returns null for an unknown kind. */
export function normalizeLocalMask(input: unknown): LocalMask | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const common = { feather: clamp(num(o.feather, 0), 0, 100), invert: o.invert === true };
  if (o.type === "brush") {
    const strokes = Array.isArray(o.strokes) ? o.strokes.map(stroke).filter((s): s is MaskStroke => s !== null) : [];
    return { type: "brush", strokes, ...common };
  }
  if (o.type === "linear") {
    const d = createLocalMask("linear") as LinearMask;
    return { type: "linear", from: point(o.from, d.from), to: point(o.to, d.to), ...common };
  }
  if (o.type === "radial") {
    const d = createLocalMask("radial") as RadialMask;
    return {
      type: "radial", center: point(o.center, d.center),
      radiusX: clamp(num(o.radiusX, d.radiusX), 0, 2), radiusY: clamp(num(o.radiusY, d.radiusY), 0, 2), ...common,
    };
  }
  if (o.type === "semantic") {
    const target = o.target === "background" ? "background" : o.target === "person" ? "person" : typeof o.target === "string" && /^person-\d+$/.test(o.target) ? o.target as SemanticTarget : null;
    if (!target) return null;
    const data = typeof o.data === "string" && decodeSemanticData(o.data) ? o.data : "";
    const presence = o.presence === "none" ? "none" : o.presence === "uncertain" ? "uncertain" : "person";
    return { type: "semantic", target, presence, feather: common.feather, invert: common.invert, data, digest: semanticDigest(data) };
  }
  return null;
}

/** Returns a brush mask without its last stroke; other kinds (or empty brushes) are returned unchanged. */
export function undoMaskStroke(mask: LocalMask): LocalMask {
  if (mask.type !== "brush" || !mask.strokes.length) return mask;
  return { ...mask, strokes: mask.strokes.slice(0, -1) };
}

function falloff(d: number, hardness: number): number {
  if (d >= 1) return 0;
  if (d <= hardness) return 1;
  const t = (d - hardness) / (1 - hardness);
  return 1 - t * t * (3 - 2 * t);
}

function stampInto(buf: Float32Array, bw: number, bh: number, ox: number, oy: number, cx: number, cy: number, r: number, hardness: number) {
  const x0 = Math.max(0, Math.floor(cx - r - ox)), x1 = Math.min(bw - 1, Math.ceil(cx + r - ox));
  const y0 = Math.max(0, Math.floor(cy - r - oy)), y1 = Math.min(bh - 1, Math.ceil(cy + r - oy));
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
    const v = falloff(Math.hypot(x + ox + 0.5 - cx, y + oy + 0.5 - cy) / r, hardness);
    const i = y * bw + x;
    if (v > buf[i]) buf[i] = v;
  }
}

/** One stroke = stamps along its polyline (max inside the stroke, so it never builds up on itself). */
function strokeCoverage(s: MaskStroke, width: number, height: number): { buf: Float32Array; x: number; y: number; w: number; h: number } | null {
  const r = Math.max(0.5, s.size * Math.min(width, height) / 2);
  const pts = s.points.map((p) => ({ x: p.x * width, y: p.y * height }));
  const x = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.x)) - r)), y = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.y)) - r));
  const x2 = Math.min(width, Math.ceil(Math.max(...pts.map((p) => p.x)) + r)), y2 = Math.min(height, Math.ceil(Math.max(...pts.map((p) => p.y)) + r));
  const w = x2 - x, h = y2 - y;
  if (w <= 0 || h <= 0) return null;
  const buf = new Float32Array(w * h);
  const hardness = Math.min(s.hardness, 0.999);
  stampInto(buf, w, h, x, y, pts[0].x, pts[0].y, r, hardness);
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1], b = pts[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, r * 0.25)));
    for (let k = 1; k <= steps; k += 1) stampInto(buf, w, h, x, y, a.x + (b.x - a.x) * k / steps, a.y + (b.y - a.y) * k / steps, r, hardness);
  }
  return { buf, x, y, w, h };
}

function rasterBrush(mask: BrushMask, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (const s of mask.strokes) {
    if (!s.points.length) continue;
    const c = strokeCoverage(s, width, height);
    if (!c) continue;
    for (let yy = 0; yy < c.h; yy += 1) for (let xx = 0; xx < c.w; xx += 1) {
      const a = c.buf[yy * c.w + xx] * s.opacity;
      if (a <= 0) continue;
      const i = (yy + c.y) * width + xx + c.x;
      out[i] = s.mode === "erase" ? out[i] * (1 - a) : out[i] + a * (1 - out[i]);
    }
  }
  return out;
}

function gaussianKernel(sigma: number): Float32Array {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) { k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + radius]; }
  for (let i = 0; i < k.length; i += 1) k[i] /= sum;
  return k;
}

/** Separable gaussian blur with edge clamping (O(n * radius) instead of O(n * radius^2)). */
function blur(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const k = gaussianKernel(sigma), r = (k.length - 1) / 2;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    let acc = 0;
    for (let j = -r; j <= r; j += 1) acc += src[y * width + clamp(x + j, 0, width - 1)] * k[j + r];
    tmp[y * width + x] = acc;
  }
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    let acc = 0;
    for (let j = -r; j <= r; j += 1) acc += tmp[clamp(y + j, 0, height - 1) * width + x] * k[j + r];
    out[y * width + x] = acc;
  }
  return out;
}

/** from = 0, to = 1, centre = 0.5. feather 0 steps at the centre; feather 100 ramps over the whole handle span. */
function rasterLinear(mask: LinearMask, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  const fx = mask.from.x * width, fy = mask.from.y * height;
  const dx = mask.to.x * width - fx, dy = mask.to.y * height - fy;
  const len2 = dx * dx + dy * dy;
  const w = mask.feather / 100;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const t = len2 === 0 ? 0.5 : ((x + 0.5 - fx) * dx + (y + 0.5 - fy) * dy) / len2;
    out[y * width + x] = w === 0 ? (len2 === 0 ? 0.5 : t < 0.5 ? 0 : 1) : clamp((t - 0.5) / w + 0.5, 0, 1);
  }
  return out;
}

/** Centre = 1, outside the ellipse = 0. feather 100 falls off from centre to rim; feather 0 is a hard rim. */
function rasterRadial(mask: RadialMask, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  const rx = mask.radiusX * width, ry = mask.radiusY * height;
  if (rx <= 0 || ry <= 0) return out;
  const cx = mask.center.x * width, cy = mask.center.y * height;
  const inner = 1 - mask.feather / 100;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const d = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
    out[y * width + x] = d > 1 ? 0 : d <= inner ? 1 : 1 - (d - inner) / (1 - inner);
  }
  return out;
}

/** Grayscale mask, row-major width*height, 0..255. Invert is applied last, after feather. */
export function rasterizeLocalMask(mask: LocalMask, width: number, height: number, warp?: WarpField | null): Uint8Array {
  const w = Math.max(0, Math.floor(width)), h = Math.max(0, Math.floor(height));
  const bytes = new Uint8Array(w * h);
  if (!bytes.length) return bytes;
  let field: Float32Array;
  let featherBlur = 0;
  if (mask.type === "brush") {
    field = rasterBrush(mask, w, h);
    featherBlur = mask.feather;
  } else if (mask.type === "semantic") {
    field = semanticField(mask.target, mask.data, w, h, warp, mask.presence);
    if (decodeSemanticData(mask.data)) featherBlur = mask.feather;
  } else field = mask.type === "linear" ? rasterLinear(mask, w, h) : rasterRadial(mask, w, h);
  const sigma = featherBlur / 100 * MAX_FEATHER_SIGMA * Math.min(w, h);
  if (sigma >= 0.3 && (mask.type !== "brush" || mask.strokes.length)) field = blur(field, w, h, sigma);
  for (let i = 0; i < bytes.length; i += 1) {
    const v = clamp(field[i], 0, 1);
    bytes[i] = Math.round((mask.invert ? 1 - v : v) * 255);
  }
  return bytes;
}
