// F7: fitted feature blobs. Historical recipes without the rigid stage can also use centre-anchored fits.
const pose = { synthetic: "face-pose" };
const photo = { bin: "juri-frontal" };
const make = (id, def, quick = false) => ({
  id: `f7-${id}`,
  body: {},
  detection: pose,
  ...def,
  ...(quick ? {} : { runWarpOnly: true }),
});

const keys = ["browThickness", "browArch", "eyeballSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeTilt", "eyePosition"];
const extremes = keys.flatMap((key) => [
  make(`${key}-p100`, { faceValues: { [key]: 100 } }, ["browThickness", "eyeHeight", "eyeWidth"].includes(key)),
  make(`${key}-m100`, { faceValues: { [key]: -100 }, detection: photo }),
]);

export const F7_CASES = [
  ...extremes,
  make("v2-width", { faceValues: { eyeWidth: -62.5 }, faceFields: { featureVersion: 2 } }, true),
  make("v3-tilt", { faceValues: { eyeTilt: 37.5 }, faceFields: { featureVersion: 3 } }, true),
  make("v2-eye-tilt", { faceValues: { eyeTilt: 37.5 }, faceFields: { featureVersion: 2 } }, true),
  make("v3-eye-height", { faceValues: { eyeHeight: 100 }, faceFields: { featureVersion: 3 } }, true),
  make("split", { faceValues: { eyeWidth: 37.5 }, rightValues: { eyeWidth: -62.5 } }, true),
  make("left-only", { faceValues: { eyeWidth: 80 }, rightValues: { eyeWidth: 0 } }, true),
  make("right-only", { faceValues: { eyeWidth: 0 }, rightValues: { eyeWidth: 80 } }, true),
  make("combined", { faceValues: { eyeWidth: 100, eyeHeight: -100, eyeballSize: 100, browThickness: 100, browArch: -100 } }),
  // These overlapping moves exceed the F7 aggregate Jacobian floor on the face-size map.
  make("fold-combined", { faceValues: { ...Object.fromEntries(keys.map((key) => [key, 100])), faceSize: 100 } }, true),
  make("combined-photo", { detection: photo, faceValues: { eyeWidth: -100, eyeHeight: 100, eyeballSize: -100, browThickness: -100, eyePosition: 100 } }),
  make("old-centre", { detection: photo, faceValues: { noseSize: 60, noseBridge: -50 }, faceFields: { featureVersion: 2, rigidFeatureVersion: undefined } }),
  make("v4-forehead", { detection: photo, faceValues: { foreheadHeight: -100 }, faceFields: { rigidFeatureVersion: undefined } }),
  make("v2-forehead", { detection: photo, faceValues: { foreheadHeight: -100 }, faceFields: { featureVersion: 2, rigidFeatureVersion: undefined } }),
  make("body", { body: { torso: 1, legs: 1, shoulder: 0.5 }, faceValues: { eyeWidth: 100, browThickness: -100 } }),
  make("face-size", { faceValues: { faceSize: 100, eyeWidth: -100, eyeHeight: 100 } }),
  make("crowd", { detection: { synthetic: "face-crowd" }, selected: 1, faceValues: { eyeHeight: 100 }, otherFaces: { 0: { eyeballSize: -75 } } }),
  make("no-mask", { detection: { synthetic: "face-nomask" }, body: { legs: 1 }, faceValues: { eyeWidth: 100 } }, true),
  make("body-only", { body: { legs: 1 } }, true),
  make("jaw-eye-width", { faceValues: { jaw: -50, eyeWidth: 50 } }, true),
];
