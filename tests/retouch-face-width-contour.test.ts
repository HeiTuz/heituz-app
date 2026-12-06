import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { faceWidthContour } from "../ui/src/lib/retouch/face/faceWidthContour.ts";
import { createFaceCtx } from "../ui/src/lib/retouch/face/context.ts";
import { composeHandles, type Handle } from "../ui/src/lib/retouch/face/handle.ts";
import { MAP_SIZE, realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const ctx = createFaceCtx(realLandmarks, detection);
assert.ok(ctx, "fixture must build a face context");

function warp(handles: readonly Handle[], px: number, py: number): readonly [number, number] {
  return composeHandles(px / MAP_SIZE, py / MAP_SIZE, handles);
}

function offsetFw(index: number, handles: readonly Handle[]): number {
  const p = realLandmarks[index];
  const [sx] = warp(handles, p.x * MAP_SIZE, p.y * MAP_SIZE);
  return (p.x - sx) * detection.original.width / ctx.fw;
}

function centreOfMass(handles: readonly Handle[]): number {
  let total = 0, weightedX = 0;
  const { width, height } = detection.original;
  for (let y = 8; y < MAP_SIZE; y += 8) for (let x = 8; x < MAP_SIZE; x += 8) {
    const [sx, sy] = warp(handles, x, y);
    const amount = Math.hypot((x / MAP_SIZE - sx) * width, (y / MAP_SIZE - sy) * height);
    total += amount;
    weightedX += amount * x;
  }
  assert.ok(total > 0, "the handles must move the map");
  return weightedX / total;
}

const LEFT_SIDE = [356, 454, 379] as const;
const RIGHT_SIDE = [127, 234, 150] as const;

describe("faceWidthContour", () => {
  it("moves nothing when both sides are zero (identity)", () => {
    assert.deepEqual(faceWidthContour(ctx, { left: 0, right: 0 }), []);
  });

  it("moves temple, cheek and jaw outward on both sides, cheek widest", () => {
    const handles = faceWidthContour(ctx, { left: 0.5, right: 0.5 });
    for (const [r, l] of [[127, 356], [234, 454], [172, 397]] as const) {
      assert.ok(offsetFw(r, handles) < 0, `landmark ${r} moves toward the photo's left`);
      assert.ok(offsetFw(l, handles) > 0, `landmark ${l} moves toward the photo's right`);
    }
    const width = (indices: readonly number[]) => Math.max(...indices.map((index) => Math.abs(offsetFw(index, handles))));
    assert.ok(width([172, 397]) > 0, "the jaw contour moves, unlike the old cheek-only builder");
    assert.ok(width([234, 454]) > width([172, 397]), "cheek travel exceeds jaw travel");
  });

  it("keeps one contour direction per side and the sides opposite", () => {
    const handles = faceWidthContour(ctx, { left: 0.5, right: 0.5 });
    assert.deepEqual([...new Set(LEFT_SIDE.map((index) => Math.sign(offsetFw(index, handles))))], [1],
      "person's left contour shares one direction");
    assert.deepEqual([...new Set(RIGHT_SIDE.map((index) => Math.sign(offsetFw(index, handles))))], [-1],
      "person's right contour shares the opposite direction");
  });

  it("acts only on the requested side", () => {
    const centre = MAP_SIZE / 2;
    const leftOnly = faceWidthContour(ctx, { left: 0.5, right: 0 });
    const rightOnly = faceWidthContour(ctx, { left: 0, right: 0.5 });
    assert.ok(centreOfMass(leftOnly) > centre, "left slider moves the photo's right side");
    assert.ok(centreOfMass(rightOnly) < centre, "right slider moves the photo's left side");
    for (const index of RIGHT_SIDE) assert.equal(offsetFw(index, leftOnly), 0, "opposite side must not move");
    for (const index of LEFT_SIDE) assert.equal(offsetFw(index, rightOnly), 0, "opposite side must not move");
  });

  it("stays within the allowed handle travel at the extremes", () => {
    for (const [side, v] of [["left", 1], ["left", -1], ["right", 1], ["right", -1]] as const) {
      for (const handle of faceWidthContour(ctx, { left: v, right: v })) {
        const travel = Math.hypot(handle.dx * detection.original.width, handle.dy * detection.original.height) / ctx.fw;
        assert.ok(travel <= 0.45 * 0.19 + 1e-9, `travel ${travel} exceeds 0.45 radius at ${side} ${v}`);
      }
    }
  });
});
