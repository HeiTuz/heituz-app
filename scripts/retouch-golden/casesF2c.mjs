const pose = { synthetic: "face-pose" };
const legacy = { featureVersion: 1, contourVersion: undefined, rigidFeatureVersion: undefined, faceSizeVersion: undefined, headZoomVersion: undefined, faceWidthVersion: undefined };
const shape = ["faceSize", "faceWidth", "temple", "cheekbone", "jaw", "vShape", "jawlineLength", "hairline", "foreheadHeight",
  "foreheadWidth", "philtrum", "middleSection", "lowerSection", "chinTaper", "chinLength", "chinShape", "faceLift", "facePitch"];
const portrait = ["neckLeft", "neckRight", "doubleChin", "cheekPlump", "foreheadPlump", "headZoom"];
const doses = [["p50", 50], ["m50", -50], ["p37_5", 37.5], ["m37_5", -37.5]];
const sample = (id, faceValues, options = {}) => ({
  id: `f2c-${id}`, body: {}, faceValues, faceFields: legacy, detection: pose, runWarpOnly: true, ...options,
});

const width = (left, right, options = {}) => ({
  rightValues: { faceWidth: -37.5 },
  ...options,
  faceFields: { ...legacy, faceWidthVersion: left, faceWidthRightVersion: right, ...options.faceFields },
});

function mixed(version, upgraded, keepBaseline = true) {
  const baseline = { left: { value: 50, version }, right: { value: -37.5, version } };
  const faceFields = keepBaseline ? { faceWidthBaseline: baseline } : {};
  return sample(`width-v${version}-v4-${upgraded}${keepBaseline ? "" : "-no-baseline"}`, {
    faceWidth: upgraded === "left" ? -50 : 50, smile: 37.5, cheekPlump: 37.5,
  }, upgraded === "left"
    ? width(4, version, { faceFields, runWarpOnly: version !== 3 || !keepBaseline })
    : width(version, 4, { faceFields, rightValues: { faceWidth: 50 } }));
}

export const F2C_CASES = [
  ...[...shape, ...portrait].flatMap((key) => doses.map(([suffix, value]) =>
    sample(`${key}-${suffix}`, { [key]: value }, { runWarpOnly: suffix !== "p37_5" || !["foreheadWidth", "doubleChin", "headZoom"].includes(key) }))),
  sample("neutral-legs", {}, { body: { legs: 1 }, runWarpOnly: false }),
  sample("no-mask-legs", { doubleChin: 50, headZoom: 50 }, { body: { legs: 1 }, detection: { synthetic: "face-nomask" }, runWarpOnly: false }),
  sample("no-pose-neck", { neckLeft: 50, neckRight: -50 }, { detection: { synthetic: "face-plain" } }),
  sample("split-shape", { temple: 50, cheekbone: 37.5, jaw: 50, foreheadWidth: 50, faceLift: -37.5 },
    { rightValues: { temple: -50, cheekbone: -37.5, jaw: -50, foreheadWidth: -37.5, faceLift: 37.5 } }),
  sample("legacy-v1-head-size", { faceSize: -50, headZoom: 50 }, { faceFields: { ...legacy, faceSizeVersion: 1, headZoomVersion: 1 } }),
  sample("legacy-no-feature-gain", { facePitch: -50, foreheadHeight: 37.5 }, { faceFields: { ...legacy, featureVersion: undefined } }),
  sample("crowd", { faceWidth: 50, headZoom: 50, cheekPlump: 50 },
    { detection: { synthetic: "face-crowd" }, faceFields: { ...legacy, faceWidthVersion: 4 } }),
  sample("hand", { faceWidth: 50, doubleChin: 50, headZoom: 50 },
    { detection: { synthetic: "face-f2c-hand" }, faceFields: { ...legacy, faceWidthVersion: 4 } }),
  ...[1, 2, 3, 4].flatMap((version) => doses.map(([suffix, value]) =>
    sample(`width-v${version}-${suffix}`, { faceWidth: value }, width(version, version, { rightValues: { faceWidth: -value } })))),
  ...[1, 2, 3].flatMap((version) => [mixed(version, "left"), mixed(version, "right")]),
  mixed(3, "left", false),
  ...["juri-frontal", "xiaolan-frontal", "juri-fullbody-standing"].flatMap((bin) =>
    [50, -37.5].map((value, index) => sample(`${bin}-${index === 0 ? "positive" : "negative"}`,
      Object.fromEntries([...shape, ...portrait].map((key) => [key, value])),
      { detection: { bin }, faceFields: { ...legacy, faceWidthVersion: 4 } }))),
];
