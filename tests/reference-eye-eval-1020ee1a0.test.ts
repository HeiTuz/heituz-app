import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeEval1020ee1a0, type EyeEval1020ee1a0 } from "../ui/src/lib/retouch/referenceEyeEval1020ee1a0.ts";

const table = (): EyeEval1020ee1a0 => ({
  knots: [0, 10, 20],
  at18: [1, 2, 3],
  at30: [4, 5, 6],
  at48: [7, 8, 9],
  at60: [10, 11, 12],
  at78: 99,
});

it("evaluates the interior polynomial at the last knot not greater than the key", () => {
  assert.equal(eyeEval1020ee1a0(12, table()), 132);
});

it("uses offset 0x78 when the key is below the first knot", () => {
  assert.equal(eyeEval1020ee1a0(-2, table()), 389);
});

it("drops offset 0x60 when the key is above the last knot", () => {
  const above = table();
  above.at60 = [1000, 1000, 1000];
  assert.equal(eyeEval1020ee1a0(25, above), 258);
});

it("returns the 0x18 sample when the key lands on a knot", () => {
  assert.equal(eyeEval1020ee1a0(10, table()), 2);
  assert.equal(eyeEval1020ee1a0(7, {
    knots: [7],
    at18: [3],
    at30: [4],
    at48: [5],
    at60: [6],
    at78: 8,
  }), 3);
});

it("keeps the one-knot branches on 0x48 or 0x78", () => {
  const one: EyeEval1020ee1a0 = {
    knots: [7],
    at18: [3],
    at30: [4],
    at48: [5],
    at60: [1000],
    at78: 8,
  };
  assert.equal(eyeEval1020ee1a0(9, one), 31);
  assert.equal(eyeEval1020ee1a0(5, one), 27);
});

it("does not invent a value for an empty knot list", () => {
  assert.throws(() => eyeEval1020ee1a0(0, { knots: [], at18: [], at30: [], at48: [], at60: [], at78: 0 }), /knot 0/);
});
