import assert from "node:assert/strict";
import { it } from "node:test";
import { enhanceCircleSample } from "../ui/src/lib/retouch/referenceEnhanceBreast.ts";

const aspect = { x: 1, y: 1 };

it("pulls an inside sample toward the centre when the mask is open", () => {
  const sample = enhanceCircleSample({ x: 0.5, y: 0 }, { x: 0, y: 0 }, 1, 1, 0, aspect);
  assert.ok(Math.abs(sample.x - 0.125) < 1e-12);
  assert.equal(sample.y, 0);
});

it("leaves a protected pixel and an outside pixel unchanged", () => {
  assert.deepEqual(enhanceCircleSample({ x: 0.5, y: 0 }, { x: 0, y: 0 }, 1, 1, 1, aspect), { x: 0.5, y: 0 });
  assert.deepEqual(enhanceCircleSample({ x: 2, y: 0 }, { x: 0, y: 0 }, 1, 1, 0, aspect), { x: 2, y: 0 });
});

it("divides by the aspect before the radius test and multiplies back", () => {
  const sample = enhanceCircleSample({ x: 1, y: 0 }, { x: 0, y: 0 }, 1, 1, 0, { x: 2, y: 1 });
  assert.ok(Math.abs(sample.x - 0.25) < 1e-12);
  assert.equal(sample.y, 0);
  assert.throws(() => enhanceCircleSample({ x: 0, y: 0 }, { x: 0, y: 0 }, 1, 1, 0, { x: 0, y: 1 }), /aspect is zero/);
});
