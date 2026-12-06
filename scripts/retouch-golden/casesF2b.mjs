// F2b cases (eyes, brows, nose, symmetry handles): the same shape as the F2a ones. Keys the reference blobs draw at
// featureVersion 2+ run on a recipe without the field (their handles draw there), the keys that still draw on the
// current engine (eyeSize, eyeOuter, noseLength, noseShift, noseWidth, the symmetry trio) run on DEFAULT_FACE.
const pose = { synthetic: "face-pose" };
const legacy = { rigidFeatureVersion: undefined };
const noBlobs = { rigidFeatureVersion: undefined, featureVersion: undefined };
const bipolar = ["browThickness", "browDistance", "browTilt", "browArch", "browPosition", "eyeSize", "eyeballSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition", "noseSize", "noseLength", "noseShift", "noseBridge", "noseWidth", "noseTip"];
const unipolar = ["faceSymmetry", "eyeLevel", "eyeBalance"];
const doses = [["p50", 50], ["m50", -50], ["p37_5", 37.5], ["m37_5", -37.5]];
const current = new Set(["eyeSize", "eyeOuter", "noseLength", "noseShift", "noseWidth", ...unipolar]);
const sample = (id, faceValues, options = {}) => ({
  id: `f2b-${id}`, body: {}, faceValues, faceFields: legacy, detection: pose, ...options,
});

export const F2B_CASES = [
  // The legacy path draws every F2b builder; the dose p37_5 of one key per builder family stays in the quick test.
  ...bipolar.flatMap((key) => doses.map(([suffix, value]) =>
    sample(`${key}-${suffix}`, { [key]: value }, {
      faceFields: current.has(key) ? legacy : noBlobs,
      runWarpOnly: suffix !== "p37_5" || !["eyeSize", "eyeballSize", "eyeOuter", "eyeTilt", "browThickness", "browArch", "noseLength", "noseWidth"].includes(key),
    }))),
  ...unipolar.flatMap((key) => [["p50", 50], ["p100", 100]].map(([suffix, value]) =>
    sample(`${key}-${suffix}`, { [key]: value }, { faceFields: legacy, runWarpOnly: key !== "faceSymmetry" || suffix !== "p50" }))),
  // The paired-geometry paths of eyeSize: an unlinked right side on version 1 (plain builder) while the left stays on 2.
  sample("eyeSize-right-v1", { eyeSize: 50 }, { faceFields: { rigidFeatureVersion: undefined, eyeSizeRightVersion: 1 }, rightValues: { eyeSize: -37.5 }, runWarpOnly: true }),
  sample("eyeSize-split-v2", { eyeSize: 50 }, { faceFields: { rigidFeatureVersion: undefined, eyeSizeVersion: 2, eyeSizeRightVersion: 2 }, rightValues: { eyeSize: -37.5 }, runWarpOnly: true }),
  sample("eyeSize-f32-witness", { eyeSize: 92.573 }, { runWarpOnly: true }),
  sample("eyeSize-left-v1-right-v2", { eyeSize: -41.625 }, { faceFields: { ...legacy, eyeSizeVersion: 1, eyeSizeRightVersion: 2 }, rightValues: { eyeSize: 62.375 }, runWarpOnly: true }),
  sample("eyeSize-right-only-fraction", { eyeSize: 0 }, { faceFields: { ...legacy, eyeSizeVersion: 2, eyeSizeRightVersion: 2 }, rightValues: { eyeSize: 31.49999 }, runWarpOnly: true }),
  sample("browArch-right-only-fraction", { browArch: 0 }, { faceFields: noBlobs, rightValues: { browArch: -48.50001 }, runWarpOnly: true }),
  sample("noseLength-half-below", { noseLength: 49.49999 }, { runWarpOnly: true }),
  sample("noseLength-half-above", { noseLength: 49.50001 }, { runWarpOnly: true }),
  sample("symmetry-fraction", { faceSymmetry: 63.375 }, { detection: { bin: "juri-frontal" }, runWarpOnly: true }),
  sample("neutral-legs", {}, { body: { legs: 1 } }),
  sample("mixed-legs", { eyeSize: 50, eyeOuter: -37.5, noseLength: 50, faceSymmetry: 37.5, eyeLevel: 25 }, { body: { legs: 1 } }),
  sample("nomask-legs", { noseLength: 50 }, { body: { legs: 1 }, detection: { synthetic: "face-nomask" } }),
  sample("rigid-eye-inner-nose-size", { eyeInner: 50, noseSize: 50 }, { faceFields: { rigidFeatureVersion: 1 } }),
  ...["juri-frontal", "xiaolan-frontal", "juri-fullbody-standing"].flatMap((bin) =>
    [["p50", 50], ["p100", 100]].flatMap(([suffix, value]) =>
      ["eyeSize", "eyeOuter", "noseLength", "faceSymmetry"].map((key) =>
        sample(`${bin}-${key}-${suffix}`, { [key]: value }, { faceFields: legacy, detection: { bin }, runWarpOnly: true })))),
];
