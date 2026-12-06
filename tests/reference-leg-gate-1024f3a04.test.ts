import assert from "node:assert/strict";
import { it } from "node:test";
import { referenceLegGate1024f3a04 } from "../ui/src/lib/retouch/referenceLegGate1024f3a04.ts";

const f64 = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits, false);
  return view.getFloat64(0, false);
};

const f32 = (bits: number): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, bits, false);
  return view.getFloat32(0, false);
};

const threshold = f64(0x3fd3333333333333n);
const below = f32(0x3e999999);
const term338 = 4;
const term33c = 5;

it("keeps 338 and 33c when the fcvt input has the threshold bits", () => {
  const out = referenceLegGate1024f3a04(threshold, threshold, term338, term33c);
  assert.notEqual(out.at338, 0);
  assert.notEqual(out.at33c, 0);
});

it("zeros 338 and 33c when the fcvt input is below the threshold", () => {
  const out = referenceLegGate1024f3a04(below, below, term338, term33c);
  assert.equal(out.at338, 0);
  assert.equal(out.at33c, 0);
});
