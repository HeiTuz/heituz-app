import assert from "node:assert/strict";
import { it } from "node:test";
import { applyPreset, extractPreset } from "../ui/src/lib/retouch/presetRecipe.ts";
import { addPreset, readPresets } from "../ui/src/lib/retouch/presetStore.ts";
import { DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";

it("R4 round-trips current body slider ranges and legacy negative legs through saved presets", () => {
  for (const [torso, legs] of [[0.8, 1], [-0.8, 1], [-1, 0], [1, 1], [0, 0], [0.12, -0.04], [0.12, -0.15]]) {
    const body = { ...DEFAULT_RECIPE.body, torso, legs, keepHeight: true };
    const list = addPreset([], "R4", extractPreset({ ...DEFAULT_RECIPE, body }), "r4", 1);

    const [stored] = readPresets(JSON.parse(JSON.stringify(list)));
    assert.ok(stored);
    const restored = applyPreset(DEFAULT_RECIPE, stored.recipe);

    assert.deepEqual(restored.body, body, `torso=${torso}, legs=${legs}`);
  }
});
