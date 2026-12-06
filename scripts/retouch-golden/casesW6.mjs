// W6 cases (the 15 body keys together: composeWarp's whole body chain, plan 3.3 steps 2, 3, 4 and 5 with no face key). The 15 keys are
// the sliders of bodyAvailability.ts BodySliderKey (torso, neckLength, waistLength, height, bodyWidth, legs, thigh, shank and the six
// BODY_LOCAL_KEYS) plus the waist contour, which counts once because its left and right sliders are linked: waistContourLeft and
// waistContourRight carry the same value. The lanes W1..W5 are covered alone in their own files; here they meet, so what shows is the
// order of the steps, what a step reads from the one before it, and the fold guard reading the map the earlier steps left.
// Sources of the cases (measurement record 3.4 and the sweep scripts, not in the repository):
//   seed:    the random combinations of that sweep, same generator (mulberry32, seed 20261125), same draw rule, 15 keys each on with
//            probability 0.5, values rounded to 3 decimals. The sweep drew 600; SEED_PICKS names the ones kept (the first twelve and the
//            five lowest-Jacobian ones of each photo, chosen once from a run of all 600 on both photos).
//   caps:    the key caps of the final design 6.6 (the v1 provisional table) and the sweep's worst combinations under them.
//   ends:    every key at +1, at the other end (bipolar keys -1), and with alternating signs.
//   single:  each key alone at the end of its range, the sweep's 24 fixed single cases.
// Photos are the two full-body detections the sweep used (juri-fullbody-standing, juri-fullbody-seated; the .detect.bin files hold the
// same poses and masks as the sweep's fixtures), generated full-body photos, and every other detection with all keys on (most keys are
// then off for lack of joints, a mask or a pose). Synthetic detections run in npm test only where listed in QUICK; everything else carries
// `runWarpOnly` (plan 6.6: a blob case takes the TypeScript engine 60 to 500 ms). Case shape: see casesW2.mjs.
// A random draw never reaches the manifest, only the recipe values do; a combination whose values would print the digit run that
// tests/rebrand-contract.test.ts looks for is skipped (SAFE).
import { bodyMask, bodyPose, faceAt, point } from "./casesW3.mjs";
import { ARMS_DOWN } from "./casesW4.mjs";
import { around } from "./casesW5.mjs";

/** The 15 keys in the sweep's order; `min` is -1 for the bipolar keys. */
export const KEYS = [
  ["torso", -1], ["neckLength", -1], ["waistLength", -1], ["height", 0], ["legs", 0], ["shoulder", 0], ["trapezius", 0], ["neckWidth", 0],
  ["chest", -1], ["arm", -1], ["waistContour", -1], ["bodyWidth", -1], ["pelvis", 0], ["thigh", -1], ["shank", -1],
].map(([id, min]) => ({ id, min, max: 1 }));

/** Recipe values for the abstract key values; the linked waist contour is two sliders. */
export const bodyOf = (values) => Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (
  key === "waistContour" ? [["waistContourLeft", value], ["waistContourRight", value]] : [[key, value]])));

const FOUR_THREES = /(?<![0-9A-Fa-f])3{4}(?![0-9A-Fa-f])/; // written as 3{4} so this line does not trip the rebrand contract test itself
const SAFE = (values) => !FOUR_THREES.test(JSON.stringify(values));

// ---- the sweep's random combinations (lib.mjs rng, sweep.mjs draw and the loop, population "body", seed 20261125).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** The first `count` random combinations: abstract key values, a key left out is 0. */
export function seedCombos(count, seed = 20261125, pBody = 0.5) {
  const r = mulberry32(seed);
  const draw = (min, max) => (r() < 0.5 ? (min < 0 && r() < 0.5 ? min : max) : min + (max - min) * r());
  return Array.from({ length: count }, () => {
    const values = {};
    for (const key of KEYS) {
      if (r() >= pBody) continue;
      const value = Math.round(draw(key.min, key.max) * 1000) / 1000;
      if (value !== 0) values[key.id] = value;
    }
    return values;
  });
}

// Chosen once from all 600 on both photos (central-difference minimum Jacobian, rounded boundaries): the first twelve, then the five lowest
// ones of each photo. The same combinations run on both photos, as in the sweep.
const SEED_PICKS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 85, 119, 141, 146, 272, 281, 494, 532, 534, 568];
const COMBOS = seedCombos(Math.max(...SEED_PICKS) + 1);

// ---- the caps of the final design 6.6: [positive side, negative side] as a fraction of the end of the range, 1 = no limit.
const CAPS = {
  torso: [0.05, 0.9], neckLength: [0.3, 1], waistLength: [1, 0.45], trapezius: [0.5, 1], neckWidth: [0.85, 1], arm: [0.6, 0.8],
  bodyWidth: [1, 0.85], pelvis: [0.1, 1], thigh: [0.75, 0.8],
};
const capOf = (key, sign, capped) => (capped ? (CAPS[key.id]?.[sign > 0 ? 0 : 1] ?? 1) : 1);
/** A key at one end of its range: unipolar keys have only the positive end. */
const endOf = (key, sign, capped) => (sign > 0 || key.min === 0 ? key.max * capOf(key, 1, capped) : key.min * capOf(key, -1, capped));
const allAt = (sign, capped = false) => Object.fromEntries(KEYS.map((key) => [key.id, endOf(key, sign, capped)]));
/** Bipolar keys alternate in sign down the list (`first` is the sign of the first one); unipolar keys stay at their end. */
const alternating = (first, capped = false) => {
  let sign = -first;
  return Object.fromEntries(KEYS.map((key) => {
    if (key.min === 0) return [key.id, endOf(key, 1, capped)];
    sign = -sign;
    return [key.id, endOf(key, sign, capped)];
  }));
};
const without = (values, id) => Object.fromEntries(Object.entries(values).filter(([key]) => key !== id));
const noWaist = (values) => without(values, "waistContour");

// The sweep's worst combinations under each photo's own caps (logs 42-*), not the merged v1 table: forward-difference minima 0.3145 and 0.3049.
// Parity cases only, not proof the caps hold: the standing one folds on the seated photo (central-difference minimum 0.2313).
const WORST_STANDING = { torso: 1, neckLength: 0.3, waistLength: 1, height: 1, legs: 1, shoulder: 1, trapezius: 0.95, neckWidth: 0.9, chest: 1, arm: 1, waistContour: 1, bodyWidth: -0.9, pelvis: 1, thigh: 1, shank: 1 };
const WORST_SEATED = { torso: 0.05, neckLength: 0.45, waistLength: 1, height: 1, legs: 1, shoulder: 1, trapezius: 0.5, neckWidth: 0.85, chest: 1, arm: 0.6, waistContour: 1, bodyWidth: -0.85, pelvis: 0.1, thigh: -0.8, shank: -1 };

// ---- synthetic detections: a standing person with the arms down, one face, a 256 x 256 mask around the torso (every key can draw).
const HEAD = faceAt(0.5, 0.11);
const SIZE = { width: 1000, height: 1500 };
const result = ({ faces = [HEAD], poses, mask = null }) => ({
  imageId: "synthetic", original: SIZE, input: SIZE,
  kinds: [...(faces ? ["face"] : []), ...(poses ? ["pose"] : []), ...(mask ? ["segmentation"] : [])], faces, poses, segmentation: mask,
});
const person = (edit = {}) => bodyPose(HEAD, { ...ARMS_DOWN, ...edit });
const hidden = (indices) => Object.fromEntries(indices.map((index) => { const p = person()[index]; return [index, point(p.x, p.y, 0.1)]; }));
const standing = (extra = {}) => { const pose = person(); return result({ poses: [pose], mask: around(pose), ...extra }); };

export const W6_SYNTHETIC = {
  "combo-standing": () => standing(),
  "combo-no-mask": () => standing({ mask: null }),
  "combo-no-pose": () => result({ poses: null, mask: bodyMask() }),
  "combo-two-faces": () => standing({ faces: [HEAD, faceAt(0.15, 0.3)] }),
  "combo-two-poses": () => { const pose = person(); return result({ poses: [pose, person({ 11: point(0.27, 0.4, 0.98), 12: point(0.13, 0.4, 0.97) })], mask: around(pose) }); },
  "combo-hidden-hip": () => { const pose = person(hidden([24])); return result({ poses: [pose], mask: around(pose) }); },
  "combo-legs-hidden": () => { const pose = person(hidden([25, 26, 27, 28])); return result({ poses: [pose], mask: around(pose) }); },
};

const bin = (id) => ({ bin: id, boundaries: true });
const synthetic = (name) => ({ synthetic: name });
const MAIN = [["standing", "juri-fullbody-standing"], ["seated", "juri-fullbody-seated"]];
const GENERATED = ["A4", "A5", "B4", "B5"];
const OTHERS = ["A1", "A2", "A3", "A6", "B1", "B2", "B3", "B6", "juri-frontal", "juri-fullbody-seated-orient6", "xiaolan-frontal"];
const kebab = (id) => id.toLowerCase();

const caseOf = (id, values, detection) => ({ id, body: bodyOf(values), detection });
/** The capped sides: a key and a sign for each cap below 1. */
const CAPPED_SIDES = KEYS.flatMap((key) => [1, -1].filter((sign) => (sign > 0 || key.min < 0) && capOf(key, sign, true) < 1).map((sign) => [key, sign]));
const signName = (sign) => (sign > 0 ? "pos" : "neg");

const endsCases = (tag, detection) => [
  caseOf(`w6-ends-max-${tag}`, allAt(1), detection),
  caseOf(`w6-ends-other-${tag}`, allAt(-1), detection),
  caseOf(`w6-ends-alt-a-${tag}`, alternating(1), detection),
  caseOf(`w6-ends-alt-b-${tag}`, alternating(-1), detection),
];
const capCases = (tag, detection, { singles = true, worst = true } = {}) => [
  caseOf(`w6-caps-pos-${tag}`, allAt(1, true), detection),
  caseOf(`w6-caps-neg-${tag}`, allAt(-1, true), detection),
  caseOf(`w6-caps-alt-a-${tag}`, alternating(1, true), detection),
  caseOf(`w6-caps-alt-b-${tag}`, alternating(-1, true), detection),
  ...(worst ? [caseOf(`w6-caps-worst-standing-${tag}`, WORST_STANDING, detection), caseOf(`w6-caps-worst-seated-${tag}`, WORST_SEATED, detection)] : []),
  ...(singles ? CAPPED_SIDES.map(([key, sign]) => caseOf(`w6-cap-single-${key.id.toLowerCase()}-${signName(sign)}-${tag}`, { [key.id]: endOf(key, sign, true) }, detection)) : []),
];
const singleCases = (tag, detection) => KEYS.flatMap((key) => [1, -1].filter((sign) => sign > 0 || key.min < 0)
  .map((sign) => caseOf(`w6-single-${key.id.toLowerCase()}-${signName(sign)}-${tag}`, { [key.id]: endOf(key, sign, false) }, detection)));
const seedCases = (tag, detection) => SEED_PICKS.filter((index) => SAFE(COMBOS[index]))
  .map((index) => caseOf(`w6-seed-${String(index).padStart(3, "0")}-${tag}`, COMBOS[index], detection));

const synthCases = [
  caseOf("w6-synth-max", allAt(1), synthetic("combo-standing")),
  caseOf("w6-synth-max-no-waist", noWaist(allAt(1)), synthetic("combo-standing")),
  caseOf("w6-synth-other", allAt(-1), synthetic("combo-standing")),
  caseOf("w6-synth-alt-a", alternating(1), synthetic("combo-standing")),
  caseOf("w6-synth-caps-neg", allAt(-1, true), synthetic("combo-standing")),
  // A detection that leaves one lane out: the waist contour reads the mask, exactly one person and at most one face, the blobs the pose.
  // With the waist contour switched off the map is the same, so the lane is what drops out.
  ...["no-mask", "two-faces", "two-poses"].flatMap((name) => [
    caseOf(`w6-synth-max-${name}`, allAt(1), synthetic(`combo-${name}`)),
    caseOf(`w6-synth-max-${name}-no-waist`, noWaist(allAt(1)), synthetic(`combo-${name}`)),
  ]),
  caseOf("w6-synth-max-no-pose", allAt(1), synthetic("combo-no-pose")),
  caseOf("w6-synth-max-hidden-hip", allAt(1), synthetic("combo-hidden-hip")),
  caseOf("w6-synth-max-legs-hidden", allAt(1), synthetic("combo-legs-hidden")),
  caseOf("w6-nodetect-max", allAt(1), null),
];

const photoCases = [
  ...MAIN.flatMap(([tag, id]) => [...endsCases(tag, bin(id)), ...capCases(tag, bin(id)), ...singleCases(tag, bin(id)), ...seedCases(tag, bin(id))]),
  ...GENERATED.flatMap((id) => [...endsCases(kebab(id), bin(id)).slice(0, 2), ...capCases(kebab(id), bin(id), { singles: false, worst: false }).slice(0, 2)]),
  ...OTHERS.map((id) => caseOf(`w6-ends-max-${kebab(id)}`, allAt(1), bin(id))),
];

const ALL_CASES = [...synthCases, ...photoCases];

/** What npm test rebuilds (the blob lanes cost the TypeScript engine 60 to 500 ms a case, so only a few combinations and the early returns). */
const QUICK = new Set(["w6-nodetect-max", "w6-synth-max-no-pose", "w6-synth-max-no-mask", "w6-synth-max-no-mask-no-waist"]);
const unknown = [...QUICK].filter((id) => !ALL_CASES.some((def) => def.id === id));
if (unknown.length) throw new Error(`casesW6.mjs: QUICK names no case: ${unknown.join(", ")}`);

export const W6_CASES = ALL_CASES.map((def) => ({ ...def, runWarpOnly: !QUICK.has(def.id) }));
