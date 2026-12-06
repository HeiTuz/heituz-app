import assert from "node:assert/strict";
import { it } from "node:test";
import { weightedChordSamples1020eafc8 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("returns nothing for an empty weight list", () => {
  assert.deepEqual(weightedChordSamples1020eafc8([{ x: 0, y: 0 }, { x: 1, y: 0 }], []), []);
});

it("samples a line at the caller weights times the whole chord", () => {
  const out = weightedChordSamples1020eafc8([{ x: 0, y: 2 }, { x: 10, y: 2 }], [0.25, 0.5, 1]);
  assert.equal(out.length, 3);
  close(out[0].x, 2.5);
  close(out[1].x, 5);
  close(out[2].x, 10);
  out.forEach((point) => close(point.y, 2));
});
