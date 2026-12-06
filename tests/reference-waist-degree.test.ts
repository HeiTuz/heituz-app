import assert from "node:assert/strict";
import { it } from "node:test";
import { waistDegreeApply } from "../ui/src/lib/retouch/referenceWaistDegree.ts";

const base = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }];
const other = [{ x: 0, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 5 }];

it("moves each point by 3 * scale * span and then divides", () => {
  const result = waistDegreeApply({
    degree: 1,
    gate: 0,
    mix: 1,
    base,
    other,
    scale: 2,
    divisorX: 2,
    divisorY: 4,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.base, [{ x: 0, y: 0 }, { x: 1.5, y: 0 }, { x: 1.5, y: 1 }]);
  assert.deepEqual(result.other, [{ x: 0, y: 4.5 }, { x: 1.5, y: 5.25 }, { x: 1.5, y: 7 }]);
  assert.equal(result.slots[0], 0);
  assert.equal(result.slots[2], 0);
  assert.ok(Math.abs(result.slots[1] - (0.08 / 2) * 1.8) < 1e-12);
});

it("keeps the point move when degree changes and only the middle slot follows it", () => {
  const result = waistDegreeApply({
    degree: 2,
    gate: -1,
    mix: 1,
    base,
    other,
    scale: 2,
    divisorX: 2,
    divisorY: 4,
  });
  assert.deepEqual(result.other[0], { x: 0, y: 4.5 });
  assert.equal(result.slots[0], 0);
  assert.equal(result.slots[2], 0);
  assert.ok(Math.abs(result.slots[1] - (2 * 0.08 / 2) * 1.8) < 1e-12);
});

it("stops before moving when the gate distance is inside the weight", () => {
  const result = waistDegreeApply({
    degree: 1,
    gate: 0.5,
    mix: 1,
    base,
    other,
    scale: 2,
    divisorX: 2,
    divisorY: 4,
    reference: { x: 0, y: 0 },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.base, base);
  assert.deepEqual(result.other, other);
  assert.deepEqual(result.slots, []);
});

it("rejects a zero scale, divisor, direction, or a count other than 3", () => {
  const common = { degree: 1, gate: 0, mix: 1, base, other, scale: 2, divisorX: 2, divisorY: 4 };
  assert.throws(() => waistDegreeApply({ ...common, scale: 0 }), /scale is zero/);
  assert.throws(() => waistDegreeApply({ ...common, divisorX: 0 }), /divisor is zero/);
  assert.throws(() => waistDegreeApply({ ...common, other: base }), /direction is zero/);
  assert.throws(() => waistDegreeApply({ ...common, base: base.slice(0, 2), other: other.slice(0, 2) }), /3 points/);
});
