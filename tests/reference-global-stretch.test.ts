import assert from "node:assert/strict";
import { it } from "node:test";
import { globalStretchFactor, globalStretchOffset, globalStretchRes } from "../ui/src/lib/retouch/referenceGlobalStretch.ts";

const uniforms = {
  orgMin: 0.4,
  orgMax: 0.8,
  resMin: 0.4,
  resMax: 0.9,
  factor: 1,
  orgScaleFactor: 0,
  moreRef: 1,
  orgRefRatio: 0,
};

it("uses the cubic end correction", () => {
  assert.equal(globalStretchFactor(0.5), (0.25 - 1) * 0.5);
});

it("places the three segments from the confirmed uniforms", () => {
  assert.ok(Math.abs(globalStretchRes(0.2, uniforms) - 0.190625) < 1e-12);
  assert.ok(Math.abs(globalStretchRes(0.6, uniforms) - 0.685625) < 1e-12);
  assert.ok(Math.abs(globalStretchRes(0.9, uniforms) - 0.96125) < 1e-12);
  assert.ok(Math.abs(globalStretchOffset(0.6, uniforms, 0.5) - (0.685625 - 0.6) * 0.5) < 1e-12);
  assert.equal(globalStretchOffset(0.6, uniforms, 0), 0);
});

it("clamps the resampled coordinate and rejects a zero span", () => {
  const pushed = { ...uniforms, resMax: 2 };
  assert.equal(globalStretchRes(0.9, pushed), 1);
  assert.throws(() => globalStretchRes(0.5, { ...uniforms, orgMin: 0.8 }), /degenerate/);
});
