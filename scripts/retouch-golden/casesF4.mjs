// F4 cases (face size: faceSize at faceSizeVersion 2 and 3, face/faceSizeMesh.ts applyFaceSizeWarp). The only key a case draws with is faceSize; the
// other face stages are not ported in this lane, so a case with a key they draw would be a refusal (-4). What the stage reads: the selected face's landmarks (the oval, 10 and 151 or 8), every other detected face's oval (protected), the segmentation
// (the person grid; no mask or no face = the gate of applyFaceWarp returns before the stage), and the map it is given, which is the body map when body
// keys are set (the face runs after the torso and the body blobs, before body width and the waist contour).
// Inputs (faceInputs.mjs): face-plain (no pose), face-pose, face-crowd (two faces, selected 0 or 1), face-small, face-nomask, face-noface, face-crop
// and the photos juri-frontal, xiaolan-frontal, juri-fullbody-standing, A6 and B6 (two people). Photo cases run only in runWarp.mjs and
// extractWarp.mjs; the synthetic ones marked `full` below (`runWarpOnly`) also run only there, to keep npm test quick. Case shape: casesW1.mjs.
// inner-fold에서는 크기 단계 자체가 변위를 완화한다. 모든 F4 사례의 최종 faceRelax는 비어 있다.
// Values avoid long repeating decimals (tests/rebrand-contract.test.ts rejects a run of four threes in any tracked file). This file must not import
// casesW1.mjs or faceRoute.mjs: they read faceLanes.mjs, which imports this one.

const synthetic = (name) => ({ synthetic: `face-${name}` });
const photo = (id) => ({ bin: id });
const pose = synthetic("pose");

/** One case; `quick` false marks it `runWarpOnly` (npm test builds the quick ones, runWarp.mjs and extractWarp.mjs all of them). */
const make = (quick) => (id, def) => ({ id: `f4-${id}`, body: {}, ...def, ...(quick ? {} : { runWarpOnly: true }) });
const quick = make(true), full = make(false);

const size = (faceSize) => ({ faceSize });
const SHAPE_BODY = { torso: 1, neckLength: 0.5, shoulder: 1, trapezius: 0.5, neckWidth: 0.5, chest: 0.5 };
const WIDTH_BODY = { bodyWidth: 0.6, waistContourLeft: 0.5, waistContourRight: 0.5, waistContourLinked: true };

const ALL_CASES = [
  // slider values on the pose input: the ends, half, a fraction (37.5, -62.5), the smallest step, and past the range (the scale clamps at +-100)
  quick("pose-p100", { faceValues: size(100), detection: pose }),
  quick("pose-m100", { faceValues: size(-100), detection: pose }),
  full("pose-p50", { faceValues: size(50), detection: pose }),
  full("pose-m50", { faceValues: size(-50), detection: pose }),
  quick("pose-p37_5", { faceValues: size(37.5), detection: pose }),
  quick("pose-m62_5", { faceValues: size(-62.5), detection: pose }),
  quick("pose-p1", { faceValues: size(1), detection: pose }),
  full("pose-over-range-p250", { faceValues: size(250), detection: pose }),
  full("pose-over-range-m250", { faceValues: size(-250), detection: pose }),
  // the other inputs
  quick("plain-p100", { faceValues: size(100), detection: synthetic("plain") }),
  full("plain-m100", { faceValues: size(-100), detection: synthetic("plain") }),
  quick("small-p100", { faceValues: size(100), detection: synthetic("small") }),
  full("small-m100", { faceValues: size(-100), detection: synthetic("small") }),
  quick("crowd-selected-0-p100", { faceValues: size(100), detection: synthetic("crowd") }),
  quick("crowd-selected-1-p100", { selected: 1, faceValues: size(100), detection: synthetic("crowd") }),
  // two faces: the second is protected from the first's mesh and the other way round (the map does not depend on which one is selected)
  quick("crowd-both-selected-0", { faceValues: size(60), otherFaces: { 1: size(-80) }, detection: synthetic("crowd") }),
  full("crowd-both-selected-1", { selected: 1, faceValues: size(-80), otherFaces: { 0: size(60) }, detection: synthetic("crowd") }),
  full("crowd-both-p100", { faceValues: size(100), otherFaces: { 1: size(100) }, detection: synthetic("crowd") }),
  quick("crop-p100", { faceValues: size(100), detection: synthetic("crop") }),
  // no mask, or no face: the gate of applyFaceWarp returns first, so the map is the body map (legs: 1 makes it more than the identity)
  quick("nomask-p100-legs", { body: { legs: 1 }, faceValues: size(100), detection: synthetic("nomask") }),
  quick("noface-p100-legs", { body: { legs: 1 }, faceValues: size(100), detection: synthetic("noface") }),
  full("noface-p100-body-keys", { body: { ...SHAPE_BODY, legs: 0.5 }, faceValues: size(100), detection: synthetic("noface") }),
  full("nomask-m100-body-keys", { body: { ...SHAPE_BODY, legs: 0.5 }, faceValues: size(-100), detection: synthetic("nomask") }),
  full("nodetect-p100-legs", { body: { legs: 1 }, faceValues: size(100), detection: null }),
  // the version fields: 2 and 3 draw (version 3 anchors at landmark 8), none and 1 are the old handle path, which is not ported here (-4)
  quick("pose-v2-p100", { faceValues: size(100), faceFields: { faceSizeVersion: 2 }, detection: pose }),
  full("pose-v2-m100", { faceValues: size(-100), faceFields: { faceSizeVersion: 2 }, detection: pose }),
  full("plain-v2-p50", { faceValues: size(50), faceFields: { faceSizeVersion: 2 }, detection: synthetic("plain") }),
  quick("size-no-version", { faceValues: size(100), faceFields: { faceSizeVersion: undefined }, detection: pose }),
  quick("size-version-1", { faceValues: size(100), faceFields: { faceSizeVersion: 1 }, detection: pose }),
  full("size-version-1-nodetect", { faceValues: size(-40), faceFields: { faceSizeVersion: 1 }, detection: null }),
  // face numbers: 2 with one detected face has no points (the face is skipped), another face's entry on a one-face detection is skipped too, 64 is the last index
  quick("pose-selected-2-legs", { body: { legs: 1 }, selected: 2, faceValues: size(100), detection: pose }),
  quick("pose-other-1-legs", { body: { legs: 1 }, faceValues: size(50), otherFaces: { 1: size(100) }, detection: pose }),
  full("pose-other-only-1-legs", { body: { legs: 1 }, otherFaces: { 1: size(100) }, detection: pose }),
  full("pose-other-64-legs", { body: { legs: 1 }, faceValues: size(40), otherFaces: { 64: size(100) }, detection: pose }),
  full("crowd-selected-2-other-0", { selected: 2, faceValues: size(100), otherFaces: { 0: size(70) }, detection: synthetic("crowd") }),
  // with the body: the face runs on the map the torso and the blobs left (not the identity), and the width and the waist contour run after it (the photos below)
  quick("legs-p100", { body: { legs: 1 }, faceValues: size(100), detection: pose }),
  quick("body-keys-p100", { body: SHAPE_BODY, faceValues: size(100), detection: pose }),
  full("body-keys-m100", { body: SHAPE_BODY, faceValues: size(-100), detection: pose }),
  full("everything-p100", { body: { ...SHAPE_BODY, ...WIDTH_BODY, legs: 1, height: 0.5 }, faceValues: size(100), detection: pose }),
  full("crowd-legs-p100", { body: { legs: 1 }, faceValues: size(100), detection: synthetic("crowd") }),
  // tone only: faceHighlight alone makes no map; with a body key the map is the body map; with faceSize it draws
  quick("legs-only", { body: { legs: 1 }, detection: pose }),
  quick("tone-only", { faceValues: { faceHighlight: 50 }, detection: pose }),
  quick("tone-legs", { body: { legs: 1 }, faceValues: { faceHighlight: 50 }, detection: pose }),
  quick("tone-and-size", { faceValues: { faceHighlight: 50, faceSize: 50 }, detection: pose }),
  full("tone-other-and-size", { faceValues: size(50), otherFaces: { 1: { faceHighlight: 100 } }, detection: synthetic("crowd") }),
  // the photos: real faces and masks, a full-body one, and two people (A6, B6) with one or both faces edited
  full("juri-frontal-p100", { faceValues: size(100), detection: photo("juri-frontal") }),
  full("juri-frontal-m100", { faceValues: size(-100), detection: photo("juri-frontal") }),
  full("xiaolan-frontal-p100", { faceValues: size(100), detection: photo("xiaolan-frontal") }),
  full("xiaolan-frontal-m100", { faceValues: size(-100), detection: photo("xiaolan-frontal") }),
  full("xiaolan-frontal-v2-p62_5", { faceValues: size(62.5), faceFields: { faceSizeVersion: 2 }, detection: photo("xiaolan-frontal") }),
  full("juri-fullbody-standing-p100", { faceValues: size(100), detection: photo("juri-fullbody-standing") }),
  full("juri-fullbody-standing-m100", { faceValues: size(-100), detection: photo("juri-fullbody-standing") }),
  // body width and the waist contour need hips (and the waist contour a mask); the full-body photo has them, so they draw there, after the face
  full("juri-fullbody-standing-width-waist", { body: WIDTH_BODY, faceValues: size(100), detection: photo("juri-fullbody-standing") }),
  full("juri-fullbody-standing-width-waist-only", { body: WIDTH_BODY, detection: photo("juri-fullbody-standing") }),
  full("juri-fullbody-standing-body", { body: { ...SHAPE_BODY, ...WIDTH_BODY, legs: 1, thigh: 0.5, arm: 0.5 }, faceValues: size(100), detection: photo("juri-fullbody-standing") }),
  full("a6-selected-0-p100", { faceValues: size(100), detection: photo("A6") }),
  full("a6-selected-1-m100", { selected: 1, faceValues: size(-100), detection: photo("A6") }),
  full("a6-both", { faceValues: size(100), otherFaces: { 1: size(-100) }, detection: photo("A6") }),
  full("b6-selected-0-m100", { faceValues: size(-100), detection: photo("B6") }),
  full("b6-both-p50", { faceValues: size(50), otherFaces: { 1: size(50) }, detection: photo("B6") }),
  full("b6-both-body", { body: { legs: 1, height: 0.5 }, faceValues: size(-70), otherFaces: { 1: size(90) }, detection: photo("B6") }),
  full("inner-fold", { faceValues: size(100), detection: synthetic("size-fold") }),
];

export const F4_CASES = ALL_CASES;
