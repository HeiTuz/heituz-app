// Which stage of applyFaceWarp draws a face key, the golden's copy of the routing in faceWarp.ts and face/registry.ts: it tells the manifest
// which recipes the Rust core refuses (-4) because their stage is not ported. It is a decision about where a key goes, not a copy of any stage's
// arithmetic; the rules a stage tests on entry come from the engine (usesContourRule, usesFeatureBlobs). The same rules are in
// native/retouch-core/src/face/route.rs; tests/retouch-golden-face.test.ts checks this file and face_route.rs checks that one,
// both against tests/fixtures/retouch-golden/face-stage-map.json (measured on the unmodified engine).
// Stage names: "F3", "F4", "F5", "F6", "F7", and "F2.<group>" for the handle warp by FACE_GROUPS group (neck counts as portrait).
import { FACE_GROUPS, FACE_KEYS, RIGID_FEATURE_KEYS, faceValue } from "../../ui/src/lib/retouch/faceKeys.ts";
import { usesContourRule } from "../../ui/src/lib/retouch/face/referenceContourRule.ts";
import { usesFeatureBlobs } from "../../ui/src/lib/retouch/face/featureBlobs.ts";
import { FACE_LANES } from "./faceLanes.mjs";

const TONE_ONLY_KEY = "faceHighlight"; // the only key without a handle builder: it tones, nothing draws it

/** The stages the FACE_LANES have opened. */
export const portedStages = () => new Set(FACE_LANES.flatMap(([, , ports]) => ports));

const groupOf = (key) => {
  const [group] = Object.entries(FACE_GROUPS).find(([, keys]) => keys.includes(key));
  return group === "neck" ? "portrait" : group;
};

/** The stages that draw one key of one face recipe: a Set of stage names, empty when the key has no value. */
export function keyStages(face, key) {
  const stages = new Set();
  const sides = [faceValue(face, key, "left") / 100, faceValue(face, key, "right") / 100];
  if (key === TONE_ONLY_KEY || sides.every((value) => value === 0)) return stages;
  const sized = key === "faceSize" && (face.faceSizeVersion ?? 1) >= 2;
  const zoomed = key === "headZoom" && face.headZoomVersion === 2;
  const rigid = face.rigidFeatureVersion === 1 && RIGID_FEATURE_KEYS.includes(key);
  if (sized) stages.add("F4");
  if (zoomed) stages.add("F5");
  if (rigid) stages.add("F3");
  for (const value of sides.filter((side) => side !== 0)) {
    if (usesContourRule(face, key, value)) stages.add("F6");
    if (usesFeatureBlobs(face, key, value)) stages.add("F7");
  }
  const ruled = (value) => usesContourRule(face, key, value) || usesFeatureBlobs(face, key, value);
  // registry.ts 61-71: a side the rule does not draw (and that has a value) is drawn by the key's handles
  if (!sized && !zoomed && !rigid && sides.some((value) => value !== 0 && !ruled(value))) stages.add(`F2.${groupOf(key)}`);
  return stages;
}

/** Every stage some key of the face is drawn by. */
export const faceStages = (face) => new Set(FACE_KEYS.flatMap((key) => [...keyStages(face, key)]));

/** The first stage of the face that is not ported (`ported`: a Set of stage names, default the FACE_LANES'), or null. */
export function unportedStage(face, ported = portedStages()) {
  return [...faceStages(face)].find((stage) => !ported.has(stage)) ?? null;
}

/** True when any face of a recipe ({ face, otherFaces }) needs a stage that is not ported: the Rust core answers -4. */
export const drawsUnported = ({ face, otherFaces }, ported = portedStages()) => [face, ...Object.values(otherFaces ?? {})].some((one) => unportedStage(one, ported) !== null);
