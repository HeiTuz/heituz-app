import { FACE_KEYS, faceRange } from "../../ui/src/lib/retouch/faceKeys.ts";

// 각 얼굴은 번호순으로 앞 얼굴의 결과를 이어받는다.
const first = { faceSize: 65, headZoom: 100, jaw: -62.5, eyeHeight: 75, smile: 45 };
const second = { headZoom: -85, faceWidth: 55, noseSize: -65, browTilt: 40, neckLeft: 35 };
const body = { legs: 0.5, height: 0.25, torso: -0.5, arm: 0.75, bodyWidth: 0.6, waistContourLeft: -0.4 };
const crowd = { synthetic: "face-crowd" };
const pose = { synthetic: "face-pose" };
const make = (id, options) => ({ id: `f8-${id}`, body: {}, detection: crowd, ...options });
const both = (detection, extra = {}) => ({ detection, faceValues: first, otherFaces: { 1: second }, ...extra });
export const F8_CASES = [
  make("pose-zoom", { detection: pose, faceValues: { headZoom: 100 } }),
  make("crowd-first", { faceValues: first, runWarpOnly: true }),
  make("crowd-second", { selected: 1, faceValues: second, runWarpOnly: true }),
  make("crowd-both", both(crowd, { runWarpOnly: true })),
  make("crowd-selected-one", { selected: 1, faceValues: second, otherFaces: { 0: first }, runWarpOnly: true }),
  make("crowd-outside", both(crowd, { otherFaces: { 1: second, 64: { eyeSize: 80 } }, runWarpOnly: true })),
  make("crowd-relax-second", { faceValues: { headZoom: -85 }, otherFaces: { 1: { headZoom: -100 } } }),
  make("tone-only", { detection: pose, faceValues: { faceHighlight: 100 } }),
  make("body-only", { body, detection: pose }),
  make("missing-face", { body, detection: pose, selected: 64, faceValues: first }),
  make("body-face", { body, detection: pose, faceValues: first, runWarpOnly: true }),
  ...["min", "max"].map(end => {
    const values = Object.fromEntries(FACE_KEYS.map(key => [key, faceRange(key)[end]]));
    return make(`crowd-all-${end}`, { faceValues: values, otherFaces: { 1: values }, runWarpOnly: true });
  }),
  ...["A6", "B6"].flatMap(bin => [
    make(`${bin.toLowerCase()}-both`, both({ bin }, { runWarpOnly: true })),
    make(`${bin.toLowerCase()}-selected-one`, { detection: { bin }, selected: 1, faceValues: second, otherFaces: { 0: first }, runWarpOnly: true }),
    make(`${bin.toLowerCase()}-both-body`, both({ bin }, { body, runWarpOnly: true })),
    make(`${bin.toLowerCase()}-body`, { detection: { bin }, body, runWarpOnly: true }),
  ]),
  make("a4-face-size-body-width", { detection: { bin: "A4" }, faceValues: { faceSize: 100 }, body: { bodyWidth: 1 }, runWarpOnly: true }),
  make("a6-asymmetric-relax", {
    detection: { bin: "A6" },
    faceValues: { facePitch: -100, noseSize: -100, noseLength: -100, noseShift: -100, noseWidth: -100 },
    otherFaces: { 1: { facePitch: 100, noseBridge: 100 } },
    runWarpOnly: true,
  }),
];
