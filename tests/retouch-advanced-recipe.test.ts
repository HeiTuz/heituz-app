import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RECIPE, isRecipeNeutral, readRecipe, resetSection } from "../ui/src/lib/retouch/recipe.ts";
import { createLocalAdjustment, normalizeLocals } from "../ui/src/lib/retouch/localRecipe.ts";
import { encodeFilter, normalizeFilter } from "../ui/src/lib/retouch/filterRecipe.ts";

test("older recipes acquire neutral grade, filter and local sections", () => {
  const { grade: _grade, filter: _filter, locals: _locals, ...old } = DEFAULT_RECIPE;
  const restored = readRecipe(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(restored.grade, DEFAULT_RECIPE.grade);
  assert.deepEqual(restored.filter, DEFAULT_RECIPE.filter);
  assert.deepEqual(restored.locals, []);
  assert.equal(isRecipeNeutral(restored), true);
});

test("grade, selected filter and ordered masks survive a JSON recipe roundtrip", () => {
  const recipe = structuredClone(DEFAULT_RECIPE);
  recipe.grade.hsl.orange.hue = 41;
  recipe.filter = { id: "synthetic", strength: 37, rgba: encodeFilter(new Uint8Array(64 ** 3 * 4).fill(160)) };
  const radial = createLocalAdjustment("radial", "radial-1"); radial.effects.exposure = 0.7;
  const brush = createLocalAdjustment("brush", "brush-2");
  if (brush.mask.type !== "brush") throw new Error("expected brush mask");
  brush.mask.strokes.push({ points: [{ x: 0.2, y: 0.3 }, { x: 0.7, y: 0.6 }], size: 0.12, hardness: 0.4, opacity: 0.7 });
  brush.effects.saturation = -35;
  recipe.locals = [radial, brush];
  assert.deepEqual(readRecipe(JSON.parse(JSON.stringify(recipe))), recipe);
  assert.equal(isRecipeNeutral(recipe), false);
  assert.deepEqual(resetSection(recipe, "grade").locals, recipe.locals);
  assert.deepEqual(resetSection(recipe, "locals").filter, recipe.filter);
  assert.equal(resetSection(recipe, "filter").filter.id, null);
});

test("invalid filter data and malformed local entries cannot activate a stage", () => {
  assert.equal(normalizeFilter({ id: "broken", rgba: "AA==", strength: 99 }).id, null);
  assert.deepEqual(normalizeLocals([null, { mask: { type: "unknown" } }]), []);
  const local = createLocalAdjustment("linear", "linear-1"); local.effects.exposure = 1; local.strength = 0;
  assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, locals: [local] }), true);
});
