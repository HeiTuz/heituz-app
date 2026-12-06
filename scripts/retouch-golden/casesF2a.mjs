const pose = { synthetic: "face-pose" };
const legacy = { rigidFeatureVersion: undefined };
const keys = ["mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "lipMShape", "mouthTilt", "upperLip", "lowerLip", "smile"];
const doses = [["p50", 50], ["m50", -50], ["p37_5", 37.5], ["m37_5", -37.5]];
const sample = (id, faceValues, options = {}) => ({
  id: `f2a-${id}`, body: {}, faceValues, faceFields: legacy, detection: pose, ...options,
});

export const F2A_CASES = [
  ...keys.flatMap((key) => doses.map(([suffix, value]) =>
    sample(`${key}-${suffix}`, { [key]: value }, { runWarpOnly: suffix !== "p37_5" || !["mouthWidth", "upperLip", "smile"].includes(key) }))),
  sample("neutral-legs", {}, { body: { legs: 1 } }),
  sample("mixed-legs", { mouthSize: 50, mouthTilt: -37.5, lipMShape: 37.5, lowerLip: -50, smile: 50 }, { body: { legs: 1 } }),
  sample("unscaled-v0", { mouthTilt: 50, mouthWidth: -50 }, { faceFields: { ...legacy, featureVersion: undefined } }),
  sample("current-smile", { smile: 37.5 }, { faceFields: {} }),
  sample("rigid-mouth-and-smile", { mouthSize: 50, smile: 37.5 }, { faceFields: { rigidFeatureVersion: 1 } }),
  sample("nomask-legs", { smile: 50 }, { body: { legs: 1 }, detection: { synthetic: "face-nomask" } }),
  ...["juri-frontal", "xiaolan-frontal", "juri-fullbody-standing"].flatMap((bin) =>
    doses.map(([suffix, value]) => sample(`${bin}-${suffix}`, Object.fromEntries(keys.map((key) => [key, value])),
      { detection: { bin }, runWarpOnly: true }))),
];
