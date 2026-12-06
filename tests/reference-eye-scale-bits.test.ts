import assert from "node:assert/strict";
import { it } from "node:test";
import { EYE_CALL_102264080_MOVE, EYE_FOLLOW_SCALES } from "../ui/src/lib/retouch/referenceEyeScales.ts";
import { EYE_SCALE_102263790_BITS, EYE_SCALE_102263D48_BITS, EYE_SCALE_102264080_BITS } from "../ui/src/lib/retouch/referenceEyeScaleBits.ts";

const f32Bits = (value: number): number => {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, value, false);
  return view.getUint32(0, false);
};

const FUNCTION_F32_IMMEDIATES: Record<string, readonly number[]> = {
  "0x102263790": [0x00000000, 0x3f000000, 0x3f800000, 0x3f800f13, 0x461c4000, 0xbf800000, 0xbf800f13, 0x3e23d70a],
  "0x102264080": [0x00000000, 0x3f000000, 0x3c243782, 0x3e23d70a],
  "0x1022644a8": [0x00000000],
  "0x1022648c8": [0x00000000, 0x3f800000, 0x461c4000],
  "0x102264d80": [0x00000000, 0x3f000000, 0x461c4000],
};

it("stores callee immediates whose bits are not the product eye scales", () => {
  assert.equal(f32Bits(EYE_SCALE_102263790_BITS), 0x3f800f13);
  assert.equal(f32Bits(EYE_SCALE_102263D48_BITS), 0xbf800f13);
  assert.equal(f32Bits(EYE_SCALE_102264080_BITS), 0x3f000000);
  assert.equal(f32Bits(EYE_FOLLOW_SCALES[0].scale), 0x3df5c29d);
  assert.equal(f32Bits(EYE_FOLLOW_SCALES[1].scale), 0x3f4cccde);
  assert.notEqual(f32Bits(EYE_SCALE_102263790_BITS), f32Bits(EYE_FOLLOW_SCALES[0].scale));
  assert.notEqual(f32Bits(EYE_SCALE_102263D48_BITS), f32Bits(EYE_FOLLOW_SCALES[0].scale));
  assert.notEqual(f32Bits(EYE_SCALE_102264080_BITS), f32Bits(EYE_FOLLOW_SCALES[1].scale));
  assert.notEqual(f32Bits(EYE_SCALE_102263790_BITS), 0x3d4ccccd);
  assert.notEqual(f32Bits(EYE_SCALE_102263D48_BITS), 0x3d4ccccd);
  assert.notEqual(f32Bits(EYE_SCALE_102264080_BITS), 0x3d4ccccd);
});

it("leaves the matching 0x102264080 move immediate out of the new constants", () => {
  assert.equal(f32Bits(EYE_CALL_102264080_MOVE), 0x3e23d70a);
  assert.ok(FUNCTION_F32_IMMEDIATES["0x102264080"].includes(0x3e23d70a));
  assert.notEqual(f32Bits(EYE_SCALE_102264080_BITS), 0x3e23d70a);
  assert.notEqual(f32Bits(EYE_SCALE_102263790_BITS), 0x3e23d70a);
  assert.notEqual(f32Bits(EYE_SCALE_102263D48_BITS), 0x3e23d70a);
});

it("does not find the other three product scales in those functions", () => {
  const missing = [
    ["0x1022644a8", 0x3d75c2aa],
    ["0x1022648c8", 0x3eccccee],
    ["0x102264d80", 0x3ee6666a],
  ] as const;
  for (const [call, productBits] of missing) {
    assert.equal(FUNCTION_F32_IMMEDIATES[call].includes(productBits), false);
  }
  assert.equal(FUNCTION_F32_IMMEDIATES["0x102263790"].includes(0x3df5c29d), false);
  assert.equal(FUNCTION_F32_IMMEDIATES["0x102264080"].includes(0x3f4cccde), false);
});
