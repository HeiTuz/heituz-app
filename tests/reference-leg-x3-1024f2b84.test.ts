import assert from "node:assert/strict";
import { it } from "node:test";
import { legX31024f2b84Product } from "../ui/src/lib/retouch/referenceLegX3_1024f2b84.ts";

const bits = (value: number): bigint => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false);
};

const zeros = {
  p0x80: 0,
  p0x84: 0,
  p0x88: 0,
  p0x8c: 0,
  p0x90: 0,
  p0x94: 0,
  p0x98: 0,
  p0x9c: 0,
};

it("multiplies a unit low pair by the movk scale", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x80: 1 });
  assert.equal(bits(result), 0xbfc999999999999an);
});

it("keeps the 3-4-5 pair on the low lanes", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x80: 3, p0x84: 4 });
  assert.equal(bits(result), 0xbff0000000000000n);
});

it("keeps the 5-12-13 pair on the high lanes", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x88: 5, p0x8c: 12 });
  assert.equal(bits(result), 0xc004cccccccccccdn);
});

it("selects the longer pair from either lane", () => {
  const lowLonger = legX31024f2b84Product({
    ...zeros,
    p0x80: 5,
    p0x84: 12,
    p0x88: 3,
    p0x8c: 4,
  });
  const highLonger = legX31024f2b84Product({
    ...zeros,
    p0x80: 3,
    p0x84: 4,
    p0x88: 5,
    p0x8c: 12,
  });
  assert.equal(bits(lowLonger), 0xc004cccccccccccdn);
  assert.equal(bits(highLonger), bits(lowLonger));
});

it("squares a negative low pair before the scale", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x80: -3, p0x84: -4 });
  assert.equal(bits(result), 0xbff0000000000000n);
});

it("returns -0 when both pairs are zero", () => {
  assert.equal(bits(legX31024f2b84Product(zeros)), 0x8000000000000000n);
});

it("rounds the 0.1, 0.2 low pair in f32 before scaling", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x80: 0.1, p0x84: 0.2 });
  assert.equal(bits(result), 0xbfa6e5b7e6666667n);
});

it("overflows an f32 square to -infinity", () => {
  const result = legX31024f2b84Product({ ...zeros, p0x80: 1e20 });
  assert.equal(bits(result), 0xfff0000000000000n);
});
