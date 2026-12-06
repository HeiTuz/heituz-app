import assert from "node:assert/strict";
import { it } from "node:test";
import { chordSamplesInclusive1020eabb0 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("returns nothing when the count is below 1", () => {
  assert.deepEqual(chordSamplesInclusive1020eabb0([{ x: 0, y: 0 }, { x: 1, y: 0 }], 0), []);
});

it("includes both endpoints and splits the chord into count-1 gaps", () => {
  const out = chordSamplesInclusive1020eabb0([{ x: 0, y: 4 }, { x: 6, y: 4 }], 3);
  assert.equal(out.length, 3);
  close(out[0].x, 0);
  close(out[1].x, 3);
  close(out[2].x, 6);
  out.forEach((point) => close(point.y, 4));
});
