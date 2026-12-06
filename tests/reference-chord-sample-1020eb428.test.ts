import assert from "node:assert/strict";
import { it } from "node:test";
import { chordSamples1020eb428 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("returns nothing when the requested count is below 1", () => {
  const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  assert.deepEqual(chordSamples1020eb428(points, 0), []);
  assert.deepEqual(chordSamples1020eb428(points, -3), []);
});

it("places samples at equal fractions of the whole chord, excluding the ends", () => {
  const points = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 6, y: 0 }];
  const out = chordSamples1020eb428(points, 5);
  assert.equal(out.length, 5);
  out.forEach((point, index) => {
    close(point.x, index + 1);
    close(point.y, 0);
  });
});

it("uses one interior sample at the chord midpoint", () => {
  const out = chordSamples1020eb428([{ x: 0, y: 1 }, { x: 4, y: 1 }], 1);
  assert.equal(out.length, 1);
  close(out[0].x, 2);
  close(out[0].y, 1);
});
