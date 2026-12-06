import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeEval1020ee1a0 } from "../ui/src/lib/retouch/referenceEyeEval1020ee1a0.ts";
import { eyeResample1020ea2d8, eyeSpline1020ed238 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("passes through every knot", () => {
  const knots = [0, 1, 3, 4];
  const values = [2, -1, 5, 0];
  const table = eyeSpline1020ed238(knots, values);
  knots.forEach((k, i) => close(eyeEval1020ee1a0(k, table), values[i]));
});

it("keeps zero second derivative at both ends", () => {
  const table = eyeSpline1020ed238([0, 2, 5], [1, 4, 2]);
  close(table.at48[0], 0);
  close(table.at48[2], 0);
  close(table.at78, 0);
  assert.equal(table.at60[2], 0);
});

it("is continuous in value and slope across the inner knot", () => {
  const table = eyeSpline1020ed238([0, 2, 5], [1, 4, 2]);
  const eps = 1e-6;
  close(eyeEval1020ee1a0(2 - eps, table), eyeEval1020ee1a0(2 + eps, table), 1e-5);
  const left = (eyeEval1020ee1a0(2 - eps, table) - eyeEval1020ee1a0(2 - 2 * eps, table)) / eps;
  const right = (eyeEval1020ee1a0(2 + 2 * eps, table) - eyeEval1020ee1a0(2 + eps, table)) / eps;
  close(left, right, 1e-3);
});

it("reproduces a line exactly", () => {
  const table = eyeSpline1020ed238([0, 1, 2], [3, 5, 7]);
  close(eyeEval1020ee1a0(0.25, table), 3.5);
  close(eyeEval1020ee1a0(1.75, table), 6.5);
});

it("turns three points into fifteen with six steps per segment", () => {
  const points = [{ x: 0, y: 0 }, { x: 4, y: 3 }, { x: 8, y: 0 }];
  const out = eyeResample1020ea2d8(points, 6);
  assert.equal(out.length, 15);
  assert.deepEqual(out[0], { x: 0, y: 0 });
  close(out[7].x, 4);
  close(out[7].y, 3);
  assert.deepEqual(out[14], { x: 8, y: 0 });
});

it("puts samples at equal arc-length keys inside each segment", () => {
  const out = eyeResample1020ea2d8([{ x: 0, y: 0 }, { x: 7, y: 0 }, { x: 14, y: 0 }], 6);
  out.forEach((p, i) => {
    close(p.x, i);
    close(p.y, 0);
  });
});

it("returns only the last point when steps is negative", () => {
  assert.deepEqual(eyeResample1020ea2d8([{ x: 1, y: 2 }, { x: 3, y: 4 }], -1), [{ x: 3, y: 4 }]);
});
