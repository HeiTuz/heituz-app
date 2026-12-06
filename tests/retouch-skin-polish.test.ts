import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LUMA } from "../ui/src/lib/retouch/colorMath.ts";
import { COMBINE_SOURCE } from "../ui/src/lib/retouch/skinCombine.ts";
import * as math from "../ui/src/lib/retouch/skinMath.ts";
import {
  IRIS_BRIGHTEN, IRIS_CONTRAST, IRIS_PIVOT, ROSY_AXIS, ROSY_EXCESS_PER_SHIFT, ROSY_NEUTRAL_RATIO, ROSY_ROOM_DIVISOR, ROSY_SHIFT, brightenIris, rosy, type Rgb,
} from "../ui/src/lib/retouch/skinMath.ts";
import { f } from "../ui/src/lib/retouch/skinShaders.ts";

const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const excess = (c: Rgb) => c[0] - c[1];

/** Skin-like and extreme pixels, deterministic. */
const PIXELS: Rgb[] = [];
for (let r = 0.3; r <= 0.96; r += 0.11) for (let g = 0.2; g <= r + 0.02; g += 0.09) for (let b = 0.15; b <= 0.9; b += 0.15) PIXELS.push([r, g, b]);

describe("rosy toward negative stops at skin neutral", () => {
  /** Red over yellow: skin at 1 or more is natural skin, below it turns olive and then green. */
  const ratio = (c: Rgb) => excess(c) / Math.max(c[1] - c[2], 1e-9);

  it("never takes a pixel below the neutral red-to-yellow ratio, and leaves pixels already at or below it alone", () => {
    for (const pixel of PIXELS) {
      const out = rosy(pixel, -1, 1);
      const yellow = Math.max(pixel[1] - pixel[2], 0);
      if (excess(pixel) <= ROSY_NEUTRAL_RATIO * yellow) assert.deepEqual(out, pixel, `${pixel}`);
      else if (!out.some((v) => v === 0 || v === 1)) assert.ok(excess(out) >= ROSY_NEUTRAL_RATIO * (out[1] - out[2]) - 1e-9, `${pixel} -> ${out}`);
      assert.ok(out[0] >= out[1] - 1e-9 || pixel[0] < pixel[1], "a pixel that was not green never turns green");
    }
  });

  it("matches the old full shift while a pixel has room, and keeps brightness", () => {
    const red: Rgb = [0.9, 0.5, 0.4];
    const out = rosy(red, -1, 1);
    out.forEach((v, i) => assert.ok(Math.abs(v - (red[i] + ROSY_AXIS[i] * -ROSY_SHIFT)) < 1e-12));
    assert.ok(Math.abs(luma(out) - luma(red)) < 1e-9);
    const skin: Rgb = [0.85, 0.7, 0.62];
    const pale = rosy(skin, -1, 1);
    assert.ok(Math.abs(ratio(pale) - ROSY_NEUTRAL_RATIO) < 1e-9, "a typical skin pixel comes down onto the ratio, no further");
    assert.ok(Math.abs(luma(pale) - luma(skin)) < 1e-9);
  });

  it("scales by amount and weight, and does not change the positive side or the zero cases", () => {
    const skin: Rgb = [0.85, 0.7, 0.62];
    assert.ok(excess(rosy(skin, -0.2, 1)) > excess(rosy(skin, -1, 1)));
    assert.ok(Math.abs(excess(rosy(skin, -0.01, 1)) - (excess(skin) - 0.01 * ROSY_SHIFT * ROSY_EXCESS_PER_SHIFT)) < 1e-12);
    for (const pixel of PIXELS) {
      const up = rosy(pixel, 0.7, 0.9);
      pixel.forEach((v, i) => {
        const expected = Math.max(0, Math.min(1, v + ROSY_AXIS[i] * ROSY_SHIFT * 0.7 * 0.9));
        assert.ok(Math.abs(up[i] - expected) < 1e-12);
      });
    }
    assert.deepEqual(rosy(skin, 0, 1), skin);
    assert.deepEqual(rosy(skin, -1, 0), skin);
  });
});

describe("iris brightness moves luma only", () => {
  it("keeps the channel differences (colour) and lifts brightness", () => {
    for (const iris of [[0.25, 0.18, 0.12], [0.35, 0.28, 0.2], [0.4, 0.3, 0.3]] as Rgb[]) {
      const out = brightenIris(iris, 1, 1);
      assert.ok(Math.abs((out[0] - out[1]) - (iris[0] - iris[1])) < 1e-9, `${iris}`);
      assert.ok(Math.abs((out[1] - out[2]) - (iris[1] - iris[2])) < 1e-9, `${iris}`);
      assert.ok(luma(out) > luma(iris) + 0.03);
    }
  });

  it("follows the contrast and lift formula on luma", () => {
    const iris: Rgb = [0.25, 0.18, 0.12];
    const y = luma(iris);
    const expected = ((y - IRIS_PIVOT) * (1 + IRIS_CONTRAST * 0.5) + IRIS_PIVOT) * (1 + IRIS_BRIGHTEN * 0.5);
    assert.ok(Math.abs(luma(brightenIris(iris, 1, 0.5)) - expected) < 1e-9);
    assert.deepEqual(brightenIris(iris, 0, 1), iris);
    assert.deepEqual(brightenIris(iris, 1, 0), iris);
  });
});

describe("the combine shader mirrors the constants of skinMath", () => {
  it("prints every colour constant the CPU functions use", () => {
    const numbers = [
      "BAGS_STRENGTH", "EDGE_HIGH", "EDGE_LOW", "EYE_BRIGHTEN", "EYE_DEEPEN", "EYE_WHITE_DESATURATE", "IRIS_BRIGHTEN", "IRIS_CONTRAST", "IRIS_PIVOT",
      "MIN_DETAIL_KEEP", "LIP_BLUE", "LIP_DARKEN", "LIP_GREEN", "LIP_RED", "RADIANCE_BOOST", "ROSY_NEUTRAL_RATIO", "ROSY_ROOM_DIVISOR",
      "ROSY_SHIFT", "SHINE_BASE", "SHINE_MAX", "TEETH_BRIGHTEN", "TEETH_DESATURATE", "TONE_LIMIT_HIGH", "TONE_LIMIT_LOW", "TONE_STRENGTH",
      "VEIN_HIGH", "VEIN_LOW", "WHITES_BRIGHTEN", "WHITES_CLEANSE", "WRINKLE_MAX",
    ] as const;
    for (const name of numbers) assert.ok(COMBINE_SOURCE.includes(f(math[name])), `${name} = ${f(math[name])}`);
    assert.ok(COMBINE_SOURCE.includes(`vec3(${math.ROSY_AXIS.map(f).join(", ")})`));
  });

  it("applies the rosy floor and the iris luma lift in the same form", () => {
    assert.ok(COMBINE_SOURCE.includes(`max(c.r - c.g - ${f(ROSY_NEUTRAL_RATIO)} * max(c.g - c.b, 0.0), 0.0) / ${f(ROSY_ROOM_DIVISOR)}`));
    assert.ok(COMBINE_SOURCE.includes("max(" + f(ROSY_SHIFT) + " * uRosy * m.r, -rosyRoom)"));
    assert.ok(COMBINE_SOURCE.includes("irisY"));
    assert.ok(!COMBINE_SOURCE.includes("(c - " + f(IRIS_PIVOT) + ")"), "the per channel iris contrast is gone");
  });
});
