import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateCurve, IDENTITY_CURVE, sampleCurve } from "../ui/src/lib/retouch/monotoneSpline.ts";
import {
  applyLevels,
  bakeLevelsOnlyLut,
  bakeLumaLut,
  bakeChannelLut,
  LUT_SIZE,
} from "../ui/src/lib/retouch/lutBake.ts";
import { computeHistogram } from "../ui/src/lib/retouch/histogram.ts";
import {
  DEFAULT_LEVELS,
  DEFAULT_RECIPE,
  isRecipeNeutral,
  withCurve,
  withLevels,
  type CurvePoint,
} from "../ui/src/lib/retouch/recipe.ts";

const close = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

/** Small deterministic generator so the property-style checks are reproducible. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomPoints(next: () => number, count: number, monotone: boolean): CurvePoint[] {
  const xs = [0, 1];
  for (let i = 0; i < count; i += 1) xs.push(0.05 + next() * 0.9);
  xs.sort((a, b) => a - b);
  const points: CurvePoint[] = [];
  let floor = 0;
  for (const x of xs) {
    if (points.length && x - points[points.length - 1].x < 0.02) continue;
    const y = monotone ? floor + next() * (1 - floor) * 0.6 : next();
    floor = Math.max(floor, y);
    points.push({ x, y });
  }
  points[points.length - 1] = { x: 1, y: monotone ? Math.max(floor, 0.9) : next() };
  return points;
}

describe("monotone cubic spline (Fritsch-Carlson)", () => {
  it("is the identity for the default two-point curve", () => {
    for (let i = 0; i <= 20; i += 1) close(evaluateCurve(IDENTITY_CURVE, i / 20), i / 20);
  });

  it("passes through every control point", () => {
    const points: CurvePoint[] = [{ x: 0, y: 0.05 }, { x: 0.3, y: 0.18 }, { x: 0.7, y: 0.82 }, { x: 1, y: 0.97 }];
    for (const p of points) close(evaluateCurve(points, p.x), p.y);
  });

  it("holds the end values outside the first and last point", () => {
    const points: CurvePoint[] = [{ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }];
    close(evaluateCurve(points, 0), 0.1);
    close(evaluateCurve(points, 1), 0.9);
  });

  it("stays non-decreasing for non-decreasing control points", () => {
    const next = rng(7);
    for (let trial = 0; trial < 200; trial += 1) {
      const points = randomPoints(next, 1 + (trial % 6), true);
      const samples = sampleCurve(points, 512);
      for (let i = 1; i < samples.length; i += 1) {
        assert.ok(samples[i] >= samples[i - 1] - 1e-12, `trial ${trial} dips at ${i}`);
      }
    }
  });

  it("never overshoots the neighbouring control values, even for wavy input", () => {
    const next = rng(21);
    for (let trial = 0; trial < 200; trial += 1) {
      const points = randomPoints(next, 1 + (trial % 7), false);
      for (let k = 0; k < points.length - 1; k += 1) {
        const lo = Math.min(points[k].y, points[k + 1].y) - 1e-9;
        const hi = Math.max(points[k].y, points[k + 1].y) + 1e-9;
        for (let s = 0; s <= 16; s += 1) {
          const x = points[k].x + ((points[k + 1].x - points[k].x) * s) / 16;
          const y = evaluateCurve(points, x);
          assert.ok(y >= lo && y <= hi, `trial ${trial} interval ${k} left [${lo}, ${hi}] with ${y}`);
        }
      }
    }
  });

  it("does not ring around a steep step the way a natural spline does", () => {
    const points: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.45, y: 0.05 }, { x: 0.55, y: 0.95 }, { x: 1, y: 1 }];
    const samples = sampleCurve(points, 1024);
    assert.ok(Math.min(...samples) >= 0 && Math.max(...samples) <= 1);
  });
});

describe("levels", () => {
  it("maps the input black and white points to the output range", () => {
    const levels = { inBlack: 0.1, gamma: 1, inWhite: 0.9, outBlack: 0.2, outWhite: 0.8 };
    close(applyLevels(levels, 0.1), 0.2);
    close(applyLevels(levels, 0.9), 0.8);
    close(applyLevels(levels, 0), 0.2);
    close(applyLevels(levels, 1), 0.8);
    close(applyLevels(levels, 0.5), 0.5);
  });

  it("brightens midtones for gamma above one", () => {
    close(applyLevels({ ...DEFAULT_LEVELS, gamma: 2 }, 0.25), 0.5);
    close(applyLevels({ ...DEFAULT_LEVELS, gamma: 0.5 }, 0.5), 0.25);
  });
});

describe("LUT baking", () => {
  it("uses 4096 steps and reproduces the identity", () => {
    assert.equal(LUT_SIZE, 4096);
    const lut = bakeChannelLut(DEFAULT_RECIPE, "r");
    assert.equal(lut.length, 4096);
    for (const i of [0, 1, 100, 2047, 4094, 4095]) close(lut[i], i / 4095, 1e-6);
    assert.equal(isRecipeNeutral(DEFAULT_RECIPE), true);
  });

  it("keeps end points and monotonic order for random valid recipes", () => {
    const next = rng(99);
    for (let trial = 0; trial < 60; trial += 1) {
      const inBlack = next() * 0.4;
      const inWhite = 0.6 + next() * 0.4;
      const outBlack = next() * 0.3;
      const outWhite = 0.7 + next() * 0.3;
      let recipe = withLevels(DEFAULT_RECIPE, "rgb", { inBlack, inWhite, gamma: 0.3 + next() * 3, outBlack, outWhite });
      recipe = withLevels(recipe, "g", { inBlack: next() * 0.2, inWhite: 0.8 + next() * 0.2, gamma: 0.5 + next() * 2 });
      recipe = withCurve(recipe, "rgb", randomPoints(next, 3, true));
      recipe = withCurve(recipe, "b", randomPoints(next, 2, true));
      for (const channel of ["r", "g", "b"] as const) {
        const lut = bakeChannelLut(recipe, channel);
        for (let i = 1; i < lut.length; i += 1) {
          assert.ok(lut[i] >= lut[i - 1] - 1e-12, `trial ${trial} ${channel} dips at ${i}`);
        }
        assert.ok(lut[0] >= 0 && lut[lut.length - 1] <= 1 + 1e-12);
      }
      const lut = bakeChannelLut(withLevels(DEFAULT_RECIPE, "rgb", { outBlack, outWhite }), "r");
      close(lut[0], outBlack, 1e-6);
      close(lut[lut.length - 1], outWhite, 1e-6);
    }
  });

  it("composes master levels, channel levels, then master curve, then channel curve", () => {
    let recipe = withLevels(DEFAULT_RECIPE, "rgb", { gamma: 2 });
    recipe = withLevels(recipe, "r", { inBlack: 0.1 });
    recipe = withCurve(recipe, "rgb", [{ x: 0, y: 0 }, { x: 0.5, y: 0.4 }, { x: 1, y: 1 }]);
    recipe = withCurve(recipe, "r", [{ x: 0, y: 0.1 }, { x: 1, y: 1 }]);
    const lut = bakeChannelLut(recipe, "r");
    const index = Math.round(0.36 * (LUT_SIZE - 1));
    const x = index / (LUT_SIZE - 1);
    const leveled = applyLevels(recipe.levels.r, applyLevels(recipe.levels.rgb, x));
    close(lut[index], evaluateCurve(recipe.curves.r, evaluateCurve(recipe.curves.rgb, leveled)), 1e-6);
  });

  it("bakes the luma curve and a levels-only table for clipping display", () => {
    const recipe = withCurve(withLevels(DEFAULT_RECIPE, "rgb", { outBlack: 0.3, inBlack: 0.2 }), "luma", [
      { x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 },
    ]);
    const luma = bakeLumaLut(recipe);
    const mid = Math.round(0.5 * (LUT_SIZE - 1));
    close(luma[mid], evaluateCurve(recipe.curves.luma, mid / (LUT_SIZE - 1)), 1e-6);
    const clip = bakeLevelsOnlyLut(recipe, "r");
    assert.equal(clip[0], 0);
    assert.equal(clip[Math.round(0.19 * (LUT_SIZE - 1))], 0);
    assert.ok(clip[Math.round(0.5 * (LUT_SIZE - 1))] > 0);
    assert.equal(clip[LUT_SIZE - 1], 1);
  });
});

describe("histogram", () => {
  it("counts 8-bit bins per channel and luma and skips transparent pixels", () => {
    const data = new Uint8ClampedArray([
      255, 0, 0, 255,
      255, 0, 0, 255,
      0, 128, 0, 255,
      9, 9, 9, 0,
    ]);
    const h = computeHistogram(data);
    assert.equal(h.r[255], 2);
    assert.equal(h.r[0], 1);
    assert.equal(h.g[128], 1);
    assert.equal(h.b[0], 3);
    assert.equal(h.luma[54], 2);
    assert.equal(h.total, 3);
    assert.equal(h.max, Math.max(...h.r, ...h.g, ...h.b, ...h.luma));
  });
});
