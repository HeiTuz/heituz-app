import assert from "node:assert/strict";
import { it } from "node:test";
import {
  DENSE_LERP_102137AD8_A,
  DENSE_LERP_102137AD8_B,
  DENSE_LERP_ONE_THIRD,
  DENSE_LERP_TWO_THIRDS,
  denseLerpPair102137268,
} from "../ui/src/lib/retouch/referenceDenseLerp102137268.ts";

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("uses the instruction bit patterns", () => {
  const bits = (value: number) => new Uint32Array(new Float32Array([value]).buffer)[0];
  assert.equal(bits(DENSE_LERP_ONE_THIRD), 0x3eaaaaab);
  assert.equal(bits(DENSE_LERP_TWO_THIRDS), 0x3f2aaaab);
  assert.equal(bits(DENSE_LERP_102137AD8_A), 0x3eaaa64c);
  assert.equal(bits(DENSE_LERP_102137AD8_B), 0x3f2aa64c);
});

it("steps one third and two thirds from the first point toward the second", () => {
  const [first, second] = denseLerpPair102137268({ x: 0, y: 3 }, { x: 9, y: 3 });
  close(first.x, 3);
  close(second.x, 6);
  close(first.y, 3);
  close(second.y, 3);
});
