// W5 cases (waist width: waistContour.ts applyWaistContour, the keys waistContourLeft and waistContourRight, waistContourVersion 1 and
// the first version). The lane reads one pose (shoulders 11, 12 and hips 23, 24 with their visibility), at most one face (a count) and
// the segmentation mask: planes 2 (body skin) and 4 (clothes) only; planes 1, 3 and 5 hold decoy bands, so a wrong class index shows.
// Synthetic detections run in npm test only where listed in QUICK (the TypeScript engine builds one in a few ms, but the 256 x 256
// masks and the number of cases add up; the rest carry `runWarpOnly`, plan 6.6); photo cases (`{ bin }`, output/retouch-golden/detect)
// run in runWarp.mjs and extractWarp.mjs only. Case shape: see casesW2.mjs.
// Boundary cases use pose values that are exact in binary (x and y in 1/16 steps), so that "exactly 0.08" or "exactly one cell more"
// is exactly that in every step; the thresholds that are not dyadic (0.08, 0.06, 0.7, 0.035) come from `nextDown` pairs checked below.
import { bodyPose, faceAt, point } from "./casesW3.mjs";

const HEAD = faceAt(0.5, 0.11);
const SKIN = 2;
const CLOTHES = 4;

const result = ({ faces = [HEAD], poses, mask = null }) => ({
  imageId: "synthetic", original: { width: 1000, height: 1500 }, input: { width: 1000, height: 1500 },
  kinds: [...(faces ? ["face"] : []), ...(poses ? ["pose"] : []), ...(mask ? ["segmentation"] : [])],
  faces, poses, segmentation: mask,
});

const f64 = new DataView(new ArrayBuffer(8));
const nextDown = (x) => { f64.setFloat64(0, x); f64.setBigUint64(0, f64.getBigUint64(0) - 1n); return f64.getFloat64(0); };
const nextUp = (x) => { f64.setFloat64(0, x); f64.setBigUint64(0, f64.getBigUint64(0) + 1n); return f64.getFloat64(0); };
const f32 = new DataView(new ArrayBuffer(4));
const nextDown32 = (x) => { f32.setFloat32(0, x); f32.setUint32(0, f32.getUint32(0) - 1); return f32.getFloat32(0); };
const nextUp32 = (x) => { f32.setFloat32(0, x); f32.setUint32(0, f32.getUint32(0) + 1); return f32.getFloat32(0); };
/** The f32 nearest to 0.6 is above it (0.60000002...), the one below is 0.59999996...; f32 0.45 is below 0.45. */
const SURE = Math.fround(0.6), UNSURE = nextDown32(SURE);
const EDGE_OUT = Math.fround(0.45), EDGE_IN = nextUp32(EDGE_OUT);

/** Dyadic standing person: shoulders 0.25 apart at y 0.25, hips 0.125 apart at y 0.5, so cx is exactly 0.5 and the span 0.25. */
const JOINTS = { 11: point(0.625, 0.25, 0.97), 12: point(0.375, 0.25, 0.96), 23: point(0.5625, 0.5, 0.95), 24: point(0.4375, 0.5, 0.94) };
const person = (edit = {}) => bodyPose(HEAD, { ...JOINTS, ...edit });
const centreX = (pose) => (pose[11].x + pose[12].x) * 0.19 + (pose[23].x + pose[24].x) * 0.31;

// ---- masks: only planes 2 (SKIN) and 4 (CLOTHES) are read; the others hold bands the lane must not follow.
const blank = (width, height) => ({ width, height, classes: Array.from({ length: 6 }, () => new Float32Array(width * height)) });
const cols = (width, [from, to]) => [Math.round(from * width), Math.round(to * width)];
function paint(mask, plane, [c0, c1], [r0, r1] = [0, mask.height], value = 1) {
  for (let y = r0; y < r1; y += 1) for (let x = c0; x < c1; x += 1) mask.classes[plane][y * mask.width + x] = value;
}
/** One band per row: `edges(row)` is [c0, c1) or null. */
function paintRows(mask, plane, [r0, r1], edges, value = 1) {
  for (let y = r0; y < r1; y += 1) { const band = edges(y); if (band) paint(mask, plane, band, [y, y + 1], value); }
}
/** A person: `skin` and `clothes` bands (fractions of the width) over `rows` (fractions of the height), plus the decoys. */
export function torsoMask(width, height, { skin = [0.34, 0.66], clothes = null, rows = [0.02, 0.98], decoys = true } = {}) {
  const mask = blank(width, height);
  const span = [Math.floor(rows[0] * height), Math.ceil(rows[1] * height)];
  if (decoys) {
    paint(mask, 1, cols(width, [0.3, 0.7]), span);
    paint(mask, 3, cols(width, [0.15, 0.85]), span);
    paint(mask, 5, cols(width, [0.45, 0.55]), span);
  }
  if (skin) paint(mask, SKIN, cols(width, skin), span);
  if (clothes) paint(mask, CLOTHES, cols(width, clothes), span);
  return mask;
}
/** A skin band 0.6 torso widths wide around the frame centre: a valid torso for any pose that passes the pose tests. */
export const around = (pose, width = 256, height = 256) => {
  const centre = centreX(pose), torso = Math.abs(pose[11].x - pose[12].x);
  return torsoMask(width, height, { skin: [centre - 0.3 * torso, centre + 0.3 * torso] });
};

const standing = (edit, mask = torsoMask(32, 32), extra = {}) => result({ poses: [person(edit)], mask, ...extra });
const withVisibility = (indices, visibility) => Object.fromEntries(indices.map((index) => [index, point(JOINTS[index].x, JOINTS[index].y, visibility)]));
/** A pose with joints replaced and a mask fitted to it. */
const fitted = (edit, size = 256) => { const pose = person(edit); return result({ poses: [pose], mask: around(pose, size, size) }); };

/** Round tie: shoulder y 0.125, hip y 0.4375 and a 100-row mask make `ry * height * 0.6` exactly 4.5, so the window is 11 rows (a tie to
 *  even would be 9). The two outer rows have the most extreme edges, so one row more or less moves the medians. */
const TIE = { 11: point(0.625, 0.125, 0.97), 12: point(0.375, 0.125, 0.96), 23: point(0.5625, 0.4375, 0.95), 24: point(0.4375, 0.4375, 0.94) };
function tieMask({ broken = [], paired = false } = {}) {
  const mask = blank(64, 100);
  paintRows(mask, SKIN, [26, 37], (row) => {
    if (row === 26 || row === 36) return [12, 33];
    const k = paired ? 2 * Math.floor((row - 27) / 2) : row - 27;
    return [22 + k, 40 + k];
  });
  for (const row of broken) mask.classes[SKIN][row * 64 + 32] = UNSURE;
  return mask;
}
/** Stairs on a 256-row mask: the left and right edges move by different steps, so the two medians come from different rows. */
function stairMask() {
  const mask = blank(256, 256);
  paintRows(mask, SKIN, [60, 160], (row) => [86 + ((row * 5) % 8), 168 + ((row * 3) % 7)]);
  return mask;
}
/** 64 rows: the plane tests (waist row 25, window rows 23..27). */
const plane64 = (apply) => { const mask = blank(64, 64); apply(mask); return mask; };
const BAND = [22, 42], NARROW = [26, 38];
/** The span tests: a band of `cells` cells on a 32 x 32 mask whose centre column is 16 (cx is exactly 0.5). */
const cellsMask = (c0, c1) => { const mask = blank(32, 32); paint(mask, SKIN, [c0, c1]); return mask; };

/** Poses that press the 4-row window against the top (waist row 0, rows 0..1) and the bottom (waist row 3, rows 2..3) of the mask. */
const PRESSED_HIGH = { 11: point(0.625, 0.05, 0.97), 12: point(0.375, 0.05, 0.96), 23: point(0.5625, 0.3, 0.95), 24: point(0.4375, 0.3, 0.94) };
const PRESSED_LOW = { 11: point(0.625, 0.7, 0.97), 12: point(0.375, 0.7, 0.96), 23: point(0.5625, 0.95, 0.95), 24: point(0.4375, 0.95, 0.94) };
/** A 32 x 4 mask with the decoys everywhere but the person on one row only. */
const farRowMask = (row) => { const mask = torsoMask(32, 4, { skin: null }); paint(mask, SKIN, cols(32, [0.34, 0.66]), [row, row + 1]); return mask; };

export const W5_SYNTHETIC = {
  "waist-standing": () => standing(),
  "waist-natural": () => { const pose = bodyPose(HEAD); return result({ poses: [pose], mask: around(pose) }); },
  // Mask sizes: not 256 x 256, not square, odd, 1 x 1 and 2 x 2 (under the minimum of 2 cells a side), very short.
  "waist-mask-256": () => standing({}, torsoMask(256, 256)),
  "waist-mask-64x48": () => standing({}, torsoMask(64, 48)),
  "waist-mask-48x96": () => standing({}, torsoMask(48, 96)),
  "waist-mask-37x101": () => standing({}, torsoMask(37, 101)),
  "waist-mask-1x1": () => standing({}, torsoMask(1, 1)),
  "waist-mask-2x2": () => standing({}, torsoMask(2, 2)),
  "waist-mask-1x32": () => standing({}, torsoMask(1, 32)),
  "waist-mask-32x1": () => standing({}, torsoMask(32, 1)),
  // 16 x 8: `ry * height * 0.6` is 0.29, so the window is clamped up to 1 row; the waist row (3) is narrower than the rows around it.
  "waist-mask-16x8": () => standing({}, (() => { const mask = blank(16, 8); paintRows(mask, SKIN, [0, 8], (row) => (row === 3 ? [6, 10] : [5, 11])); return mask; })()),
  // 37 columns: cx * 37 is 18.5, the centre column is 18 (floor); the band ends at column 18, so column 19 would not hold the person.
  "waist-center-cell-floor": () => standing({}, torsoMask(37, 101, { skin: [13 / 37, 19 / 37] })),
  // A 4-row mask: the window is clamped at the top (person high) and at the bottom (person low).
  "waist-mask-high-4rows": () => result({ poses: [person({ 11: point(0.625, 0.05, 0.97), 12: point(0.375, 0.05, 0.96), 23: point(0.5625, 0.3, 0.95), 24: point(0.4375, 0.3, 0.94) })], mask: torsoMask(32, 4) }),
  "waist-mask-low-4rows": () => result({ poses: [person({ 11: point(0.625, 0.7, 0.97), 12: point(0.375, 0.7, 0.96), 23: point(0.5625, 0.95, 0.95), 24: point(0.4375, 0.95, 0.94) })], mask: torsoMask(32, 4) }),
  // The same pressed windows, but only the row farthest from the waist row holds the person (high: waist row 0, rows 0..1, only row 1;
  // low: waist row 3, rows 2..3, only row 2): the search must reach distance `hi - lo`, one more than the window's half step.
  "waist-mask-high-4rows-far": () => result({ poses: [person(PRESSED_HIGH)], mask: farRowMask(1) }),
  "waist-mask-low-4rows-far": () => result({ poses: [person(PRESSED_LOW)], mask: farRowMask(2) }),
  // cy * height is exactly 81 (200 rows); cx * width is exactly 32 (64 columns).
  "waist-mask-200-exact-row": () => standing({}, torsoMask(64, 200)),
  // Window rows and medians.
  "waist-round-tie": () => result({ poses: [person(TIE)], mask: tieMask() }),
  "waist-round-tie-even": () => result({ poses: [person(TIE)], mask: tieMask({ broken: [29] }) }),
  "waist-round-tie-paired": () => result({ poses: [person(TIE)], mask: tieMask({ paired: true }) }),
  "waist-stairs": () => standing({}, stairMask()),
  // Planes: clothes wins where it is sure on the centre cell, else body skin; the nearest sure row below, then above, picks the plane.
  "waist-clothes-over-skin": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND); paint(mask, CLOTHES, NARROW); })),
  "waist-clothes-partial": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND); paint(mask, CLOTHES, NARROW, [24, 27]); })),
  "waist-clothes-weak": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND); paint(mask, CLOTHES, NARROW, undefined, UNSURE); })),
  "waist-clothes-sure": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND); paint(mask, CLOTHES, NARROW, undefined, SURE); })),
  "waist-skin-weak": () => standing({}, plane64((mask) => paint(mask, SKIN, BAND, undefined, UNSURE))),
  "waist-skin-sure": () => standing({}, plane64((mask) => paint(mask, SKIN, BAND, undefined, SURE))),
  "waist-below-before-above": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND, [26, 28]); paint(mask, CLOTHES, NARROW, [22, 25]); })),
  "waist-above-when-no-below": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND, [20, 23]); paint(mask, CLOTHES, NARROW, [23, 25]); })),
  "waist-plane-outside-window": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND, [18, 22]); paint(mask, SKIN, BAND, [29, 33]); })),
  "waist-background-only": () => standing({}, blank(32, 32)),
  "waist-all-person": () => standing({}, torsoMask(32, 32, { skin: [0, 1] })),
  "waist-decoys-only": () => standing({}, torsoMask(32, 32, { skin: null })),
  "waist-rows-alternate": () => standing({}, plane64((mask) => { paint(mask, SKIN, BAND); for (const row of [23, 25, 27]) paint(mask, SKIN, [32, 33], [row, row + 1], UNSURE); })),
  "waist-mask-nan": () => standing({}, plane64((mask) => {
    paint(mask, SKIN, BAND); paint(mask, CLOTHES, NARROW, [24, 27]);
    mask.classes[CLOTHES][25 * 64 + 32] = NaN; mask.classes[SKIN][24 * 64 + 41] = NaN; mask.classes[SKIN][26 * 64 + 22] = NaN;
  })),
  // 0.45 is the row's limit: f32 0.45 is below it (stops), the next f32 is above (goes on); the edge cell is outside the band.
  "waist-edge-045": () => standing({}, plane64((mask) => {
    paint(mask, SKIN, BAND);
    for (const [row, left, right] of [[23, EDGE_OUT, EDGE_IN], [24, EDGE_IN, EDGE_OUT], [25, EDGE_OUT, EDGE_OUT], [26, EDGE_IN, EDGE_IN], [27, EDGE_OUT, EDGE_IN]]) {
      paint(mask, SKIN, [BAND[0] - 1, BAND[0]], [row, row + 1], left); paint(mask, SKIN, [BAND[1], BAND[1] + 1], [row, row + 1], right);
    }
  })),
  // A span of exactly a quarter (2 of 32 cells, torso 0.25) or one and a half torso widths (12 cells) is kept, one cell off is not;
  // a left edge exactly at cx (column 16, cx 0.5) is refused.
  "waist-span-quarter-exact": () => standing({}, cellsMask(15, 17)),
  "waist-span-under-quarter": () => standing({}, cellsMask(16, 17)),
  "waist-span-one-and-half-exact": () => standing({}, cellsMask(10, 22)),
  "waist-span-over-one-and-half": () => standing({}, cellsMask(10, 23)),
  "waist-left-before-centre": () => standing({}, cellsMask(15, 26)),
  "waist-left-at-centre": () => standing({}, cellsMask(16, 26)),
  "waist-touches-left-edge": () => standing({}, cellsMask(0, 20)),
  "waist-touches-right-edge": () => standing({}, cellsMask(12, 32)),
  // Detection shapes.
  "waist-no-mask": () => standing({}, null),
  "waist-no-pose": () => result({ poses: null, mask: torsoMask(32, 32) }),
  "waist-empty-poses": () => result({ poses: [], mask: torsoMask(32, 32) }),
  "waist-two-poses": () => result({ poses: [person(), person()], mask: torsoMask(32, 32) }),
  "waist-two-faces": () => standing({}, torsoMask(32, 32), { faces: [HEAD, faceAt(0.15, 0.3)] }),
  "waist-two-faces-nosegment": () => standing({}, null, { faces: [HEAD, faceAt(0.15, 0.3)] }),
  "waist-no-faces": () => standing({}, torsoMask(32, 32), { faces: [] }),
  "waist-faces-not-requested": () => standing({}, torsoMask(32, 32), { faces: null }),
  "waist-pose-only": () => result({ faces: null, poses: [person()] }),
  // Joints: hidden (0.59), exactly 0.6, just below, no visibility, infinite visibility, on the unit square's edge.
  "waist-hidden-left-shoulder": () => standing(withVisibility([11], 0.59)),
  "waist-hidden-right-shoulder": () => standing(withVisibility([12], 0.59)),
  "waist-hidden-left-hip": () => standing(withVisibility([23], 0.59)),
  "waist-hidden-right-hip": () => standing(withVisibility([24], 0.59)),
  "waist-visibility-edge": () => standing(withVisibility([11, 12, 23, 24], 0.6)),
  "waist-visibility-just-below": () => standing(withVisibility([24], 0.5999999999999999)),
  "waist-no-visibility": () => standing({ 12: point(0.375, 0.25) }),
  "waist-visibility-infinite": () => standing(withVisibility([23], Infinity)),
  "waist-x-on-one": () => fitted({ 11: point(1, 0.25, 0.97) }),
  "waist-x-just-under-one": () => fitted({ 11: point(nextDown(1), 0.25, 0.97) }),
  "waist-x-on-zero": () => fitted({ 12: point(0, 0.25, 0.96) }),
  "waist-x-tiny": () => fitted({ 12: point(Number.MIN_VALUE, 0.25, 0.96) }),
  "waist-y-on-zero": () => fitted({ 11: point(0.625, 0, 0.97), 12: point(0.375, 0, 0.96) }),
  "waist-y-tiny": () => fitted({ 11: point(0.625, Number.MIN_VALUE, 0.97), 12: point(0.375, Number.MIN_VALUE, 0.96) }),
  "waist-y-on-one": () => fitted({ 23: point(0.5625, 1, 0.95), 24: point(0.4375, 1, 0.94) }),
  "waist-y-just-under-one": () => fitted({ 23: point(0.5625, nextDown(1), 0.95), 24: point(0.4375, nextDown(1), 0.94) }),
  // A wide torso at an image edge: the bulge radius is cut by the distance to the edge (1 - anchor, anchor) and its gain by radius * 0.2.
  "waist-near-right-edge": () => fitted(NEAR_RIGHT),
  "waist-near-left-edge": () => fitted(NEAR_LEFT),
  // The same torsos with a mask that reaches the mask's own edge (column 0, or the last column): no torso edge, so nothing is drawn.
  "waist-near-left-edge-touching": () => { const pose = person(NEAR_LEFT); return result({ poses: [pose], mask: torsoMask(256, 256, { skin: [0, 0.3] }) }); },
  "waist-near-right-edge-touching": () => { const pose = person(NEAR_RIGHT); return result({ poses: [pose], mask: torsoMask(256, 256, { skin: [0.6, 1] }) }); },
  // Mirrored sides (the left joints at the smaller x): the same torso, so the same frame.
  "waist-swapped-sides": () => fitted({ 11: point(0.375, 0.25, 0.97), 12: point(0.625, 0.25, 0.96), 23: point(0.4375, 0.5, 0.95), 24: point(0.5625, 0.5, 0.94) }),
  "waist-swapped-shoulders": () => fitted({ 11: point(0.375, 0.25, 0.97), 12: point(0.625, 0.25, 0.96) }),
  // Pose limits: span 0.08, torso width 0.06 and 0.7, hip width 0.035 exactly, and one step under (or over).
  "waist-span-008-exact": () => fitted(spanPose(0)),
  "waist-span-008-below": () => fitted(spanPose(-1)),
  "waist-torso-006-exact": () => fitted(torsoPose(0.3125, 0.3125 + 0.06)),
  "waist-torso-006-below": () => fitted(torsoPose(0.3125, nextDown(0.3125 + 0.06))),
  "waist-torso-07-exact": () => fitted(torsoPose(0.0625, 0.0625 + 0.7)),
  "waist-torso-07-above": () => fitted(torsoPose(0.0625, nextUp(0.0625 + 0.7))),
  "waist-hips-0035-exact": () => fitted(hipPose(0.1875 + 0.035)),
  "waist-hips-0035-below": () => fitted(hipPose(nextDown(0.1875 + 0.035))),
};

/** Shoulders at y 0.0625 + 2^-56 and hips 0.08 below (exactly: the difference is the double 0.08), or one ulp less when `step` is -1. */
function spanPose(step) {
  const shoulder = 0.0625 + 2 ** -56, hip = shoulder + 0.08;
  const lower = step < 0 ? nextDown(hip) : hip;
  return { 11: point(0.625, shoulder, 0.97), 12: point(0.375, shoulder, 0.96), 23: point(0.5625, lower, 0.95), 24: point(0.4375, lower, 0.94) };
}
const torsoPose = (rightX, leftX) => ({ 11: point(leftX, 0.25, 0.97), 12: point(rightX, 0.25, 0.96) });
const NEAR_RIGHT = { 11: point(0.95, 0.25, 0.97), 12: point(0.55, 0.25, 0.96), 23: point(0.92, 0.5, 0.95), 24: point(0.72, 0.5, 0.94) };
const NEAR_LEFT = { 11: point(0.45, 0.25, 0.97), 12: point(0.05, 0.25, 0.96), 23: point(0.28, 0.5, 0.95), 24: point(0.08, 0.5, 0.94) };
const hipPose = (leftX) => ({ 23: point(leftX, 0.5, 0.95), 24: point(0.1875, 0.5, 0.94) });

// ---- the checks that the boundary poses sit where they are meant to (a failed one stops the extraction).
const exact = (what, value, expected) => { if (value !== expected) throw new Error(`casesW5.mjs: ${what} is ${value}, not ${expected}`); };
{
  const span = (edit) => { const p = person(edit); return (p[23].y + p[24].y) / 2 - (p[11].y + p[12].y) / 2; };
  exact("span at the limit", span(spanPose(0)), 0.08);
  if (!(span(spanPose(-1)) < 0.08)) throw new Error("casesW5.mjs: span below the limit is not below");
  const torso = (edit) => { const p = person(edit); return Math.abs(p[11].x - p[12].x); };
  exact("torso width at the lower limit", torso(torsoPose(0.3125, 0.3125 + 0.06)), 0.06);
  if (!(torso(torsoPose(0.3125, nextDown(0.3125 + 0.06))) < 0.06)) throw new Error("casesW5.mjs: torso width below the limit is not below");
  exact("torso width at the upper limit", torso(torsoPose(0.0625, 0.0625 + 0.7)), 0.7);
  if (!(torso(torsoPose(0.0625, nextUp(0.0625 + 0.7))) > 0.7)) throw new Error("casesW5.mjs: torso width above the limit is not above");
  const hips = (edit) => { const p = person(edit); return Math.abs(p[23].x - p[24].x); };
  exact("hip width at the limit", hips(hipPose(0.1875 + 0.035)), 0.035);
  if (!(hips(hipPose(nextDown(0.1875 + 0.035))) < 0.035)) throw new Error("casesW5.mjs: hip width below the limit is not below");
  exact("frame centre x of the standing person", centreX(person()), 0.5);
  const cy = 0.25 + (0.5 - 0.25) * 0.62;
  exact("cy * 200", cy * 200, 81);
  const ry = (0.4375 - 0.125) * 0.24;
  exact("round tie argument", ry * 100 * 0.6, 4.5);
}

const stand = { synthetic: "waist-standing" };
const natural = { synthetic: "waist-natural" };
const synthetic = (name) => ({ synthetic: name });
const bin = (id, boundaries) => ({ bin: id, ...(boundaries ? { boundaries } : {}) });
const PAIR = { waistContourLeft: 1, waistContourRight: 1 };
const ASYM = { waistContourLeft: 1, waistContourRight: -1 };
const FIRST = { waistContourVersion: undefined };
const OTHER_LANES = { legs: 1, height: 1, torso: 1, neckLength: 1, waistLength: 1, bodyWidth: 1 };
const BLOBS = { shoulder: 1, trapezius: 1, neckWidth: 1, chest: -1, pelvis: 1, arm: -1, thigh: 1, shank: -1 };
const left = (value) => ({ waistContourLeft: value });
const right = (value) => ({ waistContourRight: value });
const both = (l, r) => ({ waistContourLeft: l, waistContourRight: r });

const ALL_CASES = [
  // Each slider alone, at the ends, in the middle and at a tiny value; then both, symmetric and not.
  { id: "w5-left-100", body: left(1), detection: stand },
  { id: "w5-left-neg100", body: left(-1), detection: stand },
  { id: "w5-left-050", body: left(0.5), detection: stand },
  { id: "w5-left-neg050", body: left(-0.5), detection: stand },
  { id: "w5-left-tiny", body: left(0.01), detection: stand },
  { id: "w5-right-100", body: right(1), detection: stand },
  { id: "w5-right-neg100", body: right(-1), detection: stand },
  { id: "w5-right-050", body: right(0.5), detection: stand },
  { id: "w5-right-neg050", body: right(-0.5), detection: stand },
  { id: "w5-right-tiny", body: right(-0.01), detection: stand },
  { id: "w5-pair-100", body: PAIR, detection: stand },
  { id: "w5-pair-neg100", body: both(-1, -1), detection: stand },
  { id: "w5-pair-050", body: both(0.5, 0.5), detection: stand },
  { id: "w5-asym-100", body: ASYM, detection: stand },
  { id: "w5-asym-mixed", body: both(-0.3, 0.8), detection: stand },
  { id: "w5-asym-other-way", body: both(0.5, -1), detection: stand },
  { id: "w5-over-range", body: both(1.5, -2), detection: stand },
  { id: "w5-linked-false", body: { ...both(1, 0.5), waistContourLinked: false }, detection: stand },
  // The first waist contour (no waistContourVersion), and a version that is not 1 (TypeScript compares with === 1).
  { id: "w5-first-version-pair", body: { ...PAIR, ...FIRST }, detection: stand },
  { id: "w5-first-version-asym", body: { ...ASYM, ...FIRST }, detection: natural },
  { id: "w5-version-2-is-first", body: { ...PAIR, waistContourVersion: 2 }, detection: stand },
  // A pose that is not dyadic, on a 256 x 256 mask.
  { id: "w5-natural-pair", body: PAIR, detection: natural },
  { id: "w5-natural-asym", body: ASYM, detection: natural },
  { id: "w5-natural-neg", body: both(-1, 0.5), detection: natural },
  // With the lanes before it: row remaps, row shifts, body width (which reads the head), the blobs.
  { id: "w5-legs-height", body: { ...ASYM, legs: 1, height: 1 }, detection: stand },
  { id: "w5-torso-neck-waistlen", body: { ...PAIR, torso: -1, neckLength: -1, waistLength: 1 }, detection: stand },
  { id: "w5-torso-waistlen-pos", body: { ...ASYM, torso: 1, waistLength: -1 }, detection: natural },
  { id: "w5-bodywidth-pos", body: { ...PAIR, bodyWidth: 1 }, detection: stand },
  { id: "w5-bodywidth-neg", body: { ...ASYM, bodyWidth: -1 }, detection: stand },
  { id: "w5-blobs", body: { ...ASYM, ...BLOBS }, detection: stand },
  { id: "w5-blobs-pair", body: { ...PAIR, chest: 1, pelvis: 1 }, detection: natural },
  { id: "w5-all-lanes", body: { ...OTHER_LANES, ...BLOBS, ...ASYM }, detection: stand },
  { id: "w5-all-lanes-neg", body: { ...OTHER_LANES, ...BLOBS, bodyWidth: -1, torso: -1, legs: 0.5, ...both(-1, -1) }, detection: natural },
  // Early returns: no detection, no pose, no mask, two people, two faces, and the zero sliders that return before anything is read.
  { id: "w5-nodetect", body: ASYM, detection: null },
  { id: "w5-no-pose", body: ASYM, detection: synthetic("waist-no-pose") },
  { id: "w5-empty-poses", body: ASYM, detection: synthetic("waist-empty-poses") },
  { id: "w5-two-poses", body: ASYM, detection: synthetic("waist-two-poses") },
  { id: "w5-two-faces", body: ASYM, detection: synthetic("waist-two-faces") },
  { id: "w5-two-faces-bodywidth", body: { ...ASYM, bodyWidth: 1 }, detection: synthetic("waist-two-faces") },
  { id: "w5-two-faces-no-mask", body: ASYM, detection: synthetic("waist-two-faces-nosegment") },
  { id: "w5-no-faces", body: ASYM, detection: synthetic("waist-no-faces") },
  { id: "w5-faces-not-requested", body: ASYM, detection: synthetic("waist-faces-not-requested") },
  { id: "w5-pose-only", body: ASYM, detection: synthetic("waist-pose-only") },
  { id: "w5-no-mask", body: ASYM, detection: synthetic("waist-no-mask") },
  { id: "w5-background-only", body: ASYM, detection: synthetic("waist-background-only") },
  { id: "w5-all-person", body: ASYM, detection: synthetic("waist-all-person") },
  { id: "w5-decoys-only", body: ASYM, detection: synthetic("waist-decoys-only") },
  { id: "w5-zero-sliders-with-torso", body: { waistContourLeft: 0, waistContourRight: 0, torso: 1 }, detection: stand },
  { id: "w5-zero-sliders-no-map", body: both(0, 0), detection: stand },
  // Joints: hidden, borderline, undefined, infinite, on the unit square's edge, and mirrored.
  { id: "w5-hidden-left-shoulder", body: ASYM, detection: synthetic("waist-hidden-left-shoulder") },
  { id: "w5-hidden-right-shoulder", body: ASYM, detection: synthetic("waist-hidden-right-shoulder") },
  { id: "w5-hidden-left-hip", body: ASYM, detection: synthetic("waist-hidden-left-hip") },
  { id: "w5-hidden-right-hip", body: ASYM, detection: synthetic("waist-hidden-right-hip") },
  { id: "w5-visibility-edge", body: ASYM, detection: synthetic("waist-visibility-edge") },
  { id: "w5-visibility-just-below", body: ASYM, detection: synthetic("waist-visibility-just-below") },
  { id: "w5-no-visibility", body: ASYM, detection: synthetic("waist-no-visibility") },
  { id: "w5-visibility-infinite", body: ASYM, detection: synthetic("waist-visibility-infinite") },
  { id: "w5-x-on-one", body: ASYM, detection: synthetic("waist-x-on-one") },
  { id: "w5-x-just-under-one", body: ASYM, detection: synthetic("waist-x-just-under-one") },
  { id: "w5-x-on-zero", body: ASYM, detection: synthetic("waist-x-on-zero") },
  { id: "w5-x-tiny", body: ASYM, detection: synthetic("waist-x-tiny") },
  { id: "w5-y-on-zero", body: ASYM, detection: synthetic("waist-y-on-zero") },
  { id: "w5-y-tiny", body: ASYM, detection: synthetic("waist-y-tiny") },
  { id: "w5-y-on-one", body: ASYM, detection: synthetic("waist-y-on-one") },
  { id: "w5-y-just-under-one", body: ASYM, detection: synthetic("waist-y-just-under-one") },
  { id: "w5-near-right-edge", body: ASYM, detection: synthetic("waist-near-right-edge") },
  { id: "w5-near-left-edge", body: ASYM, detection: synthetic("waist-near-left-edge") },
  { id: "w5-near-right-edge-first", body: { ...PAIR, ...FIRST }, detection: synthetic("waist-near-right-edge") },
  { id: "w5-near-left-edge-first", body: { ...PAIR, ...FIRST }, detection: synthetic("waist-near-left-edge") },
  { id: "w5-near-left-edge-touching", body: ASYM, detection: synthetic("waist-near-left-edge-touching") },
  { id: "w5-near-right-edge-touching", body: ASYM, detection: synthetic("waist-near-right-edge-touching") },
  { id: "w5-swapped-sides", body: ASYM, detection: synthetic("waist-swapped-sides") },
  { id: "w5-swapped-shoulders", body: ASYM, detection: synthetic("waist-swapped-shoulders") },
  { id: "w5-swapped-sides-first", body: { ...ASYM, ...FIRST }, detection: synthetic("waist-swapped-sides") },
  // Pose limits, exactly on them and one step under or over.
  { id: "w5-span-008-exact", body: ASYM, detection: synthetic("waist-span-008-exact") },
  { id: "w5-span-008-below", body: ASYM, detection: synthetic("waist-span-008-below") },
  { id: "w5-torso-006-exact", body: ASYM, detection: synthetic("waist-torso-006-exact") },
  { id: "w5-torso-006-below", body: ASYM, detection: synthetic("waist-torso-006-below") },
  { id: "w5-torso-07-exact", body: ASYM, detection: synthetic("waist-torso-07-exact") },
  { id: "w5-torso-07-above", body: ASYM, detection: synthetic("waist-torso-07-above") },
  { id: "w5-hips-0035-exact", body: ASYM, detection: synthetic("waist-hips-0035-exact") },
  { id: "w5-hips-0035-below", body: ASYM, detection: synthetic("waist-hips-0035-below") },
  // Mask sizes.
  { id: "w5-mask-256", body: ASYM, detection: synthetic("waist-mask-256") },
  { id: "w5-mask-64x48", body: ASYM, detection: synthetic("waist-mask-64x48") },
  { id: "w5-mask-48x96", body: ASYM, detection: synthetic("waist-mask-48x96") },
  { id: "w5-mask-37x101", body: ASYM, detection: synthetic("waist-mask-37x101") },
  { id: "w5-mask-1x1", body: ASYM, detection: synthetic("waist-mask-1x1") },
  { id: "w5-mask-2x2", body: ASYM, detection: synthetic("waist-mask-2x2") },
  { id: "w5-mask-1x32", body: ASYM, detection: synthetic("waist-mask-1x32") },
  { id: "w5-mask-32x1", body: ASYM, detection: synthetic("waist-mask-32x1") },
  { id: "w5-mask-16x8", body: ASYM, detection: synthetic("waist-mask-16x8") },
  { id: "w5-center-cell-floor", body: ASYM, detection: synthetic("waist-center-cell-floor") },
  { id: "w5-mask-high-4rows", body: ASYM, detection: synthetic("waist-mask-high-4rows") },
  { id: "w5-mask-low-4rows", body: ASYM, detection: synthetic("waist-mask-low-4rows") },
  { id: "w5-mask-high-4rows-far", body: ASYM, detection: synthetic("waist-mask-high-4rows-far") },
  { id: "w5-mask-low-4rows-far", body: ASYM, detection: synthetic("waist-mask-low-4rows-far") },
  { id: "w5-mask-200-exact-row", body: ASYM, detection: synthetic("waist-mask-200-exact-row") },
  // Window rows, the rounded half-height, and the medians (odd, even, tied).
  { id: "w5-round-tie", body: ASYM, detection: synthetic("waist-round-tie") },
  { id: "w5-round-tie-even", body: ASYM, detection: synthetic("waist-round-tie-even") },
  { id: "w5-round-tie-paired", body: ASYM, detection: synthetic("waist-round-tie-paired") },
  { id: "w5-stairs", body: ASYM, detection: synthetic("waist-stairs") },
  { id: "w5-stairs-first", body: { ...PAIR, ...FIRST }, detection: synthetic("waist-stairs") },
  // Planes and the 0.6 and 0.45 limits (f32 cells compared as f64).
  { id: "w5-clothes-over-skin", body: ASYM, detection: synthetic("waist-clothes-over-skin") },
  { id: "w5-clothes-partial", body: ASYM, detection: synthetic("waist-clothes-partial") },
  { id: "w5-clothes-weak", body: ASYM, detection: synthetic("waist-clothes-weak") },
  { id: "w5-clothes-sure", body: ASYM, detection: synthetic("waist-clothes-sure") },
  { id: "w5-skin-weak", body: ASYM, detection: synthetic("waist-skin-weak") },
  { id: "w5-skin-sure", body: ASYM, detection: synthetic("waist-skin-sure") },
  { id: "w5-below-before-above", body: ASYM, detection: synthetic("waist-below-before-above") },
  { id: "w5-above-when-no-below", body: ASYM, detection: synthetic("waist-above-when-no-below") },
  { id: "w5-plane-outside-window", body: ASYM, detection: synthetic("waist-plane-outside-window") },
  { id: "w5-rows-alternate", body: ASYM, detection: synthetic("waist-rows-alternate") },
  { id: "w5-mask-nan", body: ASYM, detection: synthetic("waist-mask-nan") },
  { id: "w5-edge-045", body: ASYM, detection: synthetic("waist-edge-045") },
  // Span limits (a quarter and one and a half torso widths) and the edge checks.
  { id: "w5-span-quarter-exact", body: ASYM, detection: synthetic("waist-span-quarter-exact") },
  { id: "w5-span-under-quarter", body: ASYM, detection: synthetic("waist-span-under-quarter") },
  { id: "w5-span-one-and-half-exact", body: ASYM, detection: synthetic("waist-span-one-and-half-exact") },
  { id: "w5-span-over-one-and-half", body: ASYM, detection: synthetic("waist-span-over-one-and-half") },
  { id: "w5-left-before-centre", body: ASYM, detection: synthetic("waist-left-before-centre") },
  { id: "w5-left-at-centre", body: ASYM, detection: synthetic("waist-left-at-centre") },
  { id: "w5-touches-left-edge", body: ASYM, detection: synthetic("waist-touches-left-edge") },
  { id: "w5-touches-right-edge", body: ASYM, detection: synthetic("waist-touches-right-edge") },
  // Compatibility beside the contour: the jaw route and the excluded fields (-4).
  { id: "w5-reject-waistleft", body: { ...ASYM, waistLeft: 0.2 }, detection: stand },
  { id: "w5-reject-waistright", body: { ...PAIR, waistRight: -0.2 }, detection: stand },
  { id: "w5-asym-with-jaw", body: ASYM, faceValues: { jaw: 20 }, detection: stand },
  { id: "w5-reject-keepheight", body: { ...ASYM, keepHeight: true }, detection: stand },
  { id: "w5-reject-bodywidth-version1", body: { ...ASYM, bodyWidth: 0.5, bodyWidthVersion: 1 }, detection: stand },
  { id: "w5-reject-old-leg-path", body: { ...ASYM, thigh: 0.5, legWidthVersion: undefined }, detection: stand },
  // G3 photos (output/retouch-golden/detect): not in npm test. A4, A5, B4, B5 and the two full-body photos have a waist frame; the
  // others have none (hips not seen, two faces, no pose) and must come back as the plain map.
  { id: "w5-photo-standing-asym", body: ASYM, detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-pair", body: PAIR, detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-pair-neg", body: both(-1, -1), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-left-100", body: left(1), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-left-neg100", body: left(-1), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-right-100", body: right(1), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-right-neg100", body: right(-1), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-mid", body: both(0.5, -0.25), detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-first-version", body: { ...ASYM, ...FIRST }, detection: bin("juri-fullbody-standing") },
  { id: "w5-photo-standing-other-lanes", body: { ...OTHER_LANES, ...BLOBS, ...ASYM }, detection: bin("juri-fullbody-standing", true) },
  { id: "w5-photo-standing-legs-torso", body: { ...PAIR, legs: 1, torso: -1, waistLength: 1 }, detection: bin("juri-fullbody-standing", true) },
  { id: "w5-photo-seated-asym", body: ASYM, detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-pair", body: PAIR, detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-pair-neg", body: both(-1, -1), detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-left-100", body: left(1), detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-right-neg100", body: right(-1), detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-first-version", body: { ...PAIR, ...FIRST }, detection: bin("juri-fullbody-seated") },
  { id: "w5-photo-seated-other-lanes", body: { ...OTHER_LANES, ...BLOBS, ...both(-0.5, 1) }, detection: bin("juri-fullbody-seated", true) },
  { id: "w5-photo-a4-asym", body: ASYM, detection: bin("A4") },
  { id: "w5-photo-a4-pair-neg", body: both(-1, -1), detection: bin("A4") },
  { id: "w5-photo-a5-asym", body: ASYM, detection: bin("A5") },
  { id: "w5-photo-a5-pair", body: PAIR, detection: bin("A5") },
  { id: "w5-photo-b4-pair", body: PAIR, detection: bin("B4") },
  { id: "w5-photo-b4-asym", body: both(-1, 1), detection: bin("B4") },
  { id: "w5-photo-b5-pair-neg", body: both(-1, -1), detection: bin("B5") },
  { id: "w5-photo-b5-mid", body: both(0.5, 0.5), detection: bin("B5") },
  ...["A1", "A2", "A3", "A6", "B1", "B2", "B3", "B6", "juri-frontal", "juri-fullbody-seated-orient6", "xiaolan-frontal"].map((id) => (
    { id: `w5-photo-${id.toLowerCase()}-asym`, body: ASYM, detection: bin(id) })),
];

/** What npm test rebuilds (about 2 ms a case, except the blob cases at 60 to 400 ms, which only runWarp builds): the sliders, the first version, the pose limits and the mask limits, the early returns. */
const QUICK = new Set([
  "w5-left-100", "w5-right-neg100", "w5-pair-050", "w5-asym-mixed", "w5-first-version-pair", "w5-version-2-is-first", "w5-natural-asym",
  "w5-torso-neck-waistlen", "w5-bodywidth-pos", "w5-nodetect", "w5-no-pose", "w5-two-poses", "w5-two-faces", "w5-two-faces-bodywidth",
  "w5-no-mask", "w5-hidden-left-hip", "w5-visibility-edge", "w5-visibility-just-below", "w5-no-visibility", "w5-x-on-one", "w5-x-just-under-one",
  "w5-swapped-sides", "w5-span-008-exact", "w5-span-008-below", "w5-torso-006-exact", "w5-torso-006-below", "w5-torso-07-exact", "w5-torso-07-above",
  "w5-hips-0035-exact", "w5-hips-0035-below", "w5-mask-1x1", "w5-mask-37x101", "w5-mask-low-4rows", "w5-round-tie", "w5-round-tie-even", "w5-stairs",
  "w5-clothes-over-skin", "w5-clothes-weak", "w5-skin-sure", "w5-below-before-above", "w5-mask-nan", "w5-edge-045", "w5-span-quarter-exact",
  "w5-span-one-and-half-exact", "w5-span-over-one-and-half", "w5-left-at-centre", "w5-left-before-centre", "w5-zero-sliders-with-torso",
  "w5-reject-waistleft", "w5-asym-with-jaw",
]);
const unknown = [...QUICK].filter((id) => !ALL_CASES.some((def) => def.id === id));
if (unknown.length) throw new Error(`casesW5.mjs: QUICK names no case: ${unknown.join(", ")}`);

export const W5_CASES = ALL_CASES.map((def) => ({ ...def, runWarpOnly: !QUICK.has(def.id) }));
