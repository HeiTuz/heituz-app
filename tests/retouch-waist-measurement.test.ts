import assert from "node:assert/strict";
import { it } from "node:test";
import { waistConsistentFlow } from "../scripts/reference-parity/waist-consistency.mjs";

function grid(dx: number) {
  return { x0: 0, y0: 0, cols: 5, rows: 5, step: 8,
    dx: new Float32Array(25).fill(dx), dy: new Float32Array(25), valid: new Uint8Array(25).fill(1) };
}

it("retains a reversible translation without mutating the original validity mask", () => {
  const forward = grid(2), reverse = grid(-2);
  const filtered = waistConsistentFlow(forward, reverse);
  assert.equal(filtered.valid[12], 1);
  assert.equal(filtered.valid[14], 0);
  assert.deepEqual(forward.valid, new Uint8Array(25).fill(1));
});

it("rejects a textured but inconsistent correspondence", () => {
  const forward = grid(2), reverse = grid(2);
  const filtered = waistConsistentFlow(forward, reverse);
  assert.equal(filtered.valid.reduce((sum, value) => sum + value, 0), 0);
});

it("rejects reverse interpolation across an invalid neighbor", () => {
  const forward = grid(2), reverse = grid(-2);
  reverse.valid[18] = 0;
  const filtered = waistConsistentFlow(forward, reverse);
  assert.equal(filtered.valid[12], 0);
  assert.equal(filtered.valid[6], 1);
});

it("keeps an invalid forward cell excluded even when its reverse matches", () => {
  const forward = grid(2), reverse = grid(-2);
  forward.valid[12] = 0;
  const filtered = waistConsistentFlow(forward, reverse);
  assert.equal(filtered.valid[12], 0);
});
