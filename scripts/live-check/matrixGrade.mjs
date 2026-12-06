// Grading rules of the live matrix: the aspect ratio, and the resolution tier and the lane factor k.
// Pure: sizes and numbers in, verdict words out. No file or network access.

export const RATIO_PASS = 0.02;
export const RATIO_APPROX = 0.06;
const EPSILON = 1e-9;

// Tier bounds on the normalized side ŝ = √(w·h) / k (2.2): 1k below 1450, 2k below 2450, 4k from there.
export const TIER_BOUNDS = [1450, 2450];
export const TIERS = ['1k', '2k', '4k'];
// The factor is measured once per lane (A5, B5); the GPT start value comes from the R0-1 measurement 1024 -> 1254.
export const K_INITIAL = { gpt: 1254 / 1024, grok: 1 };
export const K_DRIFT_MAX = 0.03;
// Rows that fix k: the request side they asked for is the denominator (A5 asks 1824x1024, B5 asks the 1k step whose 1:1 side is 1024).
export const CALIBRATION_ROWS = { A5: 'gpt', B5: 'grok' };
const TIER_NOMINAL_SIDE = { '1k': 1024, '2k': 2048, '4k': 3840 };

export const laneOf = (row) => (String(row.lane).startsWith('gpt') ? 'gpt' : String(row.lane).startsWith('grok') ? 'grok' : 'other');

/** @returns {{ R: number, r: number, e: number, word: 'pass'|'approx'|'rotated'|'mismatch', longSide: number }} */
export function ratioVerdict(request, width, height) {
  const [W, H] = request;
  const R = W / H;
  const r = width / height;
  const e = Math.abs(r / R - 1);
  let word = 'mismatch';
  if (e <= RATIO_PASS + EPSILON) word = 'pass';
  else if (e <= RATIO_APPROX + EPSILON) word = 'approx';
  else if (W !== H && Math.abs(r * R - 1) <= RATIO_PASS + EPSILON) word = 'rotated';
  return { R, r, e, word, longSide: Math.max(width, height) };
}

export const normalizedSide = (width, height, k) => Math.sqrt(width * height) / k;

export function tierOf(sHat) {
  if (sHat < TIER_BOUNDS[0]) return '1k';
  return sHat < TIER_BOUNDS[1] ? '2k' : '4k';
}

/** grade-match | grade-up | grade-down against the requested tier; null for a tier name this table does not know (e.g. "1.5k"). */
export function gradeWord(expectedTier, sHat) {
  const want = TIERS.indexOf(expectedTier);
  if (want < 0) return null;
  const got = TIERS.indexOf(tierOf(sHat));
  if (got === want) return 'grade-match';
  return got > want ? 'grade-up' : 'grade-down';
}

/** k of a lane: the measured one when a calibration row has run, else the start value. */
export const kFor = (lane, calibrations) => calibrations.get(lane)?.k ?? K_INITIAL[lane] ?? 1;

/** The side a calibration row asked for: the WxH of its size, else the nominal side of its tier step (`grok:16:9:1k`). */
export function requestedSide(row) {
  const size = String(row.body?.size ?? '');
  const pixels = /^(\d+)x(\d+)$/.exec(size);
  if (pixels) return Math.sqrt(Number(pixels[1]) * Number(pixels[2]));
  const tier = /:(1k|2k|4k)$/.exec(size)?.[1];
  return tier ? TIER_NOMINAL_SIDE[tier] : null;
}

export function requestScale(row, width, height) {
  const size = String(row.body?.size ?? '');
  const pixels = /^(\d+)x(\d+)$/.exec(size);
  if (!pixels) return { requestedSize: size, kind: 'nominal-tier', equivalentScale: requestedSide(row) ? Math.sqrt(width * height) / requestedSide(row) : null };
  const x = width / Number(pixels[1]), y = height / Number(pixels[2]);
  return { requestedSize: size, kind: 'pixels', x, y, area: x * y, equivalentScale: Math.sqrt(x * y) };
}

// B5 asks a 16:9 step, but 2.2 gives Grok only the 1:1 measurement (1024 -> 1024); the equivalent side of a 16:9 1k step is not
// specified. Until it is, B5 records its k and never stops the run or replaces the start value.
const RECORD_ONLY_LANES = new Set(['grok']);

/** k measured by a calibration row, and whether it moved more than 3% from the lane's start value (2.2: stop and redraw the bounds). */
export function calibrate(lane, observedSide, nominalSide) {
  const k = observedSide / nominalSide;
  const initial = K_INITIAL[lane] ?? 1;
  const drift = Math.abs(k / initial - 1);
  if (RECORD_ONLY_LANES.has(lane)) return { lane, k, initial, drift, drifted: false, recordOnly: true };
  return { lane, k, initial, drift, drifted: drift > K_DRIFT_MAX };
}
