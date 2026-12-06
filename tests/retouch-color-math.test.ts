import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyBrightness,
  applyContrast,
  applySaturation,
  linearToSrgb,
  neutralToWb,
  preLutPixel,
  srgbToLinear,
  wbGains,
} from "../ui/src/lib/retouch/colorMath.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, withColor } from "../ui/src/lib/retouch/recipe.ts";

const close = (actual: number, expected: number, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

describe("retouch color math", () => {
  it("round-trips sRGB through linear light", () => {
    for (const v of [0, 0.001, 0.04, 0.2, 0.5, 0.9, 1]) close(linearToSrgb(srgbToLinear(v)), v, 1e-9);
    close(srgbToLinear(0.5), 0.21404114048223255, 1e-9);
  });

  it("leaves the neutral recipe untouched", () => {
    assert.equal(isRecipeNeutral(DEFAULT_RECIPE), true);
    const out = preLutPixel([0.2, 0.5, 0.8], DEFAULT_RECIPE);
    close(out[0], 0.2, 1e-9);
    close(out[1], 0.5, 1e-9);
    close(out[2], 0.8, 1e-9);
  });

  it("scales linear light by 2^EV for exposure", () => {
    const up = preLutPixel([0.5, 0.5, 0.5], withColor(DEFAULT_RECIPE, { exposure: 1 }));
    close(up[1], 0.6858361190643691, 1e-9);
    const down = preLutPixel([0.5, 0.5, 0.5], withColor(DEFAULT_RECIPE, { exposure: -1 }));
    close(down[1], 0.3607802138332792, 1e-9);
  });

  it("bends midtones with brightness while keeping the end points", () => {
    close(applyBrightness(0.5, 100), 0.7395526266074302, 1e-9);
    close(applyBrightness(0.5, -100), 0.20342984975849565, 1e-9);
    assert.equal(applyBrightness(0, 100), 0);
    assert.equal(applyBrightness(1, -100), 1);
  });

  it("applies an S curve around mid gray for contrast", () => {
    close(applyContrast(0.5, 100), 0.5, 1e-12);
    close(applyContrast(0.25, 100), 0.04280530391254199, 1e-9);
    close(applyContrast(0.75, 100), 0.957194696087458, 1e-9);
    close(applyContrast(0.25, -100), 0.4040981689489187, 1e-9);
    assert.equal(applyContrast(0, 100), 0);
    assert.equal(applyContrast(1, 100), 1);
  });

  it("keeps luminance when saturation changes", () => {
    const gray = applySaturation([0.8, 0.4, 0.2], -100);
    for (const channel of gray) close(channel, 0.4706, 1e-9);
    const more = applySaturation([0.8, 0.4, 0.2], 50);
    close(more[0], 0.9647, 1e-9);
    close(more[1], 0.3647, 1e-9);
    close(more[2], 0.0647, 1e-9);
    const luma = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    close(luma(more), 0.4706, 1e-9);
  });

  it("builds luminance-neutral white balance gains", () => {
    assert.deepEqual(wbGains(0, 0), [1, 1, 1]);
    const [r, g, b] = wbGains(50, 0);
    close(r, 1.3255167260214449, 1e-9);
    close(g, 0.9372818655459546, 1e-9);
    close(b, 0.6627583630107224, 1e-9);
    close(0.2126 * r + 0.7152 * g + 0.0722 * b, 1, 1e-12);
    const [tr, tg, tb] = wbGains(0, 50);
    close(tr, tb, 1e-12);
    assert.ok(tg < tr, "positive tint pulls green down");
  });

  it("derives sliders from a picked neutral so the pick turns gray", () => {
    const picked: [number, number, number] = [0.42, 0.3, 0.22];
    const { temperature, tint } = neutralToWb(picked);
    const [gr, gg, gb] = wbGains(temperature, tint);
    const out = [picked[0] * gr, picked[1] * gg, picked[2] * gb];
    close(out[0], out[1], 1e-9);
    close(out[2], out[1], 1e-9);
    assert.ok(temperature < 0, "an orange cast needs a cooler setting");
  });

  it("clamps picks that fall outside the slider range", () => {
    const { temperature, tint } = neutralToWb([1, 0.0001, 0.0001]);
    assert.ok(Math.abs(temperature) <= 100 && Math.abs(tint) <= 100);
  });

  it("uses the stage order exposure, contrast, brightness, saturation", () => {
    const recipe = withColor(DEFAULT_RECIPE, { exposure: 0.5, contrast: 30, brightness: -20, saturation: 40 });
    const out = preLutPixel([0.6, 0.4, 0.3], recipe);
    const lin = [srgbToLinear(0.6), srgbToLinear(0.4), srgbToLinear(0.3)].map((v) => v * 2 ** 0.5);
    const enc = lin.map((v) => applyBrightness(applyContrast(linearToSrgb(Math.min(1, v)), 30), -20));
    const expected = applySaturation([enc[0], enc[1], enc[2]], 40);
    for (let i = 0; i < 3; i += 1) close(out[i], expected[i], 1e-9);
  });
});
