import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeInnerDestinations, eyeInnerOffset, eyeWeightedDestinations, eyeWeightedOffset } from "../ui/src/lib/retouch/referenceEyeInner.ts";

it("moves each of the 15 points away from the centre by param*0.2", () => {
  const center = { x: 10, y: 20 };
  const points = Array.from({ length: 15 }, (_, i) => ({ x: 10 + i, y: 20 - i }));
  const moved = eyeInnerDestinations(points, center, 0.65);
  assert.equal(moved.length, 15);
  assert.deepEqual(moved[4], eyeInnerOffset(points[4], center, 0.65));
  assert.equal(moved[4].x, points[4].x + (points[4].x - center.x) * 0.65 * 0.2);
  assert.equal(moved[4].y, points[4].y + (points[4].y - center.y) * 0.65 * 0.2);
});

it("rejects any count other than 15", () => {
  assert.throws(() => eyeInnerDestinations([{ x: 1, y: 1 }], { x: 0, y: 0 }, 1), /15 points/);
});

it("uses 0.2 for the inner ring and a supplied weight for the middle ring", () => {
  const src = { x: 4, y: 1 };
  const center = { x: 1, y: 1 };
  assert.deepEqual(eyeWeightedOffset(src, center, 0.5, 0.2), eyeInnerOffset(src, center, 0.5));
  assert.deepEqual(eyeWeightedOffset(src, center, 0.5, 1.5), { x: 6.25, y: 1 });
  const moved = eyeWeightedDestinations([src, { x: 1, y: 5 }], center, 2, [0.2, 0]);
  assert.deepEqual(moved[1], { x: 1, y: 5 });
  assert.throws(() => eyeWeightedDestinations([src], center, 1, []), /weight length/);
});
