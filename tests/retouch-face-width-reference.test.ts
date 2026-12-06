import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_FACE, faceWidthReference, normalizeFace, resetFaceGroup, withFaceLink, withFaceValue,
  type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster.ts";
import { DEFAULT_RECIPE, readRecipe } from "../ui/src/lib/retouch/recipe.ts";

const legacySplit = (version: 1 | 2 | 3, left: number, right: number) => withFaceLink(
  normalizeFace({ faceWidthVersion: version, values: { faceWidth: left }, right: { faceWidth: right }, unlinked: ["faceWidth"] }),
  "faceWidth", false);

it("captures both pre-upgrade values and versions on the first one-sided width upgrade", () => {
  const left = withFaceValue(legacySplit(3, -30, -30), "faceWidth", 40, "left");
  assert.deepEqual(left.faceWidthBaseline, { left: { value: -30, version: 3 }, right: { value: -30, version: 3 } });
  const right = withFaceValue(legacySplit(2, 20, -50), "faceWidth", 60, "right");
  assert.deepEqual(right.faceWidthBaseline, { left: { value: 20, version: 2 }, right: { value: -50, version: 2 } });
});

it("keeps the mixed state through a JSON round trip and ignores damaged snapshots", () => {
  const face = withFaceValue(legacySplit(2, 20, -50), "faceWidth", 60, "right");
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(face))), face);
  for (const baseline of [
    { left: { value: 0, version: 4 }, right: { value: 0, version: 1 } },
    { left: { value: Number.POSITIVE_INFINITY, version: 1 }, right: { value: 0, version: 2 } },
    { left: { value: 1, version: 1 }, right: "x" },
  ] as unknown[]) {
    const repaired = normalizeFace(JSON.parse(JSON.stringify({ ...face, faceWidthBaseline: baseline })));
    assert.equal("faceWidthBaseline" in repaired, false);
  }
  const clamped = normalizeFace(JSON.parse(JSON.stringify({ ...face,
    faceWidthBaseline: { left: { value: -400, version: 1 }, right: { value: 999, version: 3 } } })));
  assert.deepEqual(clamped.faceWidthBaseline, { left: { value: -100, version: 1 }, right: { value: 100, version: 3 } });
});

it("normalize never adds a baseline to an old recipe", () => {
  const restored = normalizeFace({ values: { faceWidth: 30 }, right: { faceWidth: -20 }, unlinked: ["faceWidth"],
    faceWidthVersion: 2, faceWidthRightVersion: 3 });
  assert.equal("faceWidthBaseline" in restored, false);
});

it("re-editing the upgraded side keeps the original snapshot", () => {
  const face = withFaceValue(legacySplit(2, 20, -50), "faceWidth", 60, "left");
  const again = withFaceValue(face, "faceWidth", 90, "left");
  assert.deepEqual(again.faceWidthBaseline, face.faceWidthBaseline);
  assert.equal(again.values.faceWidth, 90);
});

it("both edits, relinking and shape resets drop the snapshot", () => {
  const face = withFaceValue(legacySplit(2, 20, -50), "faceWidth", 60, "left");
  assert.equal("faceWidthBaseline" in withFaceValue(face, "faceWidth", 70, "both"), false);
  assert.equal("faceWidthBaseline" in withFaceLink(face, "faceWidth", true), false);
  const reset = resetFaceGroup(face, "shape");
  assert.equal("faceWidthBaseline" in reset, false);
  assert.equal(reset.faceWidthVersion, 4);
  assert.equal(reset.faceWidthRightVersion, undefined);
  assert.equal(reset.values.faceWidth, 0);
  assert.equal(reset.unlinked.includes("faceWidth"), false);
  assert.deepEqual(resetFaceGroup(face, "eyes").faceWidthBaseline, face.faceWidthBaseline);
});

it("fresh default width edits do not create a snapshot", () => {
  const split = withFaceLink(DEFAULT_FACE, "faceWidth", false);
  assert.equal("faceWidthBaseline" in withFaceValue(split, "faceWidth", 25, "left"), false);
  const restored = normalizeFace({ ...split, faceWidthBaseline: {
    left: { value: 50, version: 3 }, right: { value: 50, version: 3 },
  } });
  assert.equal("faceWidthBaseline" in restored, false);
  assert.equal(faceWidthReference(restored), null);
});

it("faceWidthReference restores the baseline versions and keeps every other value", () => {
  const face = withFaceValue(legacySplit(2, 20, -50), "faceWidth", 60, "right");
  const other: FaceAdjustment = { ...face, values: { ...face.values, temple: 12 } };
  const reference = faceWidthReference(other);
  assert.ok(reference, "a mixed face must build a reference");
  assert.equal("faceWidthBaseline" in reference, false);
  assert.equal(reference.faceWidthRightVersion, 2);
  assert.equal(reference.right.faceWidth, -50);
  assert.equal(reference.values.faceWidth, 20);
  assert.equal(reference.values.temple, 12);
  assert.equal(faceWidthReference(normalizeFace({ faceWidthVersion: 2, values: { faceWidth: 10 } })), null);
  assert.equal(faceWidthReference({ ...face, faceWidthBaseline: undefined }), null);
  assert.equal(faceWidthReference(DEFAULT_FACE), null);
});

it("portrait master scales the baseline value with the same rounding and drops it at zero", () => {
  const face = withFaceValue(legacySplit(2, 20, -60), "faceWidth", 50, "left");
  const recipe = { ...DEFAULT_RECIPE, face };
  const half = withPortraitMaster(recipe, 50);
  assert.deepEqual(half.face.faceWidthBaseline, { left: { value: 10, version: 2 }, right: { value: -30, version: 2 } });
  assert.equal(half.face.values.faceWidth, 25);
  assert.equal(half.face.right.faceWidth, -30);
  assert.deepEqual(withPortraitMaster(recipe, 100, half).face.faceWidthBaseline, recipe.face.faceWidthBaseline);
  assert.equal("faceWidthBaseline" in withPortraitMaster(recipe, 0, half).face, false);
  assert.equal(withPortraitMaster(recipe, 100), recipe);
  assert.equal("faceWidthBaseline" in withPortraitMaster(readRecipe({ skin: { sharpness: 25 } }), 50).face, false);
});
