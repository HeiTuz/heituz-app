import assert from "node:assert/strict";
import { it } from "node:test";
import { referenceUpBody415, type UpBody415Points } from "../ui/src/lib/retouch/referenceUpBody415.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];

function srcZeros(): UpBody415Points {
  const zero = { x: 0, y: 0 };
  return {
    0x30: { ...zero },
    0x38: { ...zero },
    0x40: { ...zero },
    0x48: { ...zero },
    0x50: { ...zero },
    0x58: { ...zero },
  };
}

it("scales offset 0x30 by f32(0x3dcccccd) and 0x38 by f32(0x3e4ccccd)", () => {
  const out = referenceUpBody415({ s8: 1, delta: { x: 2, y: 0 }, src: srcZeros() });
  const weightA = f32(0x3dcccccd);
  const weightB = f32(0x3e4ccccd);
  assert.equal(out[0x30].x, 2 * weightA);
  assert.equal(out[0x38].x, 2 * weightB);
  assert.equal(out[0x30].y, 0);
  assert.equal(out[0x38].y, 0);
  assert.equal(out[0x58].x, 2 * weightA);
  assert.equal(out[0x40].x, 2 * weightB);
  assert.equal(out[0x48].x, 2 * weightB);
  assert.equal(out[0x50].x, 2 * weightB);
  assert.notEqual(out[0x30].x, 2 * 0.1);
  assert.notEqual(out[0x38].x, 2 * 0.2);
});

it("adds src and uses s8 as s11 on each component", () => {
  const src = srcZeros();
  src[0x30] = { x: 5, y: 7 };
  src[0x58] = { x: 9, y: 1 };
  src[0x38] = { x: 1, y: 3 };
  const out = referenceUpBody415({ s8: 3, delta: { x: 2, y: 4 }, src });
  const weightA = f32(0x3dcccccd);
  const weightB = f32(0x3e4ccccd);
  assert.equal(out[0x30].x, 5 + 2 * (3 * weightA));
  assert.equal(out[0x30].y, 7 + 4 * (3 * weightA));
  assert.equal(out[0x58].x, 9 + 2 * (3 * weightA));
  assert.equal(out[0x58].y, 1 + 4 * (3 * weightA));
  assert.equal(out[0x38].x, 1 + 2 * (3 * weightB));
  assert.equal(out[0x38].y, 3 + 4 * (3 * weightB));
});

it("throws or returns an empty result when s8 is -1", () => {
  const input = { s8: -1, delta: { x: 2, y: 0 }, src: srcZeros() };
  let thrown: unknown = null;
  let result: unknown = null;
  try {
    result = referenceUpBody415(input);
  } catch (error) {
    thrown = error;
  }
  if (thrown !== null) {
    assert.ok(thrown instanceof Error);
    return;
  }
  assert.deepEqual(result, {});
});
