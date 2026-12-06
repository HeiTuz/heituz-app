import type { BodyAdjustment } from "./bodyWarp";
import type { DetectionResult, Landmark } from "./detectTypes";

/**
 * the reference 415 (UpBodyRatio), fitted to juri-fullbody-torso-*: at ±100 the head and shoulders
 * move rigidly by 6% of shoulder..waist, the shoulder..waist band absorbs the move, and the band above the head gives it
 * back, so nothing below the waist moves. Only a column around the body shifts; the background beside it stays.
 */
const TORSO_SHIFT = 0.06;
/** The band above the head, as fractions of the shoulder line height. */
const ABOVE_HEAD = [0.21, 0.42] as const;
/** Full shift inside 1.2 half shoulder spans of the body axis, none past 2.2. */
const COLUMN = [1.2, 2.2] as const;
const VISIBILITY_MIN = 0.6;

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

function seen(point: Landmark | undefined): point is Landmark {
  return !!point && (point.visibility ?? 1) >= VISIBILITY_MIN;
}

/**
 * the reference neck length and waist length, fitted the same way to juri-fullbody-neck-* and juri-fullbody-waist-length-*.
 * Neck: the head moves rigidly above the chin and the chin..lower-neck band absorbs it, inside a narrower column
 * (full within 0.8 half shoulder spans, none past 1.2); +100 moves 6.3% of shoulder..waist, -100 only 3.2%. Waist
 * length: everything above 40% of shoulder..waist moves 4.4% of it and 40%..80% absorbs it, in the torso column. Both
 * give the move back in the band above the head like the torso.
 */
const NECK_SHIFT = { negative: 0.032, positive: 0.063 } as const;
/** Rigid above nose + 0.3 (shoulder - nose), back to zero at shoulder - 0.25 (shoulder - nose). */
const NECK_RAMP = [0.3, 0.75] as const;
const NECK_COLUMN = [0.8, 1.2] as const;
const WAIST_LENGTH_SHIFT = 0.044;
const WAIST_LENGTH_RAMP = [0.4, 0.8] as const;

type Band = readonly [number, number];
/**
 * torsoVersion 1 and neckLengthVersion 1, fitted to the same exports measured with five pyramid levels (2026-10-23). the reference's torso column is wider beside the head than the fixed [1.2, 2.2]
 * and narrower along the chest and waist, so the column blends from HEAD to BODY over the first 20% of shoulder..waist.
 * the reference's neck column follows the head: it narrows below the nose to the neck and above the head to the hair top,
 * with rows measured in (row - nose) / (shoulder - nose); the rigid part also ends a little lower (0.35).
 */
const TORSO_COLUMN_V1 = { head: [1.5, 2.4] as Band, body: [1.0, 1.8] as Band, blend: [0, 0.2] as Band } as const;
const NECK_V1 = {
  ramp: [0.35, 0.75] as Band,
  below: { rows: [-0.3, 0.5] as Band, column: [0.3, 0.9] as Band },
  above: { rows: [0.6, 1.8] as Band, column: [0.1, 0.8] as Band },
} as const;

/** Backward source offset (source-height units) for a row at source height `y`. Positive moves the content up. */
export function torsoShift(y: number, shoulder: number, waist: number, amount: number): number {
  return columnShift(y, shoulder, shoulder, waist, amount);
}

/** Rigid `amount` from the band above the head down to `top`, falling linearly to zero at `bottom`. */
export function columnShift(y: number, shoulder: number, top: number, bottom: number, amount: number): number {
  if (amount === 0 || y >= bottom) return 0;
  if (y >= top) return amount * (1 - (y - top) / (bottom - top));
  return amount * smooth(shoulder * ABOVE_HEAD[0], shoulder * ABOVE_HEAD[1], y);
}

/** True when a vertical body key other than the legs (torso, neck length, waist length, height) moves anything. */
export function bodyShiftActive(body: BodyAdjustment): boolean {
  return body.torso !== 0 || (body.neckLength ?? 0) !== 0 || (body.waistLength ?? 0) !== 0 || (body.height ?? 0) !== 0;
}

const unit = (value: number | undefined) => Math.max(-1, Math.min(1, value ?? 0));

const lerpBand = (a: Band, b: Band, k: number): Band => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];

/** Neck column edges (half shoulder spans) for a row at T = (row - nose) / (shoulder - nose). */
function neckColumnBand(version1: boolean, t: number): Band {
  if (!version1) return NECK_COLUMN;
  const below = lerpBand(NECK_COLUMN, NECK_V1.below.column, smooth(NECK_V1.below.rows[0], NECK_V1.below.rows[1], t));
  return lerpBand(below, NECK_V1.above.column, smooth(NECK_V1.above.rows[0], NECK_V1.above.rows[1], -t));
}

function torsoColumnV1(distance: number, half: number, y: number, shoulder: number, span: number): number {
  if (half <= 0) return 1;
  const { head, body, blend } = TORSO_COLUMN_V1;
  const k = smooth(shoulder + span * blend[0], shoulder + span * blend[1], y);
  const upper = 1 - smooth(half * head[0], half * head[1], distance);
  const lower = 1 - smooth(half * body[0], half * body[1], distance);
  return upper * (1 - k) + lower * k;
}

/**
 * Applies the upper body, neck and waist lengths to the backward map. The map is still the full-width row remap of
 * bodyMapping here, so each row's source height is read from its first pixel. Without both shoulders the shoulder line
 * falls back to the neck boundary and the whole width moves; the neck also needs the nose.
 */
export function applyTorsoLength(
  map: { data: Float32Array; width: number; height: number; heightScale: number },
  body: BodyAdjustment,
  result: DetectionResult | null,
): void {
  const torso = unit(body.torso), neck = unit(body.neckLength), waistLength = unit(body.waistLength);
  if (torso === 0 && neck === 0 && waistLength === 0) return;
  const pose = result?.poses?.[0];
  const left = pose?.[11];
  const right = pose?.[12];
  const visible = seen(left) && seen(right);
  const shoulder = visible ? (left.y + right.y) / 2 : body.neck;
  const waist = body.waist;
  const span = waist - shoulder;
  if (!(span > 0.02)) return;
  const nose = pose?.[0];
  const head = visible && seen(nose) && nose.y < shoulder ? shoulder - nose.y : 0;
  const neckAmount = head > 0 ? neck * (neck < 0 ? NECK_SHIFT.negative : NECK_SHIFT.positive) * span : 0;
  const neckV1 = body.neckLengthVersion === 1;
  const torsoV1 = body.torsoVersion === 1;
  const neckRamp = neckV1 ? NECK_V1.ramp : NECK_RAMP;
  const axis = visible ? (left.x + right.x) / 2 : 0.5;
  const half = visible ? Math.abs(left.x - right.x) / 2 : 0;
  const { data, width, height } = map;
  for (let row = 0; row < height; row += 1) {
    const y = data[row * width * 2 + 1];
    const torsoRow = torsoShift(y, shoulder, waist, torso * TORSO_SHIFT * span);
    const waistRow = columnShift(y, shoulder, shoulder + span * WAIST_LENGTH_RAMP[0], shoulder + span * WAIST_LENGTH_RAMP[1], waistLength * WAIST_LENGTH_SHIFT * span);
    const wide = torsoV1 ? waistRow : torsoRow + waistRow;
    const narrow = neckAmount === 0 ? 0
      : columnShift(y, shoulder, shoulder - head * (1 - neckRamp[0]), shoulder - head * (1 - neckRamp[1]), neckAmount);
    const torsoOwn = torsoV1 ? torsoRow : 0;
    if (wide === 0 && torsoOwn === 0 && narrow === 0) continue;
    const neckBand = narrow === 0 ? NECK_COLUMN : neckColumnBand(neckV1, (y - (shoulder - head)) / (head || 1));
    for (let x = 0; x < width; x += 1) {
      const distance = Math.abs((x + 0.5) / width - axis);
      const column = half > 0 ? 1 - smooth(half * COLUMN[0], half * COLUMN[1], distance) : 1;
      const neckColumn = 1 - smooth(half * neckBand[0], half * neckBand[1], distance);
      const own = torsoOwn === 0 ? 0 : torsoOwn * torsoColumnV1(distance, half, y, shoulder, span);
      const shift = own === 0 ? wide * column + narrow * neckColumn : own + wide * column + narrow * neckColumn;
      if (shift === 0) continue;
      const offset = (row * width + x) * 2 + 1;
      data[offset] = Math.max(0, Math.min(1, data[offset] + shift));
    }
  }
}
