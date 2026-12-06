import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_RECIPE, isRecipeNeutral, readRecipe, resetSection } from "../ui/src/lib/retouch/recipe.ts";
import { portraitMasterKey, withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster.ts";

it("keeps legacy waist edits while new contour amounts start neutral", () => {
  const old = readRecipe({ body: { waistLeft: 0.4, waistRight: -0.2 } });
  assert.equal(old.body.waistLeft, 0.4);
  assert.equal(old.body.waistRight, -0.2);
  assert.equal(old.body.waistContourLeft, 0);
  assert.equal(old.body.waistContourRight, 0);
  assert.equal(isRecipeNeutral(DEFAULT_RECIPE), true);
});

it("roundtrips asymmetric contour edits and rejects non-finite amounts", () => {
  const recipe = readRecipe({ body: { waistContourLeft: 0.5, waistContourRight: -0.25 } });
  assert.equal(recipe.body.waistContourLinked, false);
  assert.equal(isRecipeNeutral(recipe), false);
  assert.deepEqual(readRecipe(JSON.parse(JSON.stringify(recipe))), recipe);
  const invalid = readRecipe({ body: { waistContourLeft: NaN, waistContourRight: Infinity } });
  assert.equal(invalid.body.waistContourLeft, 0);
  assert.equal(invalid.body.waistContourRight, 0);
  assert.equal(readRecipe({ body: { waistContourLeft: 4 } }).body.waistContourLeft, 1);
});

it("keeps the saved waist contour version and starts new recipes on version 1", () => {
  assert.equal(DEFAULT_RECIPE.body.waistContourVersion, 1);
  assert.equal(readRecipe({ body: { waistContourLeft: 0.5 } }).body.waistContourVersion, undefined);
  assert.equal(readRecipe({ body: { waistContourLeft: 0.5, waistContourVersion: 1 } }).body.waistContourVersion, 1);
  assert.equal(readRecipe({ body: { waistContourLeft: 0.5, waistContourVersion: 2 } }).body.waistContourVersion, undefined);
});

it("restores both waist contours through master zero without changing body bounds or color", () => {
  const baseline = readRecipe({ body: { waistContourLeft: 0.5, waistContourRight: -0.25, waistLeft: 0.2 } });
  const zero = withPortraitMaster(baseline, 0);
  assert.equal(zero.body.waistContourLeft, 0);
  const current = { ...zero, body: { ...zero.body, waist: 0.57 }, color: { ...zero.color, exposure: 0.3 } };
  const restored = withPortraitMaster(baseline, 100, current);
  assert.equal(restored.body.waistContourLeft, 0.5);
  assert.equal(restored.body.waistContourRight, -0.25);
  assert.equal(restored.body.waistLeft, 0.2);
  assert.equal(restored.body.waist, 0.57);
  assert.equal(restored.color.exposure, 0.3);
  assert.notEqual(portraitMasterKey(baseline), portraitMasterKey({ ...baseline, body: { ...baseline.body, waistContourLinked: true } }));
  const reset = resetSection(restored, "body");
  assert.equal(reset.body.waistContourLeft, 0);
  assert.equal(reset.body.waistLeft, 0);
  assert.equal(reset.color.exposure, 0.3);
});
