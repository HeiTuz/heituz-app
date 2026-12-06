// Head zoom v2 reads the selected outline, fixed features, wrists, other faces and the global mask.
const synthetic = (name) => ({ synthetic: `face-${name}` });
const zoom = (headZoom) => ({ headZoom });
const sample = (id, headZoom, detection, extra = {}) => ({
  id: `f5-${id}`, body: {}, faceValues: zoom(headZoom), detection, ...extra,
});
const pose = synthetic("pose");
const crowd = synthetic("crowd");

export const F5_CASES = [
  sample("pose-p100", 100, pose),
  sample("pose-m100", -100, pose),
  sample("pose-p37_5", 37.5, pose),
  sample("plain-p100", 100, synthetic("plain")),
  sample("plain-m100", -100, synthetic("plain"), { runWarpOnly: true }),
  sample("small-p100", 100, synthetic("small")),
  sample("small-m100", -100, synthetic("small"), { runWarpOnly: true }),
  sample("crop-p100", 100, synthetic("crop")),
  sample("crowd-selected-0", 100, crowd),
  sample("crowd-selected-1", -100, crowd, { selected: 1 }),
  sample("crowd-both", 100, crowd, { otherFaces: { 1: zoom(-100) } }),
  sample("crowd-both-swapped", -100, crowd, { selected: 1, otherFaces: { 0: zoom(100) }, runWarpOnly: true }),
  sample("pose-legs", 100, pose, { body: { legs: 1 } }),
  sample("pose-size", 100, pose, { faceValues: { headZoom: 100, faceSize: 70 } }),
  sample("legs-only", 0, pose, { body: { legs: 1 } }),
  sample("nomask-legs", 100, synthetic("nomask"), { body: { legs: 1 } }),
  sample("noface-legs", 100, synthetic("noface"), { body: { legs: 1 } }),
  sample("zoom-legacy", 100, pose, { faceFields: { headZoomVersion: undefined } }),
  sample("zoom-v1", 100, pose, { faceFields: { headZoomVersion: 1 } }),
  sample("crowd-zoom-size-v2", -75, crowd, {
    selected: 1,
    faceValues: { headZoom: -75, faceSize: -50 },
    faceFields: { faceSizeVersion: 2 },
    otherFaces: { 0: zoom(55) },
  }),
  sample("half-below", 100, synthetic("f5-half-below")),
  sample("half-above", 100, synthetic("f5-half-above")),
  sample("half-near-below", 100, synthetic("f5-half-near-below")),
  sample("half-tie", 100, synthetic("f5-half-tie")),
  sample("wrist-visibility", 100, synthetic("f5-wrist-visibility")),
  sample("width-at-min", 100, synthetic("f5-width-at-min")),
  ...["juri-frontal", "xiaolan-frontal", "juri-fullbody-standing", "A6", "B6"].flatMap((bin) =>
    [100, -100].map((value) => sample(`${bin.toLowerCase()}-${value > 0 ? "p" : "m"}100`, value, { bin }, { runWarpOnly: true }))),
];
