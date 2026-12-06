// W4 cases (local body keys: bodyBlobs.ts applyBodyBlobs; shoulder, trapezius, neckWidth, chest, pelvis, arm, and thigh and shank
// on `legWidthVersion: 1`, which DEFAULT_BODY has). The lane reads the first pose (all of 11..16 and 23..28 with their visibility)
// and the image size, never the faces or the mask. Synthetic detections run in npm test (the real face is only there so that
// bodyWidth, which is mixed in by some cases, has a head); photo cases (`{ bin }`, output/retouch-golden/detect) run in runWarp.mjs and
// extractWarp.mjs only. Of the synthetic ones only the QUICK list at the end is rebuilt by npm test (the TypeScript engine takes about
// 60 ms a case and 420 ms where the fold guard bisects); the rest carry `runWarpOnly` (plan 6.6). Case shape: see casesW2.mjs.
// Boundary cases use a 1024 x 1024 image and joint positions that are exact binary fractions (pixel positions that are integers or
// k / 1024), so that "exactly 1 px" and "exactly 0.6" are exactly that in every arithmetic step.
import { bodyMask, bodyPose, faceAt, point } from "./casesW3.mjs";

const HEAD = faceAt(0.5, 0.11);
export const ARMS_DOWN = { 13: point(0.65, 0.39, 0.97), 14: point(0.355, 0.39, 0.97), 15: point(0.665, 0.52, 0.96), 16: point(0.34, 0.52, 0.96) };
/** Arms straight out: both forearms exactly horizontal (the frame's `eu.x` is 0 there). */
const T_POSE = { 13: point(0.82, 0.25, 0.97), 14: point(0.18, 0.25, 0.97), 15: point(0.95, 0.25, 0.96), 16: point(0.05, 0.25, 0.96) };
/** Wide shoulders over narrow hips with the hands low: the blobs of both sides and of the arms overlap, so the fold guard acts. */
const OVERLAP = {
  11: point(0.707, 0.25, 0.97), 12: point(0.293, 0.25, 0.97), 13: point(0.767, 0.368, 0.95), 14: point(0.216, 0.39, 0.95),
  15: point(0.784, 0.559, 0.95), 16: point(0.284, 0.487, 0.95), 23: point(0.669, 0.52, 0.96), 24: point(0.331, 0.52, 0.96),
};

const result = ({ faces = [HEAD], poses, mask = null, size = [1000, 1500] }) => ({
  imageId: "synthetic", original: { width: size[0], height: size[1] }, input: { width: size[0], height: size[1] },
  kinds: [...(faces ? ["face"] : []), ...(poses ? ["pose"] : []), ...(mask ? ["segmentation"] : [])],
  faces, poses, segmentation: mask,
});
const person = (edit = {}) => bodyPose(HEAD, { ...ARMS_DOWN, ...edit });
const standing = (edit, extra) => result({ poses: [person(edit)], mask: bodyMask(), ...extra });
const EDGE = 0.6;
const JUST_BELOW = 0.5999999999999999;
const withVisibility = (indices, visibility) => Object.fromEntries(indices.map((index) => [index, point(person()[index].x, person()[index].y, visibility)]));
const noVisibility = (indices) => Object.fromEntries(indices.map((index) => [index, point(person()[index].x, person()[index].y)]));
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

/** 1024 x 1024 image, pixel (px, py) as an exact fraction. */
const px = (x, y, visibility = 0.97) => point(x / 1024, y / 1024, visibility);
/** Shoulders `span` pixels apart (an exact binary fraction), the right one at pixel x 512. */
const exact = (edit) => result({ faces: null, size: [1024, 1024], poses: [bodyPose(HEAD, { 11: px(640, 256), 12: px(384, 256), ...ARMS_DOWN, ...edit })] });

export const W4_SYNTHETIC = {
  "blob-standing": () => standing(),
  "blob-pose-only": () => result({ faces: null, poses: [person()] }),
  "blob-no-pose": () => result({ poses: null, mask: bodyMask() }),
  "blob-empty-poses": () => result({ poses: [], mask: bodyMask() }),
  "blob-no-mask": () => standing({}, { mask: null }),
  "blob-tpose": () => standing(T_POSE),
  "blob-overlap": () => standing(OVERLAP),
  // Front-camera mirror frame: the left joints (11, 13, 15, 23, ...) sit at the smaller x.
  "blob-swapped-sides": () => standing(Object.fromEntries(Object.entries(person()).map(([index, p]) => [index, point(1 - p.x, p.y, p.visibility)]))),
  "blob-no-visibility": () => standing(noVisibility(JOINTS)),
  "blob-visibility-edge": () => standing(withVisibility(JOINTS, EDGE)),
  "blob-visibility-just-below": () => standing(withVisibility(JOINTS, JUST_BELOW)),
  "blob-arms-edge-only": () => standing(withVisibility([13, 14, 15, 16], EDGE)),
  "blob-arms-just-below": () => standing(withVisibility([13, 14, 15, 16], JUST_BELOW)),
  "blob-hidden-shoulder": () => standing(withVisibility([11], 0.59)),
  "blob-hidden-elbow": () => standing(withVisibility([13], 0.59)),
  "blob-hidden-wrist": () => standing(withVisibility([16], 0.59)),
  "blob-hidden-hip": () => standing(withVisibility([24], 0.59)),
  "blob-hidden-knee": () => standing(withVisibility([25], 0.59)),
  "blob-hidden-ankle": () => standing(withVisibility([28], 0.59)),
  "blob-hidden-legs": () => standing(withVisibility([25, 26, 27, 28], 0.1)),
  // Only the first pose is read: the second one is a whole other person, the first one has a hidden shoulder in the last case.
  "blob-two-people": () => result({ poses: [person(), person({ 11: point(0.27, 0.4, 0.98), 12: point(0.13, 0.4, 0.97), 23: point(0.25, 0.7, 0.9), 24: point(0.15, 0.7, 0.9) })], mask: bodyMask() }),
  "blob-two-people-first-hidden": () => result({ poses: [person(withVisibility([12], 0.2)), person()], mask: bodyMask() }),
  // The shoulder span is 2 px (h exactly 1: no blob), 2 px and one 1/1024 more (h just over 1: the shoulder blobs sit on a map cell).
  "blob-span-exactly-2px": () => exact({ 11: px(514, 257), 12: px(512, 257) }),
  "blob-span-just-over-2px": () => exact({ 11: px(514 + 1 / 1024, 257), 12: px(512, 257) }),
  // The upper arm is 1 px long (no shoulder-elbow blob), 1 px and 1/1024 more, and the forearm is 1 px long.
  "blob-upper-arm-exactly-1px": () => exact({ 13: px(640, 257) }),
  "blob-upper-arm-just-over-1px": () => exact({ 13: px(640, 257 + 1 / 1024) }),
  "blob-forearm-exactly-1px": () => exact({ 13: px(660, 380), 15: px(660, 381) }),
  "blob-forearm-just-over-1px": () => exact({ 13: px(660, 380), 15: px(660, 381 + 1 / 1024) }),
  // Wide shoulders, so the blobs reach past the image edge (1000 x 1500, map 256 x 512 cells; positions are pixels of a 1024 grid, as px). A guard that stops
  // one cell short of the map edge reads another scale here. Both arms point straight out and the wrists are at the edges: the fold
  // guard's lowest Jacobian is in the last cell column (x 254).
  "blob-edge-right": () => result({ faces: null, poses: [person({ 11: px(949, 329), 12: px(31, 329), 13: px(972, 330), 14: px(52, 329), 15: px(1016, 330), 16: px(8, 330), 23: px(681, 609), 24: px(282, 551) })] }),
  // The person sits low in the frame, the hips, knees and ankles at the bottom edge: the lowest Jacobian is in the last cell row (y 510).
  "blob-edge-bottom": () => result({ faces: null, poses: [person({
    11: px(906, 583), 12: px(190, 583), 13: px(1001, 605), 14: px(189, 584), 15: px(838, 682), 16: px(234, 720),
    23: px(674, 879), 24: px(422, 879), 25: px(598, 1003), 26: px(415, 1003), 27: px(844, 1014), 28: px(496, 1014),
  })] }),
};

const stand = { synthetic: "blob-standing" };
const ALL8 = { shoulder: 1, trapezius: 1, neckWidth: 1, chest: 1, pelvis: 1, arm: 1, thigh: 1, shank: 1 };
const ALL8_NEG = { shoulder: 1, trapezius: 1, neckWidth: 1, chest: -1, pelvis: 1, arm: -1, thigh: -1, shank: -1 };
const ALL8_HALF = { shoulder: 0.5, trapezius: 0.5, neckWidth: 0.5, chest: -0.5, pelvis: 0.5, arm: 0.5, thigh: -0.5, shank: 0.5 };
const OTHER_LANES = { legs: 1, height: 1, torso: 1, neckLength: 1, waistLength: 1, bodyWidth: 1 };
const bin = (id, boundaries) => ({ bin: id, ...(boundaries ? { boundaries } : {}) });
const synthetic = (name) => ({ synthetic: name });

const ALL_CASES = [
  // The first four keys draw one mirrored blob at the shoulders; unipolar keys only have a positive end.
  { id: "w4-shoulder-100", body: { shoulder: 1 }, detection: stand },
  { id: "w4-shoulder-050", body: { shoulder: 0.5 }, detection: stand },
  { id: "w4-trapezius-100", body: { trapezius: 1 }, detection: stand },
  { id: "w4-trapezius-050", body: { trapezius: 0.5 }, detection: stand },
  { id: "w4-neckwidth-100", body: { neckWidth: 1 }, detection: stand },
  { id: "w4-neckwidth-050", body: { neckWidth: 0.5 }, detection: stand },
  { id: "w4-chest-100", body: { chest: 1 }, detection: stand },
  { id: "w4-chest-neg100", body: { chest: -1 }, detection: stand },
  { id: "w4-chest-050", body: { chest: 0.5 }, detection: stand },
  { id: "w4-chest-neg050", body: { chest: -0.5 }, detection: stand },
  { id: "w4-chest-tiny", body: { chest: 0.01 }, detection: stand },
  { id: "w4-chest-tiny-neg", body: { chest: -0.01 }, detection: stand },
  { id: "w4-pelvis-100", body: { pelvis: 1 }, detection: stand },
  { id: "w4-pelvis-050", body: { pelvis: 0.5 }, detection: stand },
  { id: "w4-arm-100", body: { arm: 1 }, detection: stand },
  { id: "w4-arm-neg100", body: { arm: -1 }, detection: stand },
  { id: "w4-arm-050", body: { arm: 0.5 }, detection: stand },
  { id: "w4-arm-neg050", body: { arm: -0.5 }, detection: stand },
  { id: "w4-thigh-100", body: { thigh: 1 }, detection: stand },
  { id: "w4-thigh-neg100", body: { thigh: -1 }, detection: stand },
  { id: "w4-thigh-050", body: { thigh: 0.5 }, detection: stand },
  { id: "w4-thigh-neg050", body: { thigh: -0.5 }, detection: stand },
  { id: "w4-shank-100", body: { shank: 1 }, detection: stand },
  { id: "w4-shank-neg100", body: { shank: -1 }, detection: stand },
  { id: "w4-shank-050", body: { shank: 0.5 }, detection: stand },
  { id: "w4-shank-neg050", body: { shank: -0.5 }, detection: stand },
  // All eight keys at once, at both ends and in the middle; the unipolar keys do not go negative.
  { id: "w4-all8-100", body: ALL8, detection: stand },
  { id: "w4-all8-neg", body: ALL8_NEG, detection: stand },
  { id: "w4-all8-050", body: ALL8_HALF, detection: stand },
  // Clamps of an out-of-range recipe value, and a negative unipolar value (clamped to 0: draws nothing, no map).
  { id: "w4-chest-over-range", body: { chest: 1.5 }, detection: stand },
  { id: "w4-arm-under-range", body: { arm: -2 }, detection: stand },
  { id: "w4-shoulder-over-range", body: { shoulder: 2 }, detection: stand },
  { id: "w4-shoulder-neg050", body: { shoulder: -0.5 }, detection: stand },
  { id: "w4-all8-unipolar-neg", body: { shoulder: -1, trapezius: -1, neckWidth: -1, pelvis: -1 }, detection: stand },
  // With the lanes around it: legs, height, torso, neck and waist length move the map the blobs read; bodyWidth reads the result.
  { id: "w4-all8-other-lanes", body: { ...ALL8, ...OTHER_LANES }, detection: stand },
  { id: "w4-all8-neg-other-lanes", body: { ...ALL8_NEG, ...OTHER_LANES, torso: -1, legs: 0.5 }, detection: stand },
  { id: "w4-chest-legs-height", body: { chest: 1, legs: 1, height: 1 }, detection: stand },
  { id: "w4-arm-torso-neck-waistlen", body: { arm: -1, torso: 1, neckLength: -1, waistLength: 1 }, detection: stand },
  { id: "w4-shoulder-bodywidth", body: { shoulder: 1, bodyWidth: -1 }, detection: stand },
  { id: "w4-pelvis-bodywidth-neg", body: { pelvis: 1, bodyWidth: 1, waist: 0.6, feet: 0.95 }, detection: stand },
  { id: "w4-all8-old-torso-neck", body: { ...ALL8, torso: 1, neckLength: 1, torsoVersion: undefined, neckLengthVersion: undefined }, detection: stand },
  // A map the earlier lanes have already folded (min Jacobian 0.03 < 0.25): the guard then keeps what the map had, not 0.25.
  { id: "w4-prefolded-chest-neg", body: { chest: -1, torso: -1, neckLength: -1, waistLength: -1, legs: 1, height: 1 }, detection: stand },
  { id: "w4-prefolded-all8", body: { ...ALL8, torso: -1, neckLength: -1, waistLength: -1, legs: 1, height: 1 }, detection: stand },
  // The fold guard: blobs of both sides and of the arms overlap on this pose and the summed move would fold the map.
  { id: "w4-fold-all8", body: ALL8, detection: synthetic("blob-overlap") },
  { id: "w4-overlap-all8-neg", body: ALL8_NEG, detection: synthetic("blob-overlap") },
  { id: "w4-fold-arm-pelvis", body: { arm: 1, pelvis: 1 }, detection: synthetic("blob-overlap") },
  { id: "w4-overlap-half", body: ALL8_HALF, detection: synthetic("blob-overlap") },
  { id: "w4-overlap-chest-neg100", body: { chest: -1 }, detection: synthetic("blob-overlap") },
  { id: "w4-fold-all8-other-lanes", body: { ...ALL8, ...OTHER_LANES }, detection: synthetic("blob-overlap") },
  // No pose, so no blob: the map is the earlier lanes' map (the identity map when nothing else is on).
  { id: "w4-all8-nodetect", body: ALL8, detection: null },
  { id: "w4-all8-legs-nodetect", body: { ...ALL8, legs: 1 }, detection: null },
  { id: "w4-all8-no-pose", body: ALL8, detection: synthetic("blob-no-pose") },
  { id: "w4-all8-empty-poses", body: ALL8, detection: synthetic("blob-empty-poses") },
  // Pose edges: T pose (forearms exactly horizontal), mirrored sides, no mask, no faces, no visibility, a second person.
  { id: "w4-all8-tpose", body: ALL8, detection: synthetic("blob-tpose") },
  { id: "w4-all8-neg-tpose", body: ALL8_NEG, detection: synthetic("blob-tpose") },
  { id: "w4-all8-swapped-sides", body: ALL8_NEG, detection: synthetic("blob-swapped-sides") },
  { id: "w4-arm-swapped-sides", body: { arm: 1 }, detection: synthetic("blob-swapped-sides") },
  { id: "w4-all8-no-mask", body: ALL8, detection: synthetic("blob-no-mask") },
  { id: "w4-all8-pose-only", body: ALL8, detection: synthetic("blob-pose-only") },
  { id: "w4-all8-no-visibility", body: ALL8, detection: synthetic("blob-no-visibility") },
  { id: "w4-all8-two-people", body: ALL8_NEG, detection: synthetic("blob-two-people") },
  { id: "w4-all8-two-people-first-hidden", body: ALL8, detection: synthetic("blob-two-people-first-hidden") },
  // Visibility: exactly 0.6 is seen, just below is not; a joint under it takes its own blobs away and no others.
  { id: "w4-all8-visibility-edge", body: ALL8, detection: synthetic("blob-visibility-edge") },
  { id: "w4-all8-visibility-just-below", body: ALL8, detection: synthetic("blob-visibility-just-below") },
  { id: "w4-arm-edge-only", body: { arm: 1 }, detection: synthetic("blob-arms-edge-only") },
  { id: "w4-arm-just-below", body: { arm: 1 }, detection: synthetic("blob-arms-just-below") },
  { id: "w4-all8-hidden-shoulder", body: ALL8, detection: synthetic("blob-hidden-shoulder") },
  { id: "w4-all8-hidden-elbow", body: ALL8, detection: synthetic("blob-hidden-elbow") },
  { id: "w4-all8-hidden-wrist", body: ALL8, detection: synthetic("blob-hidden-wrist") },
  { id: "w4-all8-hidden-hip", body: ALL8, detection: synthetic("blob-hidden-hip") },
  { id: "w4-all8-hidden-knee", body: ALL8, detection: synthetic("blob-hidden-knee") },
  { id: "w4-all8-hidden-ankle", body: ALL8, detection: synthetic("blob-hidden-ankle") },
  { id: "w4-all8-hidden-legs", body: ALL8_NEG, detection: synthetic("blob-hidden-legs") },
  // Size boundaries (1024 x 1024 image, exact fractions): a shoulder span of exactly 2 px and a segment of exactly 1 px draw nothing.
  { id: "w4-span-exactly-2px", body: { shoulder: 1, trapezius: 1 }, detection: synthetic("blob-span-exactly-2px") },
  { id: "w4-span-just-over-2px", body: { shoulder: 1, trapezius: 1 }, detection: synthetic("blob-span-just-over-2px") },
  { id: "w4-upper-arm-exactly-1px", body: { arm: 1 }, detection: synthetic("blob-upper-arm-exactly-1px") },
  { id: "w4-upper-arm-just-over-1px", body: { arm: 1 }, detection: synthetic("blob-upper-arm-just-over-1px") },
  { id: "w4-forearm-exactly-1px", body: { arm: -1 }, detection: synthetic("blob-forearm-exactly-1px") },
  { id: "w4-forearm-just-over-1px", body: { arm: -1 }, detection: synthetic("blob-forearm-just-over-1px") },
  // thigh and shank draw as blobs only on legWidthVersion 1; another version (or none) is the old leg path, refused unless the value is 0.
  { id: "w4-reject-thigh-no-version", body: { thigh: 0.5, legWidthVersion: undefined }, detection: stand },
  { id: "w4-reject-shank-no-version", body: { shank: -0.5, legWidthVersion: undefined }, detection: stand },
  { id: "w4-reject-thigh-version2", body: { chest: 0.5, thigh: 0.5, legWidthVersion: 2 }, detection: stand },
  { id: "w4-no-version-zero-legs", body: { chest: 1, legWidthVersion: undefined }, detection: stand },
  { id: "w4-version2-zero-legs", body: { arm: 1, legWidthVersion: 2 }, detection: stand },
  // An old waist key is still refused beside the blob keys.
  { id: "w4-reject-waistleft", body: { chest: 1, waistLeft: 0.5 }, detection: stand },
  // The fold guard's lowest Jacobian in the last cell column and the last cell row of the map (see the detections above).
  { id: "w4-edge-right-all8", body: ALL8, detection: synthetic("blob-edge-right") },
  { id: "w4-edge-bottom-all8", body: ALL8, detection: synthetic("blob-edge-bottom") },
  // G3 photos (output/retouch-golden/detect): not in npm test.
  { id: "w4-photo-standing-shoulder-100", body: { shoulder: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-trapezius-100", body: { trapezius: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-neckwidth-100", body: { neckWidth: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-chest-100", body: { chest: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-chest-neg100", body: { chest: -1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-pelvis-100", body: { pelvis: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-arm-100", body: { arm: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-arm-neg100", body: { arm: -1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-thigh-100", body: { thigh: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-thigh-neg100", body: { thigh: -1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-shank-100", body: { shank: 1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-shank-neg100", body: { shank: -1 }, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-all8-100", body: ALL8, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-all8-neg", body: ALL8_NEG, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-all8-050", body: ALL8_HALF, detection: bin("juri-fullbody-standing") },
  { id: "w4-photo-standing-all8-other-lanes", body: { ...ALL8_NEG, ...OTHER_LANES }, detection: bin("juri-fullbody-standing", true) },
  { id: "w4-photo-seated-all8-100", body: ALL8, detection: bin("juri-fullbody-seated") },
  { id: "w4-photo-seated-all8-neg", body: ALL8_NEG, detection: bin("juri-fullbody-seated") },
  { id: "w4-photo-seated-arm-neg100", body: { arm: -1 }, detection: bin("juri-fullbody-seated") },
  { id: "w4-photo-seated-thigh-100", body: { thigh: 1 }, detection: bin("juri-fullbody-seated") },
  { id: "w4-photo-seated-all8-other-lanes", body: { ...ALL8_HALF, ...OTHER_LANES }, detection: bin("juri-fullbody-seated", true) },
  { id: "w4-photo-a6-all8-100", body: ALL8, detection: bin("A6") },
  { id: "w4-photo-a6-all8-neg", body: ALL8_NEG, detection: bin("A6") },
  { id: "w4-photo-b6-all8-100", body: ALL8, detection: bin("B6") },
  { id: "w4-photo-b6-all8-neg", body: ALL8_NEG, detection: bin("B6") },
  { id: "w4-photo-a4-all8-050", body: ALL8_HALF, detection: bin("A4") },
  { id: "w4-photo-a5-all8-neg", body: ALL8_NEG, detection: bin("A5") },
  { id: "w4-photo-b4-all8-100", body: ALL8, detection: bin("B4") },
  { id: "w4-photo-b5-all8-050", body: ALL8_HALF, detection: bin("B5") },
  { id: "w4-photo-frontal-all8-100", body: ALL8, detection: bin("juri-frontal") },
  { id: "w4-photo-xiaolan-all8-neg", body: ALL8_NEG, detection: bin("xiaolan-frontal") },
];

/** What npm test rebuilds: each key once, all eight, the two fastest fold cases and the Jacobian floor, the size and visibility edges, the refusals and the no-pose cases. */
const QUICK = new Set([
  "w4-shoulder-100", "w4-trapezius-100", "w4-neckwidth-100", "w4-chest-100", "w4-pelvis-100", "w4-arm-neg100", "w4-thigh-100", "w4-shank-neg100",
  "w4-all8-100", "w4-fold-arm-pelvis", "w4-upper-arm-exactly-1px", "w4-prefolded-chest-neg",
  "w4-span-exactly-2px", "w4-span-just-over-2px", "w4-upper-arm-just-over-1px", "w4-forearm-exactly-1px", "w4-forearm-just-over-1px",
  "w4-all8-visibility-edge", "w4-all8-visibility-just-below", "w4-arm-just-below",
  "w4-reject-thigh-no-version", "w4-reject-shank-no-version", "w4-reject-thigh-version2", "w4-reject-waistleft",
  "w4-all8-nodetect", "w4-all8-no-pose", "w4-all8-empty-poses", "w4-all8-hidden-shoulder", "w4-shoulder-neg050", "w4-all8-unipolar-neg",
]);
const unknown = [...QUICK].filter((id) => !ALL_CASES.some((def) => def.id === id));
if (unknown.length) throw new Error(`casesW4.mjs: QUICK names no case: ${unknown.join(", ")}`);

export const W4_CASES = ALL_CASES.map((def) => ({ ...def, runWarpOnly: !QUICK.has(def.id) }));
