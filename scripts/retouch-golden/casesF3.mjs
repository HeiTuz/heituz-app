import { RIGID_FEATURE_KEYS } from "../../ui/src/lib/retouch/faceKeys.ts";

const synthetic = (name) => ({ synthetic: `face-${name}` });
const make = (name, faceValues, detail = {}) => ({
  id: `f3-${name}`,
  body: {},
  detection: synthetic("pose"),
  faceValues,
  faceFields: { rigidFeatureVersion: 1 },
  runWarpOnly: true,
  ...detail,
});

const forehead = { foreheadHeight: 62.5, foreheadWidth: -37.5, hairline: 50 };
const rotation = { browTilt: -37.5, mouthTilt: 62.5 };

export const F3_CASES = [
  make("crop", forehead, { detection: synthetic("crop"), runWarpOnly: false }),
  make("global", forehead, { runWarpOnly: false }),
  make("rotation", rotation, { rightValues: { browTilt: 50 }, runWarpOnly: false }),
  make("turned-forehead", forehead, {
    detection: { bin: "A3" }, rightValues: { foreheadWidth: 62.5 },
  }),
  make("small-corners", { eyeInner: 100, eyeOuter: -100 }, {
    detection: synthetic("small"), rightValues: { eyeInner: -50, eyeOuter: 62.5 },
  }),
  make("ordered-overlap", {
    chinShape: 75, chinTaper: -90, mouthVertical: -85, lipMShape: 100,
    upperLip: 90, lowerLip: -90, facePitch: 80, noseBridge: -70,
    lowerSection: 100, middleSection: -90, philtrum: 100,
  }, { detection: { bin: "juri-frontal" } }),
  make("size-contour-and-rigid", { faceSize: 60, jaw: -62.5, noseTip: 62.5, chinShape: -50 }, {
    faceFields: { rigidFeatureVersion: 1, faceSizeVersion: 3, contourVersion: 5 },
  }),
  make("no-mask", rotation, { detection: synthetic("nomask"), body: { legs: 1 }, runWarpOnly: false }),
  make("no-face", rotation, { detection: synthetic("noface"), body: { legs: 1 }, runWarpOnly: false }),
  make("legacy-mouth-tilt-handle", { mouthTilt: 50 }, { faceFields: { rigidFeatureVersion: undefined }, runWarpOnly: false }),
  ...RIGID_FEATURE_KEYS.flatMap((key) => [-100, 100].map((value) =>
    make(`${key}-${value < 0 ? "minus" : "plus"}`, { [key]: value }),
  )),
];
