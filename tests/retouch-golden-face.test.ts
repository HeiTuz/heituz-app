import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FACE_KEYS } from "../ui/src/lib/retouch/faceKeys.ts";
import { decodeDetection, encodeDetection } from "../scripts/retouch-golden/detectBin.mjs";
import { caseRecipe } from "../scripts/retouch-golden/extractWarp.mjs";
import { FACE_SYNTHETIC } from "../scripts/retouch-golden/faceInputs.mjs";
import { drawsUnported, faceStages, keyStages, portedStages, unportedStage } from "../scripts/retouch-golden/faceRoute.mjs";
import { VARIANTS, faceWith, sideRecipes, valuesOf } from "../scripts/retouch-golden/faceStageCases.mjs";
import { expectedError } from "../scripts/retouch-golden/casesW1.mjs";
import { expandRecipe, shrinkRecipe } from "../scripts/retouch-golden/warpManifest.mjs";

// The face lanes' JS foundation (F1a of the mobile M1 plan): faceRoute.mjs says which stage draws a key, faceInputs.mjs makes the detections the
// face cases read, and a case definition can name the selected face, set version fields and give otherFaces entries a whole face. The Rust side of the
// routing is native/retouch-core/tests/face_route.rs. The map is read as a file: faceStageMap.mjs installs spies on the engine, which these tests do not need.
const saved = JSON.parse(readFileSync(new URL("./fixtures/retouch-golden/face-stage-map.json", import.meta.url), "utf8"));
type Text = string | Record<string, string>;

/** The stage text of the map at one slider value: one text, one per sign (`-`, `+`) or one per value. */
function textAt(text: Text, value: number): string {
  if (typeof text === "string") return text;
  const signs = Object.keys(text).every((name) => name === "-" || name === "+");
  const found = signs ? text[value < 0 ? "-" : "+"] : text[String(value)];
  assert.ok(found !== undefined, `no text at ${value}`);
  return found;
}
const stagesOf = (text: string): string[] => (text === "none" || text === "-" ? [] : text.split("+"));
/** keyStages as the map names stages: F2.<group> is F2. */
const mapNames = (stages: Set<string>): string[] => [...new Set([...stages].map((stage) => stage.split(".")[0]))].sort();

test("the JS routing names the stage the engine drew each key with, for every recipe variant and side recipe the map records", () => {
  let checked = 0;
  const same = (face: unknown, key: string, value: number, expected: Text, what: string) => {
    const stages = keyStages(face, key);
    assert.deepEqual(mapNames(stages), stagesOf(textAt(expected, value)), `${key} ${what} at ${value}`);
    // the whole face agrees with the one key, and an all-ported set accepts it while no lane being ported refuses a drawing key
    assert.deepEqual(faceStages(face), stages, `${key} ${what}`);
    assert.equal(unportedStage(face, new Set(["F2.shape", "F2.brows", "F2.eyes", "F2.nose", "F2.mouth", "F2.symmetry", "F2.portrait", "F3", "F4", "F5", "F6", "F7"])), null);
    assert.equal(unportedStage(face, new Set()) !== null, stages.size > 0, `${key} ${what}`);
    checked += 1;
  };
  for (const key of FACE_KEYS) {
    const record = saved.keys[key];
    const all = valuesOf(key);
    const ends = valuesOf(key, { mids: false });
    for (const [name, base] of Object.entries(VARIANTS)) {
      if (name === "current" || name === "legacy") {
        for (const value of all) same(faceWith(base, key, value), key, value, record[name === "current" ? "now" : "legacy"], name);
        continue;
      }
      // the map measured one-field variants at the ends, except contourVersion 2 and 3 at every value
      const measured = name === "contourVersion=2" || name === "contourVersion=3" ? all : ends;
      for (const value of measured) same(faceWith(base, key, value), key, value, record.ver?.[name] ?? record.now, name);
    }
    if (!record.paired) continue;
    for (const name of ["right-only", "left-only"]) {
      for (const value of ends) same(sideRecipes(key, value)[name], key, value, record.side?.[name] ?? record.now, name);
    }
    for (const value of valuesOf(key).filter((v: number) => v > 0)) {
      same(sideRecipes(key, value).split, key, record.side?.split ? value : 100, record.side?.split ?? record.now, "split");
    }
  }
  assert.ok(checked > 2000, `${checked} combinations`);
});

test("a face key is refused until its stage is ported, and the ports decide", () => {
  assert.deepEqual([...portedStages()], ["F4", "F5", "F6", "F7", "F3", "F2.mouth", "F2.brows", "F2.eyes", "F2.nose", "F2.symmetry", "F2.shape", "F2.portrait"]); // F1b opened the face size stage; a lane that opens another adds its name here
  const recipe = (values: Record<string, number>) => caseRecipe({ body: {}, faceValues: values });
  assert.equal(expectedError(recipe({ jaw: 20 })), null);
  assert.equal(expectedError(recipe({ faceHighlight: 50 })), null);
  assert.equal(expectedError(recipe({})), null);
  const jaw = recipe({ jaw: 20 });
  assert.equal(drawsUnported(jaw), false);
  assert.equal(drawsUnported(jaw, new Set(["F6"])), false); // the latest recipe draws jaw with the contour rule
  assert.equal(drawsUnported(jaw, new Set(["F2.shape"])), true);
  const old = caseRecipe({ body: {}, faceValues: { jaw: 20 }, faceFields: { contourVersion: undefined } });
  assert.equal(drawsUnported(old, new Set(["F2.shape"])), false); // without contourVersion it is a handle key
  // another face of the recipe counts, and so does the right side of an unlinked key
  assert.equal(drawsUnported(caseRecipe({ body: {}, otherFaces: { 1: { noseSize: 10 } } })), false);
  assert.equal(drawsUnported(caseRecipe({ body: {}, rightValues: { eyeSize: -30 } })), false);
});

test("the synthetic face inputs go through the .detect.bin encoding and back, crop included", () => {
  assert.deepEqual(Object.keys(FACE_SYNTHETIC), ["face-f5-half-below", "face-f5-half-above", "face-f5-half-near-below", "face-f5-half-tie", "face-f5-wrist-visibility", "face-f5-width-at-min", "face-plain", "face-pose", "face-crowd", "face-small", "face-f2c-hand", "face-nomask", "face-noface", "face-crop", "face-contour-width-8", "face-contour-width-over-8", "face-contour-profile", "face-contour-flat", "face-contour-half-weight", "face-size-fold"]);
  const decoded: Record<string, any> = {};
  for (const [name, make] of Object.entries(FACE_SYNTHETIC) as [string, () => unknown][]) {
    const bytes = encodeDetection(make());
    decoded[name] = decodeDetection(bytes, name);
    assert.equal(Buffer.compare(encodeDetection(decoded[name]), bytes), 0, name);
  }
  assert.deepEqual(decoded["face-nomask"].kinds, ["face", "pose"]);
  assert.equal(decoded["face-nomask"].segmentation, null);
  assert.deepEqual(decoded["face-noface"].faces, []);
  assert.equal(decoded["face-noface"].poses.length, 1);
  assert.equal(decoded["face-crowd"].faces.length, 2);
  assert.equal(decoded["face-plain"].poses, null);
  const [crop] = decoded["face-crop"].faceSegmentations;
  assert.equal(decoded["face-crop"].faceSegmentations.length, 1);
  assert.equal(crop.faceIndex, 0);
  assert.deepEqual([crop.masks.width, crop.masks.height], [64, 64]);
  const invalid = encodeDetection(decoded["face-crop"]);
  const maskBytes = crop.masks.classes.reduce((bytes: number, plane: Float32Array) => bytes + plane.byteLength, 0);
  invalid.writeUInt32LE(1, invalid.length - maskBytes - 4);
  assert.throws(() => decodeDetection(invalid, "reserved"), /crop reserved word/);
  assert.ok(crop.crop.width > 0 && crop.crop.width < 1 && crop.crop.height > 0 && crop.crop.left + crop.crop.width <= 1 && crop.crop.top + crop.crop.height <= 1);
  // the crop's planes are not the global mask's (hair and body skin swapped), so reading the wrong one would show
  const hair = decoded["face-crop"].segmentation.classes[1] as Float32Array;
  assert.notDeepEqual(crop.masks.classes[1], decoded["face-pose"].segmentation.classes[1].slice(0, crop.masks.classes[1].length));
  assert.ok(hair.length > 0 && crop.masks.classes.every((plane: Float32Array) => plane.length === 64 * 64));
});

test("a case definition names the selected face, sets or removes version fields and gives other faces a whole face", () => {
  // the old forms are unchanged
  const plain = caseRecipe({ body: { legs: 1 }, faceValues: { faceHighlight: 50 }, otherFaces: { 1: { faceHighlight: 50 } } });
  assert.deepEqual([plain.face.selected, plain.face.values.faceHighlight, plain.otherFaces["1"].selected, plain.otherFaces["1"].values.faceHighlight], [0, 50, 1, 50]);
  const recipe = caseRecipe({
    body: {},
    selected: 2,
    faceValues: { jaw: 30 },
    faceFields: { contourVersion: undefined, eyeSizeRightVersion: 2, faceWidthBaseline: { left: { value: 10, version: 3 }, right: { value: -5, version: 2 } } },
    otherFaces: { 1: { values: { eyeSize: 40 }, right: { eyeSize: -10 }, fields: { headZoomVersion: undefined, contourVersion: 3 } }, 3: { faceHighlight: 5 } },
  });
  assert.equal(recipe.face.selected, 2);
  assert.ok(!("contourVersion" in recipe.face));
  assert.equal(recipe.face.eyeSizeRightVersion, 2);
  assert.deepEqual(recipe.face.faceWidthBaseline, { left: { value: 10, version: 3 }, right: { value: -5, version: 2 } });
  const one = recipe.otherFaces["1"];
  assert.deepEqual([one.selected, one.values.eyeSize, one.right.eyeSize, one.unlinked, one.contourVersion, "headZoomVersion" in one], [1, 40, -10, ["eyeSize"], 3, false]);
  assert.equal(recipe.otherFaces["3"].values.faceHighlight, 5);
  // the manifest's stored form keeps every one of those (the allow list holds the optional face fields), byte for byte
  assert.equal(JSON.stringify(expandRecipe(shrinkRecipe(recipe))), JSON.stringify(recipe));
  const stored = shrinkRecipe(recipe);
  assert.deepEqual(stored.face.unset, ["contourVersion"]);
  assert.equal(stored.face.set.selected, 2);
});
