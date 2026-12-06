import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyMultipleDegreeLiquidSample } from "../ui/src/lib/retouch/referenceLiquid.ts";
import { bodyRefineSample } from "../ui/src/lib/retouch/referenceBodyRefine.ts";

it("moves the sample before the next liquid point sees it", () => {
  const sample = bodyMultipleDegreeLiquidSample({
    point: { x: 0.5, y: 0.5 },
    src: [{ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.5 }],
    dst: [{ x: 0.6, y: 0.5 }, { x: 0.4, y: 0.7 }],
    sizes: [1, 1],
    degrees: [1, 1],
    invAspect: 1,
    zoom: 1,
  });
  assert.ok(Math.abs(sample.x - 0.4) < 1e-12);
  assert.ok(Math.abs(sample.y - 0.3) < 1e-12);
});

it("keeps a negative degree signed and can zero the offset at the protected edge", () => {
  const negative = bodyMultipleDegreeLiquidSample({
    point: { x: 0.5, y: 0.5 },
    src: [{ x: 0.5, y: 0.5 }],
    dst: [{ x: 0.7, y: 0.5 }],
    sizes: [1],
    degrees: [-2],
    invAspect: 1,
    zoom: 1,
  });
  assert.ok(Math.abs(negative.x - (0.5 - 0.2 * -4)) < 1e-12);
  const edge = bodyMultipleDegreeLiquidSample({
    point: { x: 0, y: 0.5 },
    src: [{ x: 0, y: 0.5 }],
    dst: [{ x: 0.1, y: 0.5 }],
    sizes: [1],
    degrees: [1],
    invAspect: 1,
    zoom: 1,
    protectX: true,
    edgeSuppression: 2,
  });
  assert.equal(edge.x, 0);
  assert.throws(() => bodyMultipleDegreeLiquidSample({
    point: { x: 0, y: 0 },
    src: Array.from({ length: 26 }, () => ({ x: 0, y: 0 })),
    dst: Array.from({ length: 26 }, () => ({ x: 0, y: 0 })),
    sizes: Array(26).fill(1),
    degrees: Array(26).fill(1),
    invAspect: 1,
    zoom: 1,
  }), /at most 25/);
});

it("mixes the refined coordinate only when the mask degree is above 0.01", () => {
  assert.deepEqual(
    bodyRefineSample({ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.4 }, 0),
    { x: 0.6, y: 0.4 },
  );
  const mixed = bodyRefineSample({ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.4 }, 0.5);
  assert.ok(Math.abs(mixed.x - 0.4) < 1e-12);
  assert.ok(Math.abs(mixed.y - 0.3) < 1e-12);
  assert.deepEqual(
    bodyRefineSample({ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.4 }, 1),
    { x: 0.2, y: 0.2 },
  );
});
