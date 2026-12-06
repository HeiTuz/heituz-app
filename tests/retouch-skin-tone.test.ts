import { test } from "node:test";
import assert from "node:assert/strict";
import { LUMA } from "../ui/src/lib/retouch/colorMath.ts";
import { stainLips, type Rgb } from "../ui/src/lib/retouch/skinMath.ts";
import { DEFAULT_SKIN, normalizeSkin } from "../ui/src/lib/retouch/skinRecipe.ts";

const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

test("lip makeup defaults off and clamps to 0..100", () => {
  assert.equal(DEFAULT_SKIN.lipMakeup, 0);
  assert.equal(normalizeSkin({ lipMakeup: 150 }).lipMakeup, 100);
  assert.equal(normalizeSkin({ lipMakeup: -20 }).lipMakeup, 0);
  assert.equal(normalizeSkin(JSON.parse(JSON.stringify(normalizeSkin({ lipMakeup: 65 })))).lipMakeup, 65);
});

test("lip makeup is identity without amount or lip weight", () => {
  const lip: Rgb = [0.72, 0.38, 0.40];
  assert.deepEqual(stainLips(lip, 0, 1), lip);
  assert.deepEqual(stainLips(lip, 1, 0), lip);
  const skin: Rgb = [0.85, 0.70, 0.62];
  assert.deepEqual(stainLips(skin, 1, 0), skin);
});

test("lip makeup darkens and moves lips red and yellow", () => {
  const lip: Rgb = [0.72, 0.38, 0.40];
  const out = stainLips(lip, 1, 1);
  assert.ok(luma(out) < luma(lip));
  assert.ok(out[0] - out[1] > lip[0] - lip[1]);
  assert.ok(out[0] - out[2] > lip[0] - lip[2]);
});
