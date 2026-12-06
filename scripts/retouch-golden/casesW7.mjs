import { W6_SYNTHETIC } from "./casesW6.mjs";
import { FACE_SYNTHETIC } from "./faceInputs.mjs";

function edited(source, edit) {
  const detection = source();
  const [first, ...others] = detection.faces;
  const face = first.map(point => ({ ...point }));
  edit(face);
  return { ...detection, faces: [face, ...others] };
}
const widthLimit = FACE_SYNTHETIC["face-f5-width-at-min"];
const noMask = W6_SYNTHETIC["combo-no-mask"];
const eyeIndices = [33, 133, 263, 362];
export const W7_SYNTHETIC = {
  "w7-width-below": () => edited(widthLimit, face => { face[454].x -= Number.EPSILON; }),
  "w7-chin-level": () => edited(noMask, face => {
    for (const index of [...eyeIndices, 152]) face[index].y = 0.125;
  }),
  "w7-chin-above": () => edited(noMask, face => {
    face[152].y = Math.min(...eyeIndices.map(index => face[index].y)) - 0.125;
  }),
  "w7-image-edges": () => edited(noMask, face => {
    face[234].x = 0.15;
    face[454].x = 0.85;
    for (const index of eyeIndices) Object.assign(face[index], { x: 0.5, y: 0.5 });
    face[152].y = 0.98;
  }),
  "w7-origin": () => edited(noMask, face => {
    for (const index of eyeIndices) Object.assign(face[index], { x: 0, y: 0 });
  }),
};

const two = { synthetic: "combo-two-faces" };
const one = { synthetic: "combo-no-mask" };
const synth = name => ({ synthetic: name });
const photo = bin => ({ bin, boundaries: true });
const entry = (id, headSize, detection, extra = {}) => ({
  id: 'w7-' + id, detection, runWarpOnly: true, ...extra,
  body: { headSize, ...extra.body },
});
const composition = { body: { torso: 0.75, trapezius: 0.8, neckWidth: 0.6 }, faceValues: { jaw: 75 } };
export const W7_CASES = [
  entry("selected-first", 1, two, { runWarpOnly: false }),
  entry("selected-second", 1, two, { selected: 1 }),
  entry("owner-first", 1, two, { selected: 1, body: { headSizeFace: 0 } }),
  entry("owner-second", 1, two, { body: { headSizeFace: 1 } }),
  entry("owner-missing", 1, two, { body: { headSizeFace: 2 } }),
  entry("a6-owner-second", 1, photo("A6"), { selected: 0, body: { headSizeFace: 1 } }),
  entry("owner-huge", 1, two, { selected: 0, body: { headSizeFace: 1e100 } }),
  entry("selected-missing", 1, two, { selected: 2 }),
  ...[["positive", 1], ["negative", -1], ["over", 2], ["under", -2], ["fraction", -0.25], ["zero", 0]].map(
    ([id, value]) => entry(id, value, one)),
  entry("masked", 1, synth("combo-standing")),
  entry("no-detection", 1, null),
  entry("no-face", 1, synth("face-noface")),
  entry("width-at-min", 1, synth("face-f5-width-at-min")),
  entry("width-below", 1, synth("w7-width-below")),
  entry("chin-level", 1, synth("w7-chin-level")),
  entry("chin-above", 1, synth("w7-chin-above")),
  entry("image-edges", -1, synth("w7-image-edges")),
  entry("origin", -1, synth("w7-origin")),
  entry("excluded", 1, one, { body: { keepHeight: true } }),
  ...[["synthetic", synth("combo-standing")], ["standing", photo("juri-fullbody-standing")],
    ["seated", photo("juri-fullbody-seated")]].map(([id, detection]) => entry("compose-" + id, 0.85, detection, composition)),
];
