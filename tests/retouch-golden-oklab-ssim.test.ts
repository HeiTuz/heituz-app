import assert from "node:assert/strict";
import { test } from "node:test";
import { deltaEok, srgb8ToOklab } from "../scripts/retouch-golden/oklab.mjs";
import { oklabLChannel, ssimL } from "../scripts/retouch-golden/ssim.mjs";

const near = (actual: number, expected: number, eps: number) => assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

test("OKLab anchors: white, black and sRGB red", () => {
  const [l, a, b] = srgb8ToOklab(255, 255, 255);
  near(l, 1, 1e-4); near(a, 0, 1e-4); near(b, 0, 1e-4);
  assert.deepEqual(srgb8ToOklab(0, 0, 0), [0, 0, 0]);
  const red = srgb8ToOklab(255, 0, 0);
  near(red[0], 0.627955, 1e-4); near(red[1], 0.224863, 1e-4); near(red[2], 0.125846, 1e-4);
});

test("deltaEok is zero for equal colours, symmetric and scaled by 100", () => {
  const w = srgb8ToOklab(255, 255, 255), k = srgb8ToOklab(0, 0, 0);
  assert.equal(deltaEok(w, w), 0);
  assert.equal(deltaEok(w, k), deltaEok(k, w));
  near(deltaEok(w, k), 100, 1e-3);
});

const SIZE = 32;
function image(seed: number): Float64Array {
  const rgb = new Uint8Array(SIZE * SIZE * 3);
  for (let i = 0; i < rgb.length; i += 1) rgb[i] = (i * 37 + seed * 91 + (i >> 3) * 13) & 255;
  return oklabLChannel(rgb, 3);
}

test("SSIM of an image with itself is 1, is symmetric, and drops for a different image", () => {
  const x = image(1), y = image(2);
  const same = ssimL(x, x, SIZE, SIZE)!;
  near(same.mean, 1, 1e-12); near(same.min, 1, 1e-12);
  const xy = ssimL(x, y, SIZE, SIZE)!, yx = ssimL(y, x, SIZE, SIZE)!;
  assert.equal(xy.mean, yx.mean);
  assert.equal(xy.min, yx.min);
  assert.ok(xy.mean < 0.99 && xy.min <= xy.mean);
});

test("SSIM returns null below the window size", () => {
  assert.equal(ssimL(new Float64Array(100), new Float64Array(100), 10, 10), null);
});
