import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cameraProjection,
  multiplyStickerMatrices,
  projectStickerQuad,
  stickerLocalMatrix,
  stickerMvp,
  stickerPoseMatrix,
  type StickerMatrix,
  type StickerQuad,
} from "../ui/src/lib/retouch/skinStickerGeometry.ts";

const IDENTITY: StickerMatrix = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function at(values: readonly number[], index: number): number {
  const value = values[index];
  if (typeof value !== "number") assert.fail("missing " + index);
  return value;
}

function closeMatrix(actual: readonly number[], expected: readonly number[], eps = 1e-9): void {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    const got = at(actual, index);
    const want = at(expected, index);
    assert.ok(Math.abs(got - want) <= eps, "index " + index + ": expected " + want + ", got " + got);
  }
}

function closeQuad(actual: StickerQuad, expected: StickerQuad, eps = 1e-12): void {
  for (let corner = 0; corner < 4; corner += 1) {
    const got = actual[corner];
    const want = expected[corner];
    assert.ok(got !== undefined && want !== undefined);
    closeMatrix(got, want, eps);
  }
}

describe("retouch sticker geometry", () => {
  it("multiplies column-major matrices and does not commute", () => {
    const left: StickerMatrix = [1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15, 4, 8, 12, 16];
    const right: StickerMatrix = [16, 12, 8, 4, 15, 11, 7, 3, 14, 10, 6, 2, 13, 9, 5, 1];
    assert.deepEqual(
      multiplyStickerMatrices(left, right),
      [80, 240, 400, 560, 70, 214, 358, 502, 60, 188, 316, 444, 50, 162, 274, 386],
    );
    assert.deepEqual(
      multiplyStickerMatrices(right, left),
      [386, 274, 162, 50, 444, 316, 188, 60, 502, 358, 214, 70, 560, 400, 240, 80],
    );
  });

  it("scales by the long-edge aspect and keeps translation outside the scale", () => {
    const tall = stickerLocalMatrix(50, 100, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [2, 2, 1] });
    assert.deepEqual(tall, [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const wide = stickerLocalMatrix(100, 50, { position: [5, 6, 7], rotation: [0, 0, 0], scale: [2, 4, 3] });
    assert.deepEqual(wide, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 3, 0, 5, 6, 7, 1]);
    const square = stickerLocalMatrix(8, 8, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [3, 5, 1] });
    assert.deepEqual(square, [3, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });

  it("applies local degrees as T * S * Rx * Ry * Rz", () => {
    const yawed = stickerLocalMatrix(10, 10, { position: [5, 6, 7], rotation: [0, 0, 90], scale: [1, 1, 1] });
    closeMatrix(yawed, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1], 1e-6);
    const turned = stickerLocalMatrix(10, 10, { position: [0, 0, 0], rotation: [90, 90, 0], scale: [1, 1, 1] });
    closeMatrix(turned, [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1], 1e-6);
  });

  it("uses an explicit identity when the pose axis is zero", () => {
    assert.deepEqual(
      stickerPoseMatrix({ translation: [9, 8, 7], rotation: [0, 0, 0] }),
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 8, 7, 1],
    );
    closeMatrix(
      stickerPoseMatrix({ translation: [0, 0, 0], rotation: [Math.PI / 2, 0, 0] }),
      [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1],
      1e-12,
    );
  });

  it("builds an OpenGL projection from 2 * max(width, height)", () => {
    const mid = cameraProjection(200, 100, 1000);
    assert.equal(mid[0], 2);
    assert.equal(mid[5], 4);
    assert.equal(mid[10], -2501 / 2499);
    assert.equal(mid[11], -1);
    assert.equal(mid[14], -5000 / 2499);
    assert.equal(mid[15], 0);
    for (const index of [1, 2, 3, 4, 6, 7, 8, 9, 12, 13]) assert.equal(at(mid, index), 0);

    const limit = cameraProjection(100, 100, 1e6);
    assert.equal(limit[10], -2_000_000 / 3000);
    assert.equal(limit[14], (-2 * 1_001_500 * 998_500) / 3000);

    const below = cameraProjection(100, 100, 1e6 - 1);
    const z = 1e6 - 1;
    const near = z - 1500;
    const far = z + 1500;
    assert.notEqual(near, 998_500);
    assert.equal(below[10], -(far + near) / (far - near));

    const behind = cameraProjection(10, 20, -4);
    assert.equal(behind[0], 4);
    assert.equal(behind[5], 2);
    assert.equal(behind[10], -1501 / 1499);
    assert.equal(behind[14], -3000 / 1499);
  });

  it("composes P * V * pose * local and projects the ref-size quad", () => {
    const pose = { translation: [0, 0, 2000] as const, rotation: [0, 0, 0] as const };
    const mvp = stickerMvp(100, 100, pose, IDENTITY);
    assert.equal(mvp[0], 2);
    assert.equal(mvp[5], 2);
    assert.equal(mvp[10], 4 / 3);
    assert.equal(mvp[11], 1);
    closeQuad(projectStickerQuad(mvp, 1) as StickerQuad, [
      [0.4995, 0.5005],
      [0.4995, 0.4995],
      [0.5005, 0.5005],
      [0.5005, 0.4995],
    ]);

    const shifted = stickerMvp(100, 100, { translation: [10, 0, 2000], rotation: [0, 0, 0] }, IDENTITY);
    const shiftedQuad = projectStickerQuad(shifted, 1);
    assert.ok(shiftedQuad !== null);
    closeMatrix(shiftedQuad[0], [0.5045, 0.5005], 1e-12);

    const local = stickerLocalMatrix(100, 100, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [2, 1, 1] });
    const scaled = projectStickerQuad(stickerMvp(100, 100, pose, local), 1);
    assert.ok(scaled !== null);
    closeMatrix(scaled[0], [0.499, 0.5005], 1e-12);
  });

  it("projects an identity quad to image uv and rejects invalid or degenerate input", () => {
    assert.deepEqual(projectStickerQuad(IDENTITY, 1), [
      [0, 1],
      [0, 0],
      [1, 1],
      [1, 0],
    ]);
    assert.equal(projectStickerQuad(IDENTITY, 0), null);
    assert.equal(projectStickerQuad(IDENTITY, -2), null);
    assert.equal(projectStickerQuad(IDENTITY, Number.NaN), null);
    assert.equal(projectStickerQuad(IDENTITY, Number.POSITIVE_INFINITY), null);

    const nan: StickerMatrix = [
      Number.NaN, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    assert.equal(projectStickerQuad(nan, 1), null);
    const infinite: StickerMatrix = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, Number.POSITIVE_INFINITY,
    ];
    assert.equal(projectStickerQuad(infinite, 1), null);

    const behind: StickerMatrix = [
      1, 0, 0, -1,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 0,
    ];
    assert.equal(projectStickerQuad(behind, 1), null);
    const flatW: StickerMatrix = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 0,
    ];
    assert.equal(projectStickerQuad(flatW, 1), null);

    const overflow: StickerMatrix = [
      0, 0, 0, 0,
      0, 0, 0, 0,
      0, 0, 1, 0,
      1, 0, 0, Number.MIN_VALUE,
    ];
    assert.equal(projectStickerQuad(overflow, 1), null);

    const collapsed: StickerMatrix = [
      0, 0, 0, 0,
      0, 0, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    assert.equal(projectStickerQuad(collapsed, 1), null);
  });
});
