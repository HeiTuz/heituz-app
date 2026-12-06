// W3 cases (whole-body shape: bodyWidth.ts applyBodyWidth, bodyWidthVersion 2). The lane reads pose points 0 (nose), 11, 12
// (shoulders), 23, 24 (hips) with their visibility, and the face landmarks (the head it spares). Synthetic detections run in npm test
// and are built from the repo's real face (tests/_retouchFaceRealFixture.ts realLandmarks) shrunk onto a full-body pose; photo cases
// (`{ bin }`, output/retouch-golden/detect) run in runWarp.mjs and extractWarp.mjs only. Case shape: see casesW2.mjs.
// The segmentation mask is in some detections on purpose: the TypeScript engine reads it only for the waist and leg regions, which
// the core never accepts (waistLeft, waistRight and the old leg path are refused), so a mask must change nothing.
import { realLandmarks } from "../../tests/_retouchFaceRealFixture.ts";

export const point = (x, y, visibility) => ({ x, y, z: 0, ...(visibility === undefined ? {} : { visibility }) });

const REAL_BOX = { cx: 0.5272, cy: 0.3994 };
/** The real 478-point face shrunk by `scale` and moved so that its centre is at (cx, cy). */
export const faceAt = (cx, cy, scale = 0.2) => realLandmarks.map((p) => ({ x: cx + (p.x - REAL_BOX.cx) * scale, y: cy + (p.y - REAL_BOX.cy) * scale, z: 0 }));

/** A standing person; points 15..22 and 29..32 are low-visibility filler. `nose` is the face's nose tip unless edited. */
export function bodyPose(face, edit = {}) {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0.1));
  const nose = face[1];
  const set = {
    0: point(nose.x, nose.y, 0.99), 11: point(0.62, 0.252, 0.98), 12: point(0.385, 0.248, 0.97),
    23: point(0.575, 0.52, 0.96), 24: point(0.43, 0.523, 0.95), 25: point(0.585, 0.72, 0.9), 26: point(0.42, 0.72, 0.9),
    27: point(0.59, 0.91, 0.9), 28: point(0.41, 0.91, 0.9), ...edit,
  };
  for (const [index, value] of Object.entries(set)) pose[Number(index)] = value;
  return pose;
}

/** A small mask: person (class 2) inside a box, background (class 0) outside. */
export function bodyMask(size = 32) {
  const classes = Array.from({ length: 6 }, () => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const inside = x / size > 0.3 && x / size < 0.7 && y / size > 0.05 && y / size < 0.95;
    classes[inside ? 2 : 0][y * size + x] = 1;
  }
  return { width: size, height: size, classes };
}

const detection = ({ faces, poses, mask = null }) => ({
  imageId: "synthetic", original: { width: 1000, height: 1500 }, input: { width: 1000, height: 1500 },
  kinds: [...(faces ? ["face"] : []), ...(poses ? ["pose"] : []), ...(mask ? ["segmentation"] : [])],
  faces, poses, segmentation: mask,
});

const HEAD = faceAt(0.5, 0.11);
const standing = (edit, mask = bodyMask()) => detection({ faces: [HEAD], poses: [bodyPose(HEAD, edit)], mask });
const shifted = (dx) => ({ 11: point(0.62 + dx, 0.252, 0.98), 12: point(0.385 + dx, 0.248, 0.97), 23: point(0.575 + dx, 0.52, 0.96), 24: point(0.43 + dx, 0.523, 0.95) });

export const W3_SYNTHETIC = {
  "body-standing": () => standing(),
  "body-pose-only": () => detection({ faces: null, poses: [bodyPose(HEAD)] }),
  "body-no-mask": () => standing({}, null),
  "body-no-pose": () => detection({ faces: [HEAD], poses: null, mask: bodyMask() }),
  "body-empty-poses": () => detection({ faces: [HEAD], poses: [], mask: bodyMask() }),
  "body-no-faces": () => detection({ faces: [], poses: [bodyPose(HEAD)], mask: bodyMask() }),
  "body-hidden-hip": () => standing({ 24: point(0.43, 0.523, 0.5) }),
  "body-hidden-shoulder": () => standing({ 11: point(0.62, 0.252, 0.59) }),
  "body-hidden-nose": () => standing({ 0: point(HEAD[1].x, HEAD[1].y, 0.3) }),
  // A turned head: the axis follows the nose by at most 10% of the shoulder span.
  "body-turned-head": () => standing({ 0: point(0.66, 0.12, 0.99) }),
  "body-turned-head-left": () => standing({ 0: point(0.36, 0.12, 0.99) }),
  "body-no-visibility": () => standing({ 0: point(HEAD[1].x, HEAD[1].y), 11: point(0.62, 0.252), 12: point(0.385, 0.248), 23: point(0.575, 0.52), 24: point(0.43, 0.523) }),
  "body-visibility-edge": () => standing({ 11: point(0.62, 0.252, 0.6), 12: point(0.385, 0.248, 0.6), 23: point(0.575, 0.52, 0.6), 24: point(0.43, 0.523, 0.6) }),
  // Front-camera mirror frame: the left shoulder and hip (11, 23) sit at the smaller x.
  "body-swapped-sides": () => standing({ 11: point(0.385, 0.248, 0.97), 12: point(0.62, 0.252, 0.98), 23: point(0.43, 0.523, 0.95), 24: point(0.575, 0.52, 0.96) }),
  "body-narrow-span": () => standing({ 11: point(0.505, 0.252, 0.98), 12: point(0.5, 0.248, 0.97) }),
  "body-near-edge": () => standing(shifted(0.42)),
  "body-off-image": () => standing(shifted(0.62)),
  "body-two-people": () => detection({
    faces: [HEAD], poses: [bodyPose(HEAD), bodyPose(faceAt(0.2, 0.3), { 11: point(0.27, 0.4, 0.98), 12: point(0.13, 0.4, 0.97), 23: point(0.25, 0.7, 0.9), 24: point(0.15, 0.7, 0.9) })], mask: bodyMask(),
  }),
  // Several faces: the head to spare is the one the seen nose sits in; no seen nose, or a nose in none of them, spares no head.
  "body-two-faces-nose-in-second": () => detection({ faces: [faceAt(0.15, 0.3), HEAD], poses: [bodyPose(HEAD)], mask: bodyMask() }),
  "body-two-faces-nose-in-first": () => detection({ faces: [HEAD, faceAt(0.15, 0.3)], poses: [bodyPose(HEAD)], mask: bodyMask() }),
  "body-two-faces-hidden-nose": () => detection({ faces: [HEAD, faceAt(0.15, 0.3)], poses: [bodyPose(HEAD, { 0: point(HEAD[1].x, HEAD[1].y, 0.3) })], mask: bodyMask() }),
  "body-two-faces-nose-between": () => detection({ faces: [faceAt(0.15, 0.3), faceAt(0.85, 0.3)], poses: [bodyPose(HEAD)], mask: bodyMask() }),
  "body-one-face-far": () => detection({ faces: [faceAt(0.15, 0.6)], poses: [bodyPose(HEAD)], mask: bodyMask() }),
  "body-tiny-face": () => detection({ faces: [faceAt(0.5, 0.11, 0.02)], poses: [bodyPose(HEAD)], mask: bodyMask() }),
};

const body = (name) => ({ synthetic: name });
const stand = body("body-standing");
const ALL_LANES = { bodyWidth: 1, torso: 1, neckLength: 1, waistLength: 1, legs: 1, height: 0.5 };

export const W3_CASES = [
  // No detection, and detections that give the shape nothing to read: the map is the earlier lanes' map.
  { id: "w3-100-nodetect", body: { bodyWidth: 1 }, detection: null },
  { id: "w3-100-no-pose", body: { bodyWidth: 1 }, detection: body("body-no-pose") },
  { id: "w3-100-empty-poses", body: { bodyWidth: 1 }, detection: body("body-empty-poses") },
  { id: "w3-100-hidden-hip", body: { bodyWidth: 1 }, detection: body("body-hidden-hip") },
  { id: "w3-100-hidden-shoulder", body: { bodyWidth: 1 }, detection: body("body-hidden-shoulder") },
  { id: "w3-100-narrow-span", body: { bodyWidth: 1 }, detection: body("body-narrow-span") },
  { id: "w3-100-off-image", body: { bodyWidth: 1 }, detection: body("body-off-image") },
  // Slider ends, middle values, a small value, and the clamp of an out-of-range recipe value.
  { id: "w3-100", body: { bodyWidth: 1 }, detection: stand },
  { id: "w3-neg100", body: { bodyWidth: -1 }, detection: stand },
  { id: "w3-050", body: { bodyWidth: 0.5 }, detection: stand },
  { id: "w3-neg050", body: { bodyWidth: -0.5 }, detection: stand },
  { id: "w3-025", body: { bodyWidth: 0.25 }, detection: stand },
  { id: "w3-neg010", body: { bodyWidth: -0.1 }, detection: stand },
  { id: "w3-over-range", body: { bodyWidth: 1.5 }, detection: stand },
  { id: "w3-under-range", body: { bodyWidth: -2 }, detection: stand },
  { id: "w3-zero-torso", body: { bodyWidth: 0, torso: 1 }, detection: stand },
  // With the lanes before it: legs and height remap the rows, torso/neck/waist length shift them, and the shape reads the result.
  { id: "w3-100-legs-height", body: { bodyWidth: 1, legs: 1, height: 1 }, detection: stand },
  { id: "w3-neg100-torso-neck-waistlen", body: { bodyWidth: -1, torso: 1, neckLength: -1, waistLength: 1 }, detection: stand },
  { id: "w3-050-torso-neg", body: { bodyWidth: 0.5, torso: -1, waist: 0.6, feet: 0.95 }, detection: stand },
  { id: "w3-all-lanes", body: ALL_LANES, detection: stand },
  { id: "w3-all-lanes-neg", body: { ...ALL_LANES, bodyWidth: -1, torso: -1, legs: 0.5 }, detection: stand },
  // Pose edges: no faces, no mask, a turned head, visibility edge and undefined, mirrored sides, a body at the image edge, two people.
  { id: "w3-100-pose-only", body: { bodyWidth: 1 }, detection: body("body-pose-only") },
  { id: "w3-100-no-faces", body: { bodyWidth: 1 }, detection: body("body-no-faces") },
  { id: "w3-100-no-mask", body: { bodyWidth: 1 }, detection: body("body-no-mask") },
  { id: "w3-neg100-hidden-nose", body: { bodyWidth: -1 }, detection: body("body-hidden-nose") },
  { id: "w3-100-turned-head", body: { bodyWidth: 1 }, detection: body("body-turned-head") },
  { id: "w3-neg100-turned-head-left", body: { bodyWidth: -1 }, detection: body("body-turned-head-left") },
  { id: "w3-100-no-visibility", body: { bodyWidth: 1 }, detection: body("body-no-visibility") },
  { id: "w3-100-visibility-edge", body: { bodyWidth: 1 }, detection: body("body-visibility-edge") },
  { id: "w3-neg050-swapped-sides", body: { bodyWidth: -0.5 }, detection: body("body-swapped-sides") },
  { id: "w3-100-near-edge", body: { bodyWidth: 1 }, detection: body("body-near-edge") },
  { id: "w3-neg100-near-edge", body: { bodyWidth: -1 }, detection: body("body-near-edge") },
  { id: "w3-100-two-people", body: { bodyWidth: 1 }, detection: body("body-two-people") },
  // Several faces and the head to spare.
  { id: "w3-100-two-faces-nose-second", body: { bodyWidth: 1 }, detection: body("body-two-faces-nose-in-second") },
  { id: "w3-100-two-faces-nose-first", body: { bodyWidth: 1 }, detection: body("body-two-faces-nose-in-first") },
  { id: "w3-100-two-faces-hidden-nose", body: { bodyWidth: 1 }, detection: body("body-two-faces-hidden-nose") },
  { id: "w3-100-two-faces-nose-between", body: { bodyWidth: 1 }, detection: body("body-two-faces-nose-between") },
  { id: "w3-100-one-face-far", body: { bodyWidth: 1 }, detection: body("body-one-face-far") },
  { id: "w3-100-tiny-face", body: { bodyWidth: 1 }, detection: body("body-tiny-face") },
  // The ported version is 2; another version draws only through a non-zero bodyWidth, so 0 stays a plain map.
  { id: "w3-version1-zero-torso", body: { bodyWidth: 0, bodyWidthVersion: 1, torso: 1 }, detection: stand },
  { id: "w3-reject-version1", body: { bodyWidth: 1, bodyWidthVersion: 1 }, detection: stand },
  { id: "w3-reject-no-version", body: { bodyWidth: -0.5, bodyWidthVersion: undefined }, detection: stand },
  // The old leg path (no legWidthVersion) and the old waist keys stay refused beside a drawing bodyWidth (waistContour is W5, not refused).
  { id: "w3-reject-old-leg-path", body: { bodyWidth: 1, legWidthVersion: undefined, thigh: 0.5 }, detection: stand },
  { id: "w3-reject-waistleft", body: { bodyWidth: 1, waistLeft: 0.2 }, detection: stand },
  { id: "w3-reject-waistright", body: { bodyWidth: 1, waistRight: 0.2 }, detection: stand },
  // G3 photos (output/retouch-golden/detect): not in npm test.
  { id: "w3-photo-standing-100", body: { bodyWidth: 1 }, detection: { bin: "juri-fullbody-standing" } },
  { id: "w3-photo-standing-neg100", body: { bodyWidth: -1 }, detection: { bin: "juri-fullbody-standing" } },
  { id: "w3-photo-standing-050", body: { bodyWidth: 0.5 }, detection: { bin: "juri-fullbody-standing" } },
  { id: "w3-photo-standing-neg050", body: { bodyWidth: -0.5 }, detection: { bin: "juri-fullbody-standing" } },
  { id: "w3-photo-standing-all-lanes", body: ALL_LANES, detection: { bin: "juri-fullbody-standing", boundaries: true } },
  { id: "w3-photo-seated-100", body: { bodyWidth: 1 }, detection: { bin: "juri-fullbody-seated" } },
  { id: "w3-photo-seated-neg100", body: { bodyWidth: -1 }, detection: { bin: "juri-fullbody-seated" } },
  { id: "w3-photo-seated-all-lanes", body: { ...ALL_LANES, bodyWidth: -0.5 }, detection: { bin: "juri-fullbody-seated", boundaries: true } },
  { id: "w3-photo-a4-100", body: { bodyWidth: 1 }, detection: { bin: "A4" } },
  { id: "w3-photo-a5-neg100", body: { bodyWidth: -1 }, detection: { bin: "A5" } },
  { id: "w3-photo-b4-050", body: { bodyWidth: 0.5 }, detection: { bin: "B4" } },
  { id: "w3-photo-b5-neg050", body: { bodyWidth: -0.5 }, detection: { bin: "B5" } },
  // Hips not seen (juri-frontal, A6 and B6 with two faces) or one just under the visibility limit (B3): the shape draws nothing.
  { id: "w3-photo-frontal-100", body: { bodyWidth: 1 }, detection: { bin: "juri-frontal" } },
  { id: "w3-photo-a6-100", body: { bodyWidth: 1 }, detection: { bin: "A6" } },
  { id: "w3-photo-b3-100", body: { bodyWidth: 1 }, detection: { bin: "B3" } },
  { id: "w3-photo-b6-neg100", body: { bodyWidth: -1 }, detection: { bin: "B6" } },
];
