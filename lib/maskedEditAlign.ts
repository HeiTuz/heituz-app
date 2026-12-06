/**
 * Does a provider's edited picture line up with the picture that was sent?
 *
 * A lane may answer with a different shape (a ratio it does not offer, a crop). The blend of a selection edit puts the result
 * on the source through the soft mask, so a result that sits a few pixels off would carry its own edges into the kept area.
 * This compares edge structure (a Sobel map of the grey picture) between the source and the result over the area the mask
 * keeps, at 256 px, for the three ways a result can be placed, and reports the best one with how well it matched. It never
 * changes the picture: `doubtful` is for the person to see.
 */
import sharp, { type Sharp } from "sharp";
import { containGeometry, MASKED_EDIT_MAX_PIXELS, type MaskedEditMapping } from "./maskedEditComposite.js";

export const ALIGN_LONG_SIDE = 256;
/** A result whose ratio is within this share of the source's is simply stretched; no search. */
export const ALIGN_RATIO_TOLERANCE = 0.005;
/** Below this correlation the kept area does not look the same in the result. Starting value, to be tuned on real results. */
export const ALIGN_DOUBTFUL_BELOW = 0.5;
const ERODE_PIXELS = 2;
const MIN_COMPARED_PIXELS = 64;

export interface MaskedEditAlignment {
  readonly mapping: MaskedEditMapping;
  /** Correlation of the edge maps on the kept area, -1..1; null when there was nothing to compare (a flat picture, nothing kept). */
  readonly score: number | null;
  readonly doubtful: boolean;
  /** The result's ratio differed from the source's, so the three placements were tried. */
  readonly searched: boolean;
}

interface Gray { readonly data: Float32Array; readonly valid: Uint8Array }

async function grayOf(pipeline: Sharp): Promise<Float32Array> {
  const { data, info } = await pipeline.removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(info.width * info.height);
  for (let i = 0; i < out.length; i += 1) out[i] = data[i * info.channels]!;
  return out;
}

function decode(input: Buffer): Sharp {
  return sharp(input, { limitInputPixels: MASKED_EDIT_MAX_PIXELS });
}

/** The result placed in a w x h frame the way `mapping` says, with the pixels that really come from it marked valid. */
async function placed(result: Buffer, size: { width: number; height: number }, mapping: MaskedEditMapping): Promise<Gray> {
  const { width, height } = size, valid = new Uint8Array(width * height).fill(1);
  if (mapping === "fill") return { data: await grayOf(decode(result).resize(width, height, { fit: "fill" })), valid };
  if (mapping === "cover") return { data: await grayOf(decode(result).resize(width, height, { fit: "cover" })), valid };
  const meta = await decode(result).metadata();
  const g = containGeometry({ width: meta.width ?? width, height: meta.height ?? height }, size);
  const inner = await grayOf(decode(result).resize(g.width, g.height, { fit: "fill" })), data = new Float32Array(width * height);
  valid.fill(0);
  for (let y = 0; y < g.height; y += 1) for (let x = 0; x < g.width; x += 1) {
    data[(y + g.top) * width + x + g.left] = inner[y * g.width + x]!; valid[(y + g.top) * width + x + g.left] = 1;
  }
  return { data, valid };
}

function sobel(gray: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height), at = (x: number, y: number) => gray[y * width + x]!;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      out[y * width + x] = Math.hypot(gx, gy);
    }
  }
  return out;
}

/** Pixels that are fully kept and at least `ERODE_PIXELS` away from anything that is not. */
function keptArea(alpha: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = ERODE_PIXELS; y < height - ERODE_PIXELS; y += 1) {
    for (let x = ERODE_PIXELS; x < width - ERODE_PIXELS; x += 1) {
      let all = 1;
      for (let j = -ERODE_PIXELS; j <= ERODE_PIXELS && all; j += 1) for (let i = -ERODE_PIXELS; i <= ERODE_PIXELS; i += 1) if (alpha[(y + j) * width + x + i]! < 250) { all = 0; break; }
      out[y * width + x] = all;
    }
  }
  return out;
}

function correlation(a: Float32Array, b: Float32Array, use: (i: number) => boolean): number | null {
  let n = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i += 1) if (use(i)) { n += 1; sa += a[i]!; sb += b[i]!; }
  if (n < MIN_COMPARED_PIXELS) return null;
  const ma = sa / n, mb = sb / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) if (use(i)) { const da = a[i]! - ma, db = b[i]! - mb; cov += da * db; va += da * da; vb += db * db; }
  return va < 1e-6 || vb < 1e-6 ? null : cov / Math.sqrt(va * vb);
}

export async function alignResult(input: { source: Buffer; result: Buffer; keepMask: Buffer }): Promise<MaskedEditAlignment> {
  const [sourceMeta, resultMeta] = await Promise.all([decode(input.source).metadata(), decode(input.result).metadata()]);
  if (!sourceMeta.width || !sourceMeta.height || !resultMeta.width || !resultMeta.height) throw new Error("masked edit alignment: dimensions are unavailable");
  const k = Math.min(1, ALIGN_LONG_SIDE / Math.max(sourceMeta.width, sourceMeta.height));
  const size = { width: Math.max(8, Math.round(sourceMeta.width * k)), height: Math.max(8, Math.round(sourceMeta.height * k)) };
  const sourceEdges = sobel(await grayOf(decode(input.source).resize(size.width, size.height, { fit: "fill" })), size.width, size.height);
  const alpha = await decode(input.keepMask).resize(size.width, size.height, { fit: "fill" }).ensureAlpha().extractChannel("alpha").raw().toBuffer();
  const kept = keptArea(alpha, size.width, size.height);
  const searched = Math.abs(resultMeta.width / resultMeta.height - sourceMeta.width / sourceMeta.height) / (sourceMeta.width / sourceMeta.height) > ALIGN_RATIO_TOLERANCE;
  const mappings: MaskedEditMapping[] = searched ? ["fill", "cover", "contain"] : ["fill"];
  let best: { mapping: MaskedEditMapping; score: number | null } = { mapping: "fill", score: null };
  for (const mapping of mappings) {
    const candidate = await placed(input.result, size, mapping);
    const score = correlation(sourceEdges, sobel(candidate.data, size.width, size.height), (i) => kept[i] === 1 && candidate.valid[i] === 1);
    if (score !== null && (best.score === null || score > best.score)) best = { mapping, score };
  }
  return { mapping: best.mapping, score: best.score === null ? null : Math.round(best.score * 1000) / 1000, searched,
    doubtful: best.score === null || best.score < ALIGN_DOUBTFUL_BELOW };
}
