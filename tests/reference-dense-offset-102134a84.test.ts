import assert from "node:assert/strict";
import { it } from "node:test";
import {
  DENSE_OFFSET_102134A84_A,
  DENSE_OFFSET_102134A84_B,
  DENSE_OFFSET_102134A84_C,
  denseOffsetBands102134a84,
} from "../ui/src/lib/retouch/referenceDenseOffset102134a84.ts";

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("keeps the three 0x102134fa0 immediates", () => {
  close(DENSE_OFFSET_102134A84_A, 0.1);
  close(DENSE_OFFSET_102134A84_B, 0.22);
  close(DENSE_OFFSET_102134A84_C, 0.35);
});

it("writes three contiguous bands past each point", () => {
  const out = denseOffsetBands102134a84({ x: 1, y: 2 }, [
    { x: 11, y: 2 },
    { x: 1, y: 12 },
  ]);
  assert.equal(out.length, 6);
  close(out[0].x, 12);
  close(out[0].y, 2);
  close(out[1].x, 1);
  close(out[1].y, 13);
  close(out[2].x, 13.2);
  close(out[2].y, 2);
  close(out[4].x, 14.5);
  close(out[4].y, 2);
  close(out[5].y, 15.5);
});
