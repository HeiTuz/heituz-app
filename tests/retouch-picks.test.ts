import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addPickedPoint,
  curvePointFromPick,
  insertCurvePoint,
  levelsFromPick,
  MIN_POINT_GAP,
} from "../ui/src/lib/retouch/picks.ts";
import { applyLevels } from "../ui/src/lib/retouch/lutBake.ts";
import { DEFAULT_RECIPE, withCurve, withLevels, MIN_LEVEL_GAP } from "../ui/src/lib/retouch/recipe.ts";

const close = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

describe("retouch pickers", () => {
  it("aims each channel at its own value when the black point is picked on RGB", () => {
    const next = levelsFromPick(DEFAULT_RECIPE, "rgb", "black", [0.1, 0.2, 0.3]);
    close(next.levels.r.inBlack, 0.1);
    close(next.levels.g.inBlack, 0.2);
    close(next.levels.b.inBlack, 0.3);
    assert.equal(next.levels.rgb.inBlack, 0);
    close(applyLevels(next.levels.g, 0.2), 0);
  });

  it("moves only the chosen channel and respects the master levels", () => {
    const base = withLevels(DEFAULT_RECIPE, "rgb", { inBlack: 0.1, inWhite: 0.9 });
    const next = levelsFromPick(base, "g", "white", [0.5, 0.5, 0.5]);
    close(next.levels.g.inWhite, applyLevels(base.levels.rgb, 0.5));
    assert.equal(next.levels.r.inWhite, 1);
    assert.equal(next.levels.b.inWhite, 1);
  });

  it("keeps the black and white points apart", () => {
    const base = withLevels(DEFAULT_RECIPE, "r", { inWhite: 0.5 });
    const next = levelsFromPick(base, "r", "black", [0.9, 0.9, 0.9]);
    close(next.levels.r.inBlack, 0.5 - MIN_LEVEL_GAP);
    const white = levelsFromPick(withLevels(DEFAULT_RECIPE, "r", { inBlack: 0.4 }), "r", "white", [0.1, 0.1, 0.1]);
    close(white.levels.r.inWhite, 0.4 + MIN_LEVEL_GAP);
  });

  it("puts a picked tone on the curve at its current value", () => {
    const neutral = curvePointFromPick(DEFAULT_RECIPE, "rgb", [0.3, 0.3, 0.3]);
    close(neutral.x, 0.3);
    close(neutral.y, 0.3);
    const bent = withCurve(DEFAULT_RECIPE, "rgb", [{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }]);
    const point = curvePointFromPick(bent, "rgb", [0.5, 0.5, 0.5]);
    close(point.x, 0.5);
    close(point.y, 0.7);
    const red = curvePointFromPick(bent, "r", [0.5, 0.1, 0.1]);
    close(red.x, 0.7);
  });

  it("applies the levels before looking up the curve position", () => {
    const leveled = withLevels(DEFAULT_RECIPE, "rgb", { gamma: 2 });
    const point = curvePointFromPick(leveled, "rgb", [0.25, 0.25, 0.25]);
    close(point.x, 0.5);
  });

  it("inserts points in x order and refuses a crowded spot", () => {
    const points = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
    const added = insertCurvePoint(points, { x: 0.4, y: 0.5 });
    assert.deepEqual(added.map((p) => p.x), [0, 0.4, 1]);
    assert.equal(insertCurvePoint(added, { x: 0.4 + MIN_POINT_GAP / 2, y: 0.5 }), added);
    assert.equal(addPickedPoint(DEFAULT_RECIPE, "rgb", [0.001, 0.001, 0.001]), DEFAULT_RECIPE);
    assert.equal(addPickedPoint(DEFAULT_RECIPE, "rgb", [0.5, 0.5, 0.5]).curves.rgb.length, 3);
  });
});
