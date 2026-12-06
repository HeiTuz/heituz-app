import assert from "node:assert/strict";
import { it } from "node:test";
import {
  WAIST_DEGREE_10252495C_MIDDLE,
  WAIST_DEGREE_10252495C_NUMERATOR,
  waistDegree10252495c,
} from "../ui/src/lib/retouch/referenceWaistDegree10252495c.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];
const f32mul = (left: number, right: number): number => Math.fround(left * right);
const f32div = (left: number, right: number): number => Math.fround(left / right);

function slotFactor(degree: number, mix: number, scale: number): number {
  return f32div(f32mul(f32mul(degree, f32(0x3da3d70a)), mix), scale);
}

it("keeps the two mov immediates as f32 bits", () => {
  assert.equal(WAIST_DEGREE_10252495C_NUMERATOR, f32(0x3da3d70a));
  assert.equal(WAIST_DEGREE_10252495C_MIDDLE, f32(0x3fe66666));
  assert.notEqual(WAIST_DEGREE_10252495C_NUMERATOR, 0.08);
  assert.notEqual(WAIST_DEGREE_10252495C_MIDDLE, 1.8);
});

it("writes the f32 quotient, then zeros the ends and scales the middle when count is 3", () => {
  const slots = waistDegree10252495c({ degree: 1, mix: 1, scale: 2, count: 3 });
  const middle = f32mul(slotFactor(1, 1, 2), f32(0x3fe66666));
  assert.deepEqual(slots, [0, middle, 0]);
  assert.notEqual(middle, (0.08 / 2) * 1.8);
});

it("multiplies degree by 0x3da3d70a before mix", () => {
  const degree = 0.3;
  const mix = 2.5;
  const scale = 1;
  const slots = waistDegree10252495c({ degree, mix, scale, count: 4 });
  const confirmed = slotFactor(degree, mix, scale);
  const degreeFirst = f32div(f32mul(f32mul(degree, mix), f32(0x3da3d70a)), scale);
  assert.equal(slots.length, 4);
  assert.equal(slots[0], confirmed);
  assert.equal(slots[3], confirmed);
  assert.notEqual(confirmed, degreeFirst);
  assert.ok(slots.every((slot) => slot === confirmed));
});

it("leaves every slot at the quotient when count is not 3", () => {
  const factor = slotFactor(1, 1, 2);
  const slots = waistDegree10252495c({ degree: 1, mix: 1, scale: 2, count: 4 });
  assert.deepEqual(slots, [factor, factor, factor, factor]);
  assert.notEqual(slots[1], f32mul(factor, f32(0x3fe66666)));
});
