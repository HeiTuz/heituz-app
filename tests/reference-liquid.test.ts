import assert from "node:assert/strict";
import { it } from "node:test";
import {
  bodyLiquidOffset,
  bodyLiquidAtPoint,
  bodyLiquidSample,
  bodyLiquidSamplePoints,
  bodySelfRefreshLiquidSample,
  bodyMultipleDegreeLiquidOffset,
  cosineWindow,
  liquidRadius,
  liquidSmoothCoord,
  protectedOffset,
} from "../ui/src/lib/retouch/referenceLiquid.ts";

it("rejects a zero cosine-window radius", () => {
  assert.throws(() => cosineWindow(0.2, 0), RangeError);
});

it("applies the body-liquid offset only inside r < R", () => {
  const R = 0.5;
  const dst = { x: 0.3, y: 0.1 };
  const src = { x: 0.1, y: 0.1 };
  const scale = 1.3;
  const expected = cosineWindow(0.2, R);
  const inside = bodyLiquidOffset(src, dst, 2, R, scale);
  assert.equal(inside.x, 0.2 * 2 * expected * scale * scale);
  assert.equal(inside.y, 0);
  assert.deepEqual(bodyLiquidOffset({ x: 0.8, y: 0.1 }, dst, 2, R, scale), { x: 0, y: 0 });
});

it("keeps negative degrees moving against dst-src in the multi-degree formula", () => {
  const src = { x: 0.1, y: 0.1 };
  const dst = { x: 0.35, y: 0.1 };
  const w = cosineWindow(0.25, 1);
  const positive = bodyMultipleDegreeLiquidOffset(src, dst, 2, 0.25, 1, 3);
  const negative = bodyMultipleDegreeLiquidOffset(src, dst, 2, 0.25, 1, -3);
  assert.equal(positive.x, 0.25 * 2 * w * 3 * 3);
  assert.equal(negative.x, 0.25 * 2 * w * -3 * 3);
  assert.equal(positive.y, 0);
  assert.equal(negative.y, -0);
});

it("uses the scalar invAspect length for the liquid radius", () => {
  const radius = liquidRadius({ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.35 }, 1.6);
  assert.equal(radius, Math.hypot(0.2 * 1.6, 0.15 * 1.6));
  assert.equal(radius, 1.6 * Math.hypot(0.2, 0.15));
});

it("scales both offset components by 1 - maskR", () => {
  const offset = { x: 4, y: -2 };
  assert.deepEqual(protectedOffset(offset, 0.25), { x: 3, y: -1.5 });
  assert.deepEqual(protectedOffset(offset, 0), offset);
  assert.deepEqual(protectedOffset(offset, 1), { x: 0, y: -0 });
});

it("compares the aspect-normalized pixel distance with the point-pair radius", () => {
  const src = { x: 0.4, y: 0.4 };
  const dst = { x: 0.6, y: 0.4 };
  const atSrc = bodyLiquidAtPoint(src, src, dst, 2, 1, 1);
  assert.ok(Math.abs(atSrc.x - 0.2 * 2) < 1e-12);
  assert.equal(atSrc.y, 0);
  assert.deepEqual(bodyLiquidAtPoint({ x: 0.9, y: 0.4 }, src, dst, 2, 1, 1), { x: 0, y: 0 });
});

it("fades the liquid sample at the frame edge and keeps the centre", () => {
  assert.equal(liquidSmoothCoord({ x: 0.5, y: 0.5 }), 1);
  assert.equal(liquidSmoothCoord({ x: 0, y: 0.5 }), 0);
  const centreSrc = { x: 0.5, y: 0.5 };
  const centre = bodyLiquidSample(centreSrc, centreSrc, { x: 0.7, y: 0.5 }, 1, 1, 1);
  assert.ok(Math.abs(centre.x - (0.5 - 0.2)) < 1e-12);
  const edgeSrc = { x: 0.05, y: 0.5 };
  const fade = 2.49 - Math.abs(4.98 * (0.05 - 0.5));
  const edge = bodyLiquidSample(edgeSrc, edgeSrc, { x: 0.15, y: 0.5 }, 1, 1, 1);
  assert.ok(Math.abs(edge.x - (0.05 - 0.1 * fade)) < 1e-12);
});

it("adds up to six body-liquid pairs before the edge fade", () => {
  const point = { x: 0.5, y: 0.5 };
  const src = [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }];
  const dst = [{ x: 0.6, y: 0.5 }, { x: 0.5, y: 0.7 }];
  const sample = bodyLiquidSamplePoints(point, src, dst, [1, 1], 1, 1);
  assert.ok(Math.abs(sample.x - 0.4) < 1e-12);
  assert.ok(Math.abs(sample.y - 0.3) < 1e-12);
  assert.throws(() => bodyLiquidSamplePoints(point, src, dst.slice(0, 1), [1, 1], 1, 1), /length mismatch/);
  const seven = Array.from({ length: 7 }, () => point);
  assert.throws(() => bodyLiquidSamplePoints(point, seven, seven, Array(7).fill(1), 1, 1), /at most 6/);
});

it("refreshes each liquid point from the moved sample and fades that point", () => {
  const sample = bodySelfRefreshLiquidSample(
    { x: 0.5, y: 0.5 },
    [{ x: 0.5, y: 0.5 }, { x: 0.3, y: 0.5 }],
    [{ x: 0.6, y: 0.5 }, { x: 0.3, y: 0.7 }],
    [1, 1],
    1,
    1,
    2,
  );
  assert.ok(Math.abs(sample.x - 0.3) < 1e-12);
  assert.ok(Math.abs(sample.y - 0.1) < 1e-12);
  const edge = bodySelfRefreshLiquidSample({ x: 0, y: 0.5 }, [{ x: 0, y: 0.5 }], [{ x: 0.1, y: 0.5 }], [1], 1, 1, 1);
  assert.equal(edge.x, 0);
  assert.equal(edge.y, 0.5);
  const many = Array.from({ length: 26 }, () => ({ x: 0, y: 0 }));
  assert.throws(() => bodySelfRefreshLiquidSample({ x: 0, y: 0 }, many, many, Array(26).fill(1), 1, 1, 1), /at most 25/);
});
