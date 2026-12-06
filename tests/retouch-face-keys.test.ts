import assert from "node:assert/strict";
import { it } from "node:test";
import {
  DEFAULT_FACE, FACE_GROUPS, FACE_KEYS, faceActive, faceValue, normalizeFace, PAIRED_FACE_KEYS, resetFaceGroup, withFaceLink, withFaceValue,
} from "../ui/src/lib/retouch/faceKeys.ts";
import { readRecipe } from "../ui/src/lib/retouch/recipe.ts";

it("lists every reference-style reshape key once, all at zero by default", () => {
  assert.equal(new Set(FACE_KEYS).size, FACE_KEYS.length);
  assert.equal(FACE_KEYS.length, Object.values(FACE_GROUPS).reduce((n, keys) => n + keys.length, 0));
  assert.ok(FACE_KEYS.every((key) => DEFAULT_FACE.values[key] === 0));
  assert.equal(faceActive(DEFAULT_FACE), false);
});

it("reads the six old flat sliders onto the new keys at twice the value with the new signs", () => {
  const face = normalizeFace({ selected: 1, width: 50, jaw: -20, chin: 10, eyes: 25, nose: 50, mouth: -50 });
  assert.equal(face.selected, 1);
  assert.deepEqual(
    [face.values.faceWidth, face.values.jaw, face.values.chinLength, face.values.eyeSize, face.values.noseWidth, face.values.mouthWidth],
    [-100, -40, 20, 50, -100, -100],
  );
  const recipe = readRecipe({ face: { width: 10 } });
  assert.equal(recipe.face.values.faceWidth, -20);
});

it("clamps values to each key's range and drops unknown or unpaired unlinked keys", () => {
  const face = normalizeFace({ values: { eyeSize: 400, faceSymmetry: -5, nope: 3 }, unlinked: ["eyeSize", "noseSize", "nope"], right: { eyeSize: -300 } });
  assert.equal(face.values.eyeSize, 100);
  assert.equal(face.values.faceSymmetry, 0);
  assert.deepEqual(face.unlinked, ["eyeSize"]);
  assert.equal(face.right.eyeSize, -100);
});

it("unlinks a paired key to set the right side apart and links it back", () => {
  let face = withFaceValue(DEFAULT_FACE, "eyeSize", 30);
  face = withFaceLink(face, "eyeSize", false);
  face = withFaceValue(face, "eyeSize", -10, "right");
  assert.deepEqual([faceValue(face, "eyeSize", "left"), faceValue(face, "eyeSize", "right")], [30, -10]);
  face = withFaceLink(face, "eyeSize", true);
  assert.deepEqual([faceValue(face, "eyeSize", "left"), faceValue(face, "eyeSize", "right")], [30, 30]);
  assert.equal(withFaceLink(DEFAULT_FACE, "noseSize", false), DEFAULT_FACE, "unpaired keys cannot unlink");
  assert.ok([...PAIRED_FACE_KEYS].every((key) => FACE_KEYS.includes(key)));
});

it("unlinks browDistance to set the right side apart and survives a save roundtrip", () => {
  let face = withFaceValue(DEFAULT_FACE, "browDistance", 40);
  face = withFaceLink(face, "browDistance", false);
  face = withFaceValue(face, "browDistance", -60, "right");
  assert.ok(face.unlinked.includes("browDistance"));
  assert.deepEqual([faceValue(face, "browDistance", "left"), faceValue(face, "browDistance", "right")], [40, -60]);
  const restored = normalizeFace(JSON.parse(JSON.stringify(face)));
  assert.deepEqual(restored.unlinked, ["browDistance"]);
  assert.deepEqual([faceValue(restored, "browDistance", "left"), faceValue(restored, "browDistance", "right")], [40, -60]);
  const linked = withFaceLink(restored, "browDistance", true);
  assert.ok(!linked.unlinked.includes("browDistance"));
  assert.deepEqual([faceValue(linked, "browDistance", "left"), faceValue(linked, "browDistance", "right")], [40, 40]);
});

it("unlinks foreheadWidth to set the right side apart and survives a save roundtrip", () => {
  let face = withFaceValue(DEFAULT_FACE, "foreheadWidth", 40);
  face = withFaceLink(face, "foreheadWidth", false);
  face = withFaceValue(face, "foreheadWidth", -60, "right");
  assert.ok(face.unlinked.includes("foreheadWidth"));
  assert.deepEqual([faceValue(face, "foreheadWidth", "left"), faceValue(face, "foreheadWidth", "right")], [40, -60]);
  const restored = normalizeFace(JSON.parse(JSON.stringify(face)));
  assert.deepEqual(restored.unlinked, ["foreheadWidth"]);
  assert.deepEqual([faceValue(restored, "foreheadWidth", "left"), faceValue(restored, "foreheadWidth", "right")], [40, -60]);
  const linked = withFaceLink(restored, "foreheadWidth", true);
  assert.ok(!linked.unlinked.includes("foreheadWidth"));
  assert.deepEqual([faceValue(linked, "foreheadWidth", "left"), faceValue(linked, "foreheadWidth", "right")], [40, 40]);
});

it("resets one group and leaves the others", () => {
  let face = withFaceValue(withFaceValue(DEFAULT_FACE, "eyeSize", 30), "noseSize", 20);
  face = resetFaceGroup(face, "eyes");
  assert.deepEqual([face.values.eyeSize, face.values.noseSize], [0, 20]);
});
