import assert from "node:assert/strict";
import { it } from "node:test";
import { faceWidthDirectPoints, faceWidthOrder, faceWidthPointCount } from "../ui/src/lib/retouch/referenceRanges.ts";

it("keeps the 27-slot order and reads only the six direct raw points", () => {
  const order = faceWidthOrder();
  assert.equal(order.length, faceWidthPointCount());
  assert.equal(order.length, 27);
  const direct = order.filter((slot) => slot.kind === "direct");
  assert.deepEqual(direct.map((slot) => slot.kind === "direct" ? slot.expanded : 0), [165, 168, 170, 148, 150, 153]);
  assert.deepEqual(direct.map((slot) => slot.kind === "direct" ? slot.raw : 0), [159, 162, 164, 142, 144, 147]);
  assert.equal(order.filter((slot) => slot.kind === "window").length, 21);
  const raw = Array.from({ length: 170 }, (_, index) => ({ x: index, y: index + 0.5 }));
  const points = faceWidthDirectPoints(raw);
  assert.equal(points.length, 6);
  assert.deepEqual(points[0], { expanded: 165, raw: 159, x: 159, y: 159.5 });
  assert.deepEqual(points[5], { expanded: 153, raw: 147, x: 147, y: 147.5 });
});

it("does not invent a missing raw point", () => {
  assert.throws(() => faceWidthDirectPoints([]), /face width raw point missing/);
});
