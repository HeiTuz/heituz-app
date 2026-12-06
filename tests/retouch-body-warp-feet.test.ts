import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bodyMapping, DEFAULT_BODY, type BodyAdjustment } from "../ui/src/lib/retouch/bodyWarp.ts";

/** Output position (0..1 of the output height) whose source row is `source`. */
function outputRowOf(inverse: ArrayLike<number>, source: number): number {
  for (let i = 1; i < inverse.length; i += 1) {
    if (inverse[i] >= source) {
      const t = (source - inverse[i - 1]) / (inverse[i] - inverse[i - 1]);
      return (i - 1 + t) / (inverse.length - 1);
    }
  }
  return 1;
}

const COMBOS: Array<[string, Partial<BodyAdjustment>]> = [
  ["legs +25", { legs: 0.25 }],
  ["legs +25, torso -15", { legs: 0.25, torso: -0.15 }],
  ["legs +25, torso -15, keep height", { legs: 0.25, torso: -0.15, keepHeight: true }],
  ["legs -15, torso +25", { legs: -0.15, torso: 0.25 }],
  ["manual feet 0.8, legs +25", { legs: 0.25, feet: 0.8, manual: true }],
];

describe("R3 body remap keeps the feet", () => {
  for (const [name, change] of COMBOS) {
    it(name + ": the last source row stays the last output row and the feet row stays inside", () => {
      const { inverse, heightScale } = bodyMapping({ ...DEFAULT_BODY, ...change });
      assert.equal(inverse[0], 0);
      assert.ok(Math.abs(inverse[inverse.length - 1] - 1) < 1e-5, "bottom row is cropped");
      const feet = change.feet ?? DEFAULT_BODY.feet;
      const feetRow = outputRowOf(inverse, feet);
      assert.ok(feetRow < 0.995, "the feet boundary falls off the bottom at " + feetRow);
      assert.ok(heightScale > 0);
    });

    it(name + ": the area below the feet is neither cropped nor squeezed beyond its sampling rate", () => {
      const { inverse, heightScale } = bodyMapping({ ...DEFAULT_BODY, ...change });
      const feet = change.feet ?? DEFAULT_BODY.feet;
      const from = Math.ceil((outputRowOf(inverse, feet + 0.03)) * (inverse.length - 1));
      const slopes: number[] = [];
      for (let i = from; i < inverse.length - 1; i += 1) slopes.push((inverse[i + 1] - inverse[i]) * (inverse.length - 1));
      assert.ok(slopes.length > 0);
      for (const slope of slopes) assert.ok(slope > 0, "the tail folds");
      if (!change.keepHeight) {
        for (const slope of slopes) assert.ok(Math.abs(slope - heightScale) < 0.02, "tail slope " + slope + " vs " + heightScale);
      }
    });
  }

  it("grows the canvas by the added leg length instead of cropping when height is free", () => {
    const base = bodyMapping(DEFAULT_BODY);
    assert.ok(Math.abs(base.heightScale - 1) < 1e-9);
    const longer = bodyMapping({ ...DEFAULT_BODY, legs: 0.25 });
    assert.ok(longer.heightScale > 1, "height scale " + longer.heightScale);
    assert.ok(longer.heightScale < 1.05, "height scale " + longer.heightScale);
  });
});
