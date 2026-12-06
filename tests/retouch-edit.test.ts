import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addPointOnCurve, indexAtX, movePoint, removePoint, widestGapMiddle } from "../ui/src/lib/retouch/curveEdit.ts";
import { gammaFromPosition, midPosition, moveInputHandle, moveOutputHandle } from "../ui/src/lib/retouch/levelsHandles.ts";
import { MIN_POINT_GAP } from "../ui/src/lib/retouch/picks.ts";
import {
  DEFAULT_LEVELS,
  DEFAULT_RECIPE,
  GAMMA_MAX,
  GAMMA_MIN,
  MIN_LEVEL_GAP,
  isRecipeNeutral,
  resetSection,
  withColor,
  withCurve,
  withLevels,
} from "../ui/src/lib/retouch/recipe.ts";

const close = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

describe("curve point editing", () => {
  const points = [{ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { x: 0.7, y: 0.6 }, { x: 1, y: 1 }];

  it("keeps the end points on x = 0 and x = 1 but lets their y move", () => {
    const moved = movePoint(points, 0, 0.4, 0.2);
    assert.deepEqual(moved[0], { x: 0, y: 0.2 });
    assert.deepEqual(movePoint(points, 3, 0.2, 0.9)[3], { x: 1, y: 0.9 });
  });

  it("keeps an inner point between its neighbours", () => {
    close(movePoint(points, 1, 0.9, 0.5)[1].x, 0.7 - MIN_POINT_GAP);
    close(movePoint(points, 2, -1, 0.5)[2].x, 0.3 + MIN_POINT_GAP);
    assert.equal(movePoint(points, 1, 0.5, 7)[1].y, 1);
  });

  it("never removes an end point", () => {
    assert.equal(removePoint(points, 0), points);
    assert.equal(removePoint(points, 3), points);
    assert.equal(removePoint(points, 1).length, 3);
  });

  it("adds a point on the existing curve and finds it again", () => {
    const next = addPointOnCurve([{ x: 0, y: 0 }, { x: 1, y: 1 }], 0.25);
    assert.equal(next.length, 3);
    close(next[1].y, 0.25);
    assert.equal(indexAtX(next, 0.25), 1);
    assert.equal(addPointOnCurve(next, 0.26), next);
  });

  it("proposes the middle of the widest gap", () => {
    close(widestGapMiddle(points), 0.5);
    close(widestGapMiddle([{ x: 0, y: 0 }, { x: 1, y: 1 }]), 0.5);
  });
});

describe("levels handles", () => {
  it("places the midtone handle halfway for gamma 1 and round-trips the position", () => {
    close(midPosition(DEFAULT_LEVELS), 0.5);
    for (const gamma of [0.3, 0.7, 1, 2.5, 6]) {
      const levels = { ...DEFAULT_LEVELS, inBlack: 0.1, inWhite: 0.8, gamma };
      close(gammaFromPosition(levels, midPosition(levels)), gamma, 1e-9);
    }
  });

  it("clamps gamma and keeps the input handles apart", () => {
    assert.equal(gammaFromPosition(DEFAULT_LEVELS, 0.0001), GAMMA_MAX);
    assert.equal(gammaFromPosition(DEFAULT_LEVELS, 0.9999), GAMMA_MIN);
    const levels = { ...DEFAULT_LEVELS, inBlack: 0.2, inWhite: 0.6 };
    close(moveInputHandle(levels, "black", 0.9).inBlack as number, 0.6 - MIN_LEVEL_GAP);
    close(moveInputHandle(levels, "white", 0).inWhite as number, 0.2 + MIN_LEVEL_GAP);
    close(moveOutputHandle(DEFAULT_LEVELS, "outBlack", 1).outBlack as number, 1 - MIN_LEVEL_GAP);
  });
});

describe("recipe sections", () => {
  it("resets one section and leaves the rest", () => {
    let recipe = withColor(DEFAULT_RECIPE, { exposure: 1 });
    recipe = withLevels(recipe, "rgb", { inBlack: 0.1 });
    recipe = withCurve(recipe, "rgb", [{ x: 0, y: 0 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 }]);
    assert.equal(isRecipeNeutral(recipe), false);
    const colorReset = resetSection(recipe, "color");
    assert.equal(colorReset.color.exposure, 0);
    assert.equal(colorReset.levels.rgb.inBlack, 0.1);
    const all = resetSection(resetSection(resetSection(recipe, "color"), "levels"), "curves");
    assert.equal(isRecipeNeutral(all), true);
  });
});
