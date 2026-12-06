import assert from "node:assert/strict";
import { it } from "node:test";
import {
  WAIST_LENGTH_416_EPSILON_BITS,
  WAIST_LENGTH_416_HALF_BITS,
  WAIST_LENGTH_416_NEG_HALF_BITS,
  WAIST_LENGTH_416_ONE_BITS,
  WAIST_LENGTH_416_OUTSIDE_BITS,
  WAIST_LENGTH_416_SLOT4C_BITS,
  referenceWaistLength416,
  type ReferenceWaistLength416Input,
} from "../ui/src/lib/retouch/referenceWaistLength416.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];

const bits = (value: number): number => {
  const view = new Uint32Array(1);
  new Float32Array(view.buffer)[0] = value;
  return view[0];
};

const opened = (): ReferenceWaistLength416Input => ({
  listCount: 1,
  copy2c4: [0x11223344, 0x55667788],
  degree: -1,
  walkBit0: true,
  boundCount: 1,
  lows: [[-1, -1]],
  highs: [[1, 1]],
  truncDim: [3, 5],
  flag90: 1,
  matched: true,
  numer: [3, 3],
  divDim: [4, 4],
  byte2a9: 1,
  byte2cc: 1,
  copy2d0: [0x01020304, 0xa0b0c0d0],
});

it("keeps the mov immediates as those f32 bits", () => {
  assert.equal(WAIST_LENGTH_416_NEG_HALF_BITS, 0xbf000000);
  assert.equal(WAIST_LENGTH_416_HALF_BITS, 0x3f000000);
  assert.equal(WAIST_LENGTH_416_ONE_BITS, 0x3f800000);
  assert.equal(WAIST_LENGTH_416_OUTSIDE_BITS, 0xbf800000);
  assert.equal(WAIST_LENGTH_416_EPSILON_BITS, 0x3a83126f);
  assert.equal(WAIST_LENGTH_416_SLOT4C_BITS, 0x46fffe00);
  assert.equal(bits(f32(WAIST_LENGTH_416_SLOT4C_BITS)), 0x46fffe00);
  assert.notEqual(bits(f32(WAIST_LENGTH_416_SLOT4C_BITS)), 0x47000000);
  assert.equal(f32(WAIST_LENGTH_416_NEG_HALF_BITS), -0.5);
  assert.equal(f32(WAIST_LENGTH_416_HALF_BITS), 0.5);
  assert.equal(f32(WAIST_LENGTH_416_ONE_BITS), 1);
  assert.equal(f32(WAIST_LENGTH_416_OUTSIDE_BITS), -1);
});

it("writes nothing when the list count is not 1", () => {
  const stores = referenceWaistLength416({ ...opened(), listCount: 2 });
  assert.equal(stores.at2c4, null);
  assert.equal(stores.stackLo, null);
  assert.equal(stores.at2a4, null);
  assert.equal(stores.at2a8, null);
  assert.equal(stores.at4c, null);
});

it("copies +0x2c4 and stops when fabs(degree) is not greater than the epsilon", () => {
  const stores = referenceWaistLength416({ ...opened(), degree: f32(0x3a83126f) });
  assert.deepEqual(stores.at2c4, [0x11223344, 0x55667788]);
  assert.equal(stores.stackLo, null);
  assert.equal(stores.stackSpan, null);
  assert.equal(stores.at2a4, null);
  assert.equal(stores.base, null);
  assert.equal(stores.at4c, null);
});

it("copies +0x2c4 and stops when the walk bit is clear", () => {
  const stores = referenceWaistLength416({ ...opened(), walkBit0: false });
  assert.deepEqual(stores.at2c4, [0x11223344, 0x55667788]);
  assert.equal(stores.stackLo, null);
  assert.equal(stores.at2a4, null);
});

it("stores the trunc pair and skips +0x2a4 when either span is not greater than 0", () => {
  const stores = referenceWaistLength416({
    ...opened(),
    lows: [[0, 0]],
    highs: [[1, 0]],
    truncDim: [10, 1],
  });
  assert.equal(Object.is(stores.stackLo?.[0], -0), true);
  assert.equal(Object.is(stores.stackLo?.[1], -0), true);
  assert.equal(stores.stackSpan?.[0], 10);
  assert.equal(stores.stackSpan?.[1], 0);
  assert.equal(stores.at2a4, null);
  assert.equal(stores.stack10, null);
  assert.equal(stores.at4c, null);
  assert.notEqual(stores.stackLo?.[0], -0.5);
  assert.notEqual(stores.stackSpan?.[0], 0.5);
});

it("keeps the initial 1 and 0 inside the point min and max", () => {
  const stores = referenceWaistLength416({
    ...opened(),
    lows: [[2, 2]],
    highs: [[2, 2]],
    truncDim: [10, 10],
    matched: false,
  });
  assert.deepEqual(stores.stackLo, [9, 9]);
  assert.deepEqual(stores.stackSpan, [11, 11]);
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
});

it("writes the reciprocal at +0x288 and the +0x2a8 copy, and leaves sp+0x10 alone", () => {
  const stores = referenceWaistLength416(opened());
  assert.deepEqual(stores.stackLo, [-3, -5]);
  assert.deepEqual(stores.stackSpan, [6, 10]);
  assert.equal(stores.stack10, null);
  assert.equal(stores.base, 0x288);
  assert.equal(stores.at2a4, 4);
  assert.notEqual(stores.at2a4, 1);
  assert.notEqual(bits(stores.at2a4 ?? 0), 0xbf800000);
  assert.deepEqual(stores.at2a8, [0x01020304, 0xa0b0c0d0]);
  assert.deepEqual(stores.at2c4, [0x11223344, 0x55667788]);
});

it("uses 1-rx and 1-ry, so a 0.75 ratio stores 4 rather than 1/0.75", () => {
  const stores = referenceWaistLength416(opened());
  const onlyRatios = Math.fround(1 / 0.75);
  assert.equal(stores.at2a4, 4);
  assert.notEqual(stores.at2a4, onlyRatios);
});

it("writes the same reciprocal at +0x278 and the swapped sum at sp+0x10", () => {
  const stores = referenceWaistLength416({ ...opened(), flag90: 0 });
  assert.equal(stores.base, 0x278);
  assert.equal(stores.at2a4, 4);
  assert.deepEqual(stores.at2a8, [0x01020304, 0xa0b0c0d0]);
  assert.deepEqual(stores.stack10, [5, 3]);
  assert.equal(stores.at4c, null);
});

it("stores the outside word and skips +0x2a8 when a marker byte is 0", () => {
  const stores = referenceWaistLength416({ ...opened(), byte2a9: 0 });
  assert.equal(stores.base, 0x288);
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
});

it("stores the outside word when +0x2cc is 0", () => {
  const stores = referenceWaistLength416({ ...opened(), byte2cc: 0 });
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
});

it("stores the outside word when degree is not negative", () => {
  const stores = referenceWaistLength416({ ...opened(), degree: 1 });
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
  assert.equal(stores.stack10, null);
});

it("stores the outside word when x22 is null, without reading the marker bytes", () => {
  const stores = referenceWaistLength416({
    ...opened(),
    matched: false,
    byte2a9: 1,
    byte2cc: 1,
    degree: -1,
  });
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
});

it("on the +0x278 outside path, still adds the trunc pair when both div words are nonzero", () => {
  const stores = referenceWaistLength416({ ...opened(), flag90: 0, degree: 1 });
  assert.equal(stores.base, 0x278);
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.at2a8, null);
  assert.deepEqual(stores.stack10, [5, 3]);
});

it("stores 0x46fffe00 at [x20+0x4c] when flag90 is 0 and either s32 is 0", () => {
  const low = referenceWaistLength416({ ...opened(), flag90: 0, divDim: [0, 4], matched: false });
  const high = referenceWaistLength416({ ...opened(), flag90: 0, divDim: [4, 0], matched: false });
  const both = referenceWaistLength416({ ...opened(), flag90: 0, divDim: [0, 0], matched: false });
  assert.equal(bits(low.at4c ?? Number.NaN), 0x46fffe00);
  assert.equal(bits(high.at4c ?? Number.NaN), 0x46fffe00);
  assert.equal(bits(both.at4c ?? Number.NaN), 0x46fffe00);
  assert.equal(low.at4c, f32(WAIST_LENGTH_416_SLOT4C_BITS));
  assert.notEqual(bits(low.at4c ?? 0), 0x47000000);
});

it("leaves [x20+0x4c] unset from divDim when flag90 is not 0", () => {
  const stores = referenceWaistLength416({ ...opened(), flag90: 1, divDim: [0, 4], matched: false });
  assert.equal(stores.base, 0x288);
  assert.equal(stores.at4c, null);
});

it("skips sp+0x10 when either div word is 0, after +0x2a4 was already chosen", () => {
  const stores = referenceWaistLength416({ ...opened(), flag90: 0, divDim: [4, 0], matched: false });
  assert.equal(bits(stores.at2a4 ?? Number.NaN), 0xbf800000);
  assert.equal(stores.stack10, null);
});

it("truncates toward zero, so -3.5 becomes -3", () => {
  const stores = referenceWaistLength416(opened());
  assert.equal(stores.stackLo?.[0], -3);
  assert.notEqual(stores.stackLo?.[0], -4);
});
