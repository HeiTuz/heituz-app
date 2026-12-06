// The pow inputs are the jaw's negative and faceWidth's positive slider ends.
const synthetic = (name) => ({ synthetic: `face-${name}` });
const pose = synthetic("pose");
const photo = (bin) => ({ bin });
const make = (id, contourVersion, faceValues, detail = {}) => ({
  id: `f6-${id}`, body: {}, detection: pose,
  faceValues, faceFields: { contourVersion }, runWarpOnly: true, ...detail,
});

const keys = ["faceWidth", "temple", "cheekbone", "jaw", "vShape", "jawlineLength", "chinLength", "faceLift"];
const pow = [2, 3, 5].flatMap((version) => ["jaw", "faceWidth"].flatMap((key) =>
  [1, 37.5, 50, 62.5, 100].map((magnitude) => make(
    `pow-${key}-v${version}-${String(magnitude).replace(".", "_")}`, version,
    { [key]: key === "jaw" ? -magnitude : magnitude },
    { runWarpOnly: key !== "jaw" || magnitude !== 37.5 },
  )),
));

export const F6_CASES = [
  ...pow,
  ...keys.flatMap((key) => [-100, 100].map((value) => make(
    `${key}-${value < 0 ? "minus" : "plus"}`, key === "faceLift" ? 5 : 1, { [key]: value },
    { detection: photo("juri-frontal") },
  ))),
  make("temple-v3", 3, { temple: 100 }, { runWarpOnly: false }),
  make("temple-v4", 4, { temple: 100 }, { runWarpOnly: false }),
  make("temple-v4-photo", 4, { temple: 100 }, { detection: photo("xiaolan-frontal") }),
  make("split-right-plus", 5, { jaw: 100, temple: -37.5 }, { rightValues: { jaw: -62.5, temple: 100 } }),
  make("split-right-minus", 5, { jaw: -62.5, temple: 100 }, { rightValues: { jaw: 100, temple: -37.5 } }),
  make("guard-mixed", 5, { faceWidth: -100, jaw: 100, jawlineLength: -100, temple: -100, chinLength: 100 }, { detection: photo("juri-frontal") }),
  make("body-and-contour", 5, { chinLength: 62.5, vShape: -37.5 }, {
    body: { legs: 1, torso: 0.5, neckLength: 0.5, bodyWidth: 0.5 }, detection: photo("juri-fullbody-standing"),
  }),
  make("size-and-contour", 5, { faceSize: 65, faceLift: -80, faceWidth: -80 }),
  make("two-faces", 5, { faceLift: -100 }, {
    detection: photo("A6"), otherFaces: { 1: { values: { jaw: -62.5 }, fields: { contourVersion: 3 } } },
  }),
  make("no-mask", 5, { jaw: -62.5 }, { detection: synthetic("nomask"), body: { legs: 1 }, runWarpOnly: false }),
  make("no-face", 5, { jaw: -62.5 }, { detection: synthetic("noface"), body: { legs: 1 }, runWarpOnly: false }),
  make("v4-faceLift", 4, { faceLift: -100 }, { runWarpOnly: false }),
  make("v2-chinTaper-plus", 2, { chinTaper: 55 }, { faceFields: { contourVersion: 2, rigidFeatureVersion: undefined }, runWarpOnly: false }),
  make("chinTaper-minus", 2, { chinTaper: -55 }, { faceFields: { contourVersion: 2, rigidFeatureVersion: undefined } }),
  make("width-at-8px", 5, { chinLength: 100 }, { detection: synthetic("contour-width-8"), runWarpOnly: false }),
  make("width-over-8px", 5, { chinLength: 100 }, { detection: synthetic("contour-width-over-8"), runWarpOnly: false }),
  make("profile-far-half", 5, { jaw: -62.5, faceLift: -80, temple: 75 }, {
    detection: synthetic("contour-profile"), rightValues: { jaw: 80 }, runWarpOnly: false,
  }),
  make("normal-anchor-on-line", 5, { jawlineLength: 100 }, { detection: synthetic("contour-flat"), runWarpOnly: false }),
  make("fold-with-half-person-weight", 5, { chinLength: 100, temple: 100, vShape: 100 }, {
    detection: synthetic("contour-half-weight"), runWarpOnly: false,
  }),
];
