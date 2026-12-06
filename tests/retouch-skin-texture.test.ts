import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PORTRAIT_SKIN_KEYS } from "../ui/src/components/canvas-mode/retouch/portraitVisibleKeys.ts";
import { skinKeyHelps, skinKeyLabels, SKIN_ROWS } from "../ui/src/components/canvas-mode/retouch/skinRows.ts";
import type { Translate } from "../ui/src/components/canvas-mode/retouch/faceRows.ts";
import { resetPanelRecipe } from "../ui/src/components/canvas-mode/retouch/retouchPanelModel.ts";
import { DEFAULT_SKIN, SKIN_BIPOLAR_KEYS, SKIN_SUPPORTED_KEYS, normalizeSkin, skinActive } from "../ui/src/lib/retouch/skinRecipe.ts";
import { withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster.ts";
import { readRecipe } from "../ui/src/lib/retouch/recipe.ts";

const root = process.cwd();
const translate: Translate = (key) => key;

test("texture is a supported bipolar key and old recipes remain neutral", () => {
  assert.ok(SKIN_BIPOLAR_KEYS.includes("texture"));
  assert.ok(SKIN_SUPPORTED_KEYS.includes("texture"));
  assert.equal(DEFAULT_SKIN.texture, 0);
  const old = normalizeSkin({ smooth: 20, sharpness: 35 });
  assert.equal(old.texture, 0);
  assert.equal(old.smooth, 20);
  assert.equal(old.sharpness, 35);
  assert.equal(skinActive(normalizeSkin({ smooth: 0, sharpness: 0 })), false);
});

test("normalizes signed texture values, clamps damage, and survives recipe serialization", () => {
  assert.equal(normalizeSkin({ texture: -135 }).texture, -100);
  assert.equal(normalizeSkin({ texture: 125 }).texture, 100);
  assert.equal(normalizeSkin({ texture: Number.NaN }).texture, 0);
  assert.equal(normalizeSkin({ texture: Number.POSITIVE_INFINITY }).texture, 0);
  const recipe = readRecipe({ skin: { texture: -63, sharpness: 42, smooth: 18 } });
  const roundTrip = readRecipe(JSON.parse(JSON.stringify(recipe)));
  assert.deepEqual(roundTrip.skin, recipe.skin);
  assert.equal(roundTrip.skin.texture, -63);
  assert.equal(roundTrip.skin.sharpness, 42);
});

test("portrait master scales texture with existing skin settings and preserves color", () => {
  const baseline = readRecipe({
    skin: { texture: -60, sharpness: 40, smooth: 24, rosy: 18 },
    color: { temperature: 12, tint: 3, exposure: 0.4, contrast: 5, brightness: 2, saturation: 8 },
  });
  const zero = withPortraitMaster(baseline, 0);
  assert.ok(zero.skin.texture === 0);
  assert.equal(zero.skin.sharpness, 0);
  assert.equal(zero.skin.smooth, 0);
  assert.equal(zero.color, baseline.color);
  const half = withPortraitMaster(baseline, 50);
  assert.equal(half.skin.texture, -30);
  assert.equal(half.skin.sharpness, 20);
  assert.equal(half.skin.smooth, 12);
  assert.equal(half.color, baseline.color);
  assert.equal(withPortraitMaster(baseline, 100), baseline);
});

test("portrait reset clears all skin controls including texture and sharpness", () => {
  const baseline = readRecipe({ skin: { texture: -45, sharpness: 30, smooth: 22 } });
  const reset = resetPanelRecipe(baseline, "portrait");
  assert.equal(reset.skin.texture, 0);
  assert.equal(reset.skin.sharpness, 0);
  assert.equal(reset.skin.smooth, 0);
  assert.equal(reset.color, baseline.color);
});

test("texture row, portrait visibility, labels, helps, and locale keys are complete", () => {
  assert.deepEqual(PORTRAIT_SKIN_KEYS, ["texture", "sharpness"]);
  const rows = SKIN_ROWS.skin;
  assert.ok(rows.findIndex((row) => row.key === "texture") < rows.findIndex((row) => row.key === "sharpness"));
  assert.deepEqual(rows.find((row) => row.key === "texture"), { key: "texture", min: -100, max: 100 });
  const labels = skinKeyLabels(translate);
  const helps = skinKeyHelps(translate);
  for (const key of SKIN_SUPPORTED_KEYS) {
    assert.equal(typeof labels[key], "string");
    assert.equal(typeof helps[key], "string");
  }
  assert.equal(labels.texture, "canvas.retouch.skinTextureAmount");
  assert.equal(helps.texture, "canvas.retouch.helpSkinTextureAmount");
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const messages = JSON.parse(readFileSync(root + "/ui/src/i18n/" + locale + ".json", "utf8")) as {
      canvas: { retouch: Record<string, unknown> };
    };
    assert.equal(typeof messages.canvas.retouch.skinTextureAmount, "string", locale + " label");
    assert.equal(typeof messages.canvas.retouch.helpSkinTextureAmount, "string", locale + " help");
    assert.ok(String(messages.canvas.retouch.skinTextureAmount).length > 0, locale + " label is nonempty");
    assert.ok(String(messages.canvas.retouch.helpSkinTextureAmount).length > 0, locale + " help is nonempty");
  }
});
