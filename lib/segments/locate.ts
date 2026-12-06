/**
 * Finds where a segment cut-out sits inside the image that was sent to the segmentation service.
 *
 * The service returns each segment as a small RGBA PNG without telling where it was cut from. The server knows the exact
 * frame it sent (the 1024 px JPEG, decoded), so the crop is searched in that frame. Two paths, both pure and in memory:
 *
 *  - exact: a few distinctive opaque pixels (anchors) are compared byte for byte at every position, the survivors are
 *    checked on every opaque pixel. A single verified position is the answer.
 *  - approx: a quarter-size grayscale search ranks positions, the best few are refined at full size with a trimmed
 *    error, and the answer must clearly beat every other distinct position.
 *
 * The transparent part of the crop is never read (its colours are not guaranteed), and a minority of changed opaque
 * pixels is tolerated. A crop that cannot be placed uniquely is reported as such instead of being guessed.
 */

/** Raw RGB (3 channels) of the frame that was sent. */
export interface LocateFrame { readonly width: number; readonly height: number; readonly data: Uint8Array }
/** Raw RGBA (4 channels) of one segment. */
export interface LocateCrop { readonly width: number; readonly height: number; readonly data: Uint8Array }
export interface SegmentPlace { x: number; y: number; method: "exact" | "approx"; score: number }
export type LocateFailure = "too-large" | "empty" | "ambiguous" | "no-match";
export type LocateResult = { readonly ok: true; readonly place: SegmentPlace } | { readonly ok: false; readonly reason: LocateFailure };
export interface LocateOptions {
  /** Called between slices of work so the event loop can run. Defaults to a setImmediate turn. */
  readonly yieldToLoop?: () => Promise<void>;
}

// Starting values. Checked on synthetic images in the tests and by hand on a few real segments; they are meant to be tuned once more real
// results exist (the design's calibration step), which is why they are named and kept together.
export const LOCATE_TUNING = {
  opaqueAlpha: 128,
  anchorAlpha: 250,
  anchorGrid: 4,
  minAnchors: 8,
  /** Of N anchors at most floor(N / 8) may differ at a candidate position. */
  anchorMissDivisor: 8,
  maxExactCandidates: 64,
  exactChannelTolerance: 2,
  exactMinInlier: 0.9,
  exactAmbiguousMargin: 0.2,
  approxMaxFactor: 4,
  approxTopCandidates: 5,
  approxTrim: 0.7,
  approxInlierTolerance: 16,
  approxMinInlier: 0.6,
  /** The second best distinct position is a rival when its error is under this many times the best one's (plus a small floor). */
  approxRivalRatio: 1.5,
  approxRivalFloor: 0.05,
  distinctDistance: 3,
  rowsPerYield: 32,
} as const;
const T = LOCATE_TUNING;

const defaultYield = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
const luma = (data: Uint8Array, offset: number): number => (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;

interface Opaque { readonly count: number; readonly pixels: Int32Array }
function opaquePixels(crop: LocateCrop): Opaque {
  const pixels: number[] = [];
  for (let p = 0, n = crop.width * crop.height; p < n; p += 1) if (crop.data[p * 4 + 3]! >= T.opaqueAlpha) pixels.push(p);
  return { count: pixels.length, pixels: Int32Array.from(pixels) };
}

/** One strongly varying fully opaque pixel per cell of a coarse grid: flat spots match everywhere and prove nothing. */
function pickAnchors(crop: LocateCrop): Int32Array {
  const { width: w, height: h, data } = crop, g = T.anchorGrid, picked: number[] = [];
  const best = new Float64Array(g * g).fill(-1), at = new Int32Array(g * g).fill(-1);
  for (let y = 0; y < h - 1; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const p = y * w + x;
      if (data[p * 4 + 3]! < T.anchorAlpha || data[(p + 1) * 4 + 3]! < T.anchorAlpha || data[(p + w) * 4 + 3]! < T.anchorAlpha) continue;
      const here = luma(data, p * 4), grad = Math.abs(here - luma(data, (p + 1) * 4)) + Math.abs(here - luma(data, (p + w) * 4));
      const cell = Math.min(g - 1, Math.floor((y * g) / h)) * g + Math.min(g - 1, Math.floor((x * g) / w));
      if (grad > best[cell]!) { best[cell] = grad; at[cell] = p; }
    }
  }
  for (let cell = 0; cell < g * g; cell += 1) if (best[cell]! > 0) picked.push(at[cell]!);
  return Int32Array.from(picked);
}

interface Verified { x: number; y: number; inlier: number; equal: number }

/** Share of opaque pixels that match at (x, y); stops early once a pass is out of reach. */
function verifyExact(frame: LocateFrame, crop: LocateCrop, opaque: Opaque, x: number, y: number): Verified | null {
  const maxBad = Math.floor(opaque.count * (1 - T.exactMinInlier));
  let bad = 0, equal = 0;
  for (let k = 0; k < opaque.count; k += 1) {
    const p = opaque.pixels[k]!, cy = Math.floor(p / crop.width), cx = p - cy * crop.width;
    const f = ((y + cy) * frame.width + x + cx) * 3, c = p * 4;
    const d0 = Math.abs(frame.data[f]! - crop.data[c]!), d1 = Math.abs(frame.data[f + 1]! - crop.data[c + 1]!), d2 = Math.abs(frame.data[f + 2]! - crop.data[c + 2]!);
    if (d0 + d1 + d2 === 0) equal += 1;
    if (Math.max(d0, d1, d2) > T.exactChannelTolerance && (bad += 1) > maxBad) return null;
  }
  return { x, y, inlier: 1 - bad / opaque.count, equal: equal / opaque.count };
}

type ExactOutcome = { kind: "found"; place: SegmentPlace } | { kind: "ambiguous" } | { kind: "miss" };

/** Positions where the anchors match byte for byte (a few misses allowed). Null when too many positions pass (a flat or repeating area). */
async function anchorCandidates(frame: LocateFrame, crop: LocateCrop, anchors: Int32Array, yieldToLoop: () => Promise<void>): Promise<Array<[number, number]> | null> {
  const allowed = Math.floor(anchors.length / T.anchorMissDivisor), found: Array<[number, number]> = [];
  const offsets = Array.from(anchors, (p) => { const ay = Math.floor(p / crop.width); return { ax: p - ay * crop.width, ay, c: p * 4 }; });
  for (let y = 0; y <= frame.height - crop.height; y += 1) {
    for (let x = 0; x <= frame.width - crop.width; x += 1) {
      let misses = 0;
      for (const a of offsets) {
        const f = ((y + a.ay) * frame.width + x + a.ax) * 3;
        if (frame.data[f] === crop.data[a.c] && frame.data[f + 1] === crop.data[a.c + 1] && frame.data[f + 2] === crop.data[a.c + 2]) continue;
        if ((misses += 1) > allowed) break;
      }
      if (misses <= allowed && found.push([x, y]) > T.maxExactCandidates) return null;
    }
    if (y % T.rowsPerYield === T.rowsPerYield - 1) await yieldToLoop();
  }
  return found;
}

async function locateExact(frame: LocateFrame, crop: LocateCrop, opaque: Opaque, yieldToLoop: () => Promise<void>): Promise<ExactOutcome> {
  const anchors = pickAnchors(crop);
  if (anchors.length < T.minAnchors) return { kind: "miss" };
  const candidates = await anchorCandidates(frame, crop, anchors, yieldToLoop);
  if (!candidates) return { kind: "miss" };
  const verified: Verified[] = [];
  for (const [x, y] of candidates) {
    const v = verifyExact(frame, crop, opaque, x, y);
    if (v) verified.push(v);
    await yieldToLoop();
  }
  if (!verified.length) return { kind: "miss" };
  verified.sort((a, b) => b.equal - a.equal || b.inlier - a.inlier);
  const [best, second] = verified as [Verified, ...Verified[]];
  if (second && best.equal - second.equal < T.exactAmbiguousMargin) return { kind: "ambiguous" };
  return { kind: "found", place: { x: best.x, y: best.y, method: "exact", score: round(best.inlier) } };
}

interface Down { readonly w: number; readonly h: number; readonly gray: Float32Array; readonly weight: Float32Array }
/** Box average of luma by `f`; a crop is averaged over its opaque pixels only and a cell keeps the opaque share as its weight. */
function downsample(data: Uint8Array, width: number, height: number, channels: 3 | 4, f: number): Down {
  const w = Math.floor(width / f), h = Math.floor(height / f), gray = new Float32Array(w * h), weight = new Float32Array(w * h);
  for (let cy = 0; cy < h; cy += 1) {
    for (let cx = 0; cx < w; cx += 1) {
      let sum = 0, share = 0;
      for (let j = 0; j < f; j += 1) {
        for (let i = 0; i < f; i += 1) {
          const o = ((cy * f + j) * width + cx * f + i) * channels, a = channels === 4 ? (data[o + 3]! >= T.opaqueAlpha ? 1 : 0) : 1;
          if (a) { sum += luma(data, o); share += 1; }
        }
      }
      gray[cy * w + cx] = share ? sum / share : 0;
      weight[cy * w + cx] = share / (f * f);
    }
  }
  return { w, h, gray, weight };
}

/** Mean weighted squared gray error at every cell position; Infinity where the crop does not fit. */
async function coarseScores(frame: Down, crop: Down, yieldToLoop: () => Promise<void>): Promise<Float32Array | null> {
  const offsets: number[] = [], values: number[] = [], weights: number[] = [];
  let total = 0;
  for (let j = 0; j < crop.h; j += 1) {
    for (let i = 0; i < crop.w; i += 1) {
      const wt = crop.weight[j * crop.w + i]!;
      if (wt < 0.25) continue;
      offsets.push(j * frame.w + i); values.push(crop.gray[j * crop.w + i]!); weights.push(wt); total += wt;
    }
  }
  if (!offsets.length) return null;
  const nx = frame.w - crop.w + 1, ny = frame.h - crop.h + 1, scores = new Float32Array(nx * ny);
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const base = y * frame.w + x;
      let sum = 0;
      for (let k = 0; k < offsets.length; k += 1) { const d = frame.gray[base + offsets[k]!]! - values[k]!; sum += weights[k]! * d * d; }
      scores[y * nx + x] = sum / total;
    }
    if (y % T.rowsPerYield === T.rowsPerYield - 1) await yieldToLoop();
  }
  return scores;
}

/** The best few positions, each at least three cells away from the ones already taken. */
function topCells(scores: Float32Array, nx: number, ny: number, count: number): Array<[number, number]> {
  const work = Float32Array.from(scores), picked: Array<[number, number]> = [];
  for (let n = 0; n < count; n += 1) {
    let at = -1, low = Infinity;
    for (let i = 0; i < work.length; i += 1) if (work[i]! < low) { low = work[i]!; at = i; }
    if (at < 0) break;
    const cy = Math.floor(at / nx), cx = at - cy * nx;
    picked.push([cx, cy]);
    for (let y = Math.max(0, cy - 2); y <= Math.min(ny - 1, cy + 2); y += 1) for (let x = Math.max(0, cx - 2); x <= Math.min(nx - 1, cx + 2); x += 1) work[y * nx + x] = Infinity;
  }
  return picked;
}

/** Mean of the smallest `keep` share of per-pixel errors (worst-channel difference), through a histogram. */
function trimmedError(frame: LocateFrame, crop: LocateCrop, pixels: Int32Array, x: number, y: number): number {
  const hist = new Uint32Array(256);
  for (let k = 0; k < pixels.length; k += 1) {
    const p = pixels[k]!, cy = Math.floor(p / crop.width), cx = p - cy * crop.width;
    const f = ((y + cy) * frame.width + x + cx) * 3, c = p * 4;
    hist[Math.max(Math.abs(frame.data[f]! - crop.data[c]!), Math.abs(frame.data[f + 1]! - crop.data[c + 1]!), Math.abs(frame.data[f + 2]! - crop.data[c + 2]!))]! += 1;
  }
  let left = Math.max(1, Math.floor(pixels.length * T.approxTrim)), sum = 0;
  for (let d = 0; d < 256 && left > 0; d += 1) { const take = Math.min(left, hist[d]!); sum += take * d; left -= take; }
  return sum / Math.max(1, Math.floor(pixels.length * T.approxTrim));
}

function inlierShare(frame: LocateFrame, crop: LocateCrop, opaque: Opaque, x: number, y: number): number {
  let ok = 0;
  for (let k = 0; k < opaque.count; k += 1) {
    const p = opaque.pixels[k]!, cy = Math.floor(p / crop.width), cx = p - cy * crop.width;
    const f = ((y + cy) * frame.width + x + cx) * 3, c = p * 4;
    if (Math.max(Math.abs(frame.data[f]! - crop.data[c]!), Math.abs(frame.data[f + 1]! - crop.data[c + 1]!), Math.abs(frame.data[f + 2]! - crop.data[c + 2]!)) <= T.approxInlierTolerance) ok += 1;
  }
  return ok / opaque.count;
}

/** Every second pixel in both directions is enough to rank neighbouring offsets. */
function samplePixels(crop: LocateCrop, opaque: Opaque): Int32Array {
  const sampled = opaque.pixels.filter((p) => (p % crop.width) % 2 === 0 && Math.floor(p / crop.width) % 2 === 0);
  return sampled.length >= 64 ? sampled : opaque.pixels;
}

async function refine(frame: LocateFrame, crop: LocateCrop, sample: Int32Array, cell: [number, number], f: number, yieldToLoop: () => Promise<void>): Promise<[number, number]> {
  let bestError = Infinity, bestAt: [number, number] = [cell[0] * f, cell[1] * f];
  for (let dy = -f; dy <= f; dy += 1) {
    for (let dx = -f; dx <= f; dx += 1) {
      const x = cell[0] * f + dx, y = cell[1] * f + dy;
      if (x < 0 || y < 0 || x + crop.width > frame.width || y + crop.height > frame.height) continue;
      const error = trimmedError(frame, crop, sample, x, y);
      if (error < bestError) { bestError = error; bestAt = [x, y]; }
    }
    await yieldToLoop();
  }
  return bestAt;
}

async function locateApprox(frame: LocateFrame, crop: LocateCrop, opaque: Opaque, yieldToLoop: () => Promise<void>): Promise<LocateResult> {
  const f = Math.max(1, Math.min(T.approxMaxFactor, Math.floor(Math.min(crop.width, crop.height) / 8)));
  const fd = downsample(frame.data, frame.width, frame.height, 3, f), cd = downsample(crop.data, crop.width, crop.height, 4, f);
  if (cd.w > fd.w || cd.h > fd.h) return { ok: false, reason: "too-large" };
  const scores = await coarseScores(fd, cd, yieldToLoop);
  if (!scores) return { ok: false, reason: "empty" };
  const sample = samplePixels(crop, opaque), found: Array<{ x: number; y: number; score: number; error: number }> = [];
  for (const cell of topCells(scores, fd.w - cd.w + 1, fd.h - cd.h + 1, T.approxTopCandidates)) {
    const [x, y] = await refine(frame, crop, sample, cell, f, yieldToLoop);
    if (found.some((other) => Math.hypot(other.x - x, other.y - y) <= T.distinctDistance)) continue;
    found.push({ x, y, score: inlierShare(frame, crop, opaque, x, y), error: trimmedError(frame, crop, opaque.pixels, x, y) });
  }
  // Ranked by the trimmed error: the share of near-equal pixels barely differs between a position and its neighbour on a smooth crop.
  found.sort((a, b) => a.error - b.error);
  const [best, second] = found;
  if (!best || best.score < T.approxMinInlier) return { ok: false, reason: "no-match" };
  if (second && second.error < best.error * T.approxRivalRatio + T.approxRivalFloor) return { ok: false, reason: "ambiguous" };
  return { ok: true, place: { x: best.x, y: best.y, method: "approx", score: round(best.score) } };
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

export async function locateCrop(frame: LocateFrame, crop: LocateCrop, options: LocateOptions = {}): Promise<LocateResult> {
  const yieldToLoop = options.yieldToLoop ?? defaultYield;
  if (frame.data.length < frame.width * frame.height * 3 || crop.data.length < crop.width * crop.height * 4) throw new Error("locate: raw buffer is smaller than its dimensions");
  if (crop.width > frame.width || crop.height > frame.height) return { ok: false, reason: "too-large" };
  const opaque = opaquePixels(crop);
  if (opaque.count === 0) return { ok: false, reason: "empty" };
  const exact = await locateExact(frame, crop, opaque, yieldToLoop);
  if (exact.kind === "found") return { ok: true, place: exact.place };
  if (exact.kind === "ambiguous") return { ok: false, reason: "ambiguous" };
  return locateApprox(frame, crop, opaque, yieldToLoop);
}
