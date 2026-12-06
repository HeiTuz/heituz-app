import assert from "node:assert/strict";
import { it } from "node:test";
import { lineProject1020ec040 } from "../ui/src/lib/retouch/referenceLineProject1020ec040.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("drops a point onto the line through two points", () => {
  const hit = lineProject1020ec040({ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 1, y: 3 });
  close(hit.x, 1);
  close(hit.y, 0);
});

it("keeps a point that is already on the segment", () => {
  const hit = lineProject1020ec040({ x: -2, y: 1 }, { x: 2, y: 1 }, { x: 0, y: 1 });
  close(hit.x, 0);
  close(hit.y, 1);
});
