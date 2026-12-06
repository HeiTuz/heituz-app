import assert from "node:assert/strict";
import { it } from "node:test";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { buildFacePoseCorrespondences } from "../ui/src/lib/retouch/facePoseCorrespondences.ts";
import type { StickerVec3 } from "../ui/src/lib/retouch/skinStickerGeometry.ts";

const canonical: StickerVec3[] = Array.from({ length: 468 }, () => [1, 2, 3]);
const face: Landmark[] = Array.from({ length: 478 }, () => ({ x: .25, y: .75, z: .1 }));

it("converts model axes and independent image dimensions without mutating either input", () => {
  const points = buildFacePoseCorrespondences(canonical, face, { width: 200, height: 100 });
  assert.ok(points !== null);
  assert.equal(points.length, 16);
  for (const point of points) assert.deepEqual(point, { world: [1, -2, -3], image: [50, 75] });
  assert.deepEqual(canonical[70], [1, 2, 3]);
  assert.deepEqual(face[70], { x: .25, y: .75, z: .1 });
});

it("pairs every selected image point with the canonical point of the same landmark id", () => {
  const model: StickerVec3[] = Array.from({ length: 468 }, (_, id) => [id + 1, 100 + id, 200 - id]);
  const detected: Landmark[] = Array.from({ length: 478 }, (_, id) => ({ x: (id + 1) / 1000, y: (id + 1) / 2000, z: 0 }));
  const points = buildFacePoseCorrespondences(model, detected, { width: 200, height: 100 });
  assert.ok(points !== null);
  for (const point of points) {
    const id = point.world[0] - 1;
    assert.deepEqual(point.world, [id + 1, -(100 + id), -(200 - id)]);
    assert.deepEqual(point.image, [(id + 1) / 1000 * 200, (id + 1) / 2000 * 100]);
  }
});

it("rejects missing or nonfinite correspondences while allowing visible frame-edge points", () => {
  assert.equal(buildFacePoseCorrespondences(canonical.slice(0, 467), face, { width: 200, height: 100 }), null);
  assert.equal(buildFacePoseCorrespondences(canonical, face.slice(0, 467), { width: 200, height: 100 }), null);
  assert.equal(buildFacePoseCorrespondences(canonical, face, { width: 0, height: 100 }), null);
  assert.equal(buildFacePoseCorrespondences(canonical, face, { width: Infinity, height: 100 }), null);
  const invalidModel = canonical.map((point, index) => index === 70 ? [NaN, 2, 3] satisfies StickerVec3 : point);
  assert.equal(buildFacePoseCorrespondences(invalidModel, face, { width: 200, height: 100 }), null);
  const invalidFace = face.map((point, index) => index === 70 ? { ...point, x: NaN } : point);
  assert.equal(buildFacePoseCorrespondences(canonical, invalidFace, { width: 200, height: 100 }), null);
  const edge = face.map(point => ({ ...point, x: -0.01, y: 1.01 }));
  const points = buildFacePoseCorrespondences(canonical, edge, { width: 200, height: 100 });
  assert.ok(points !== null);
  assert.deepEqual(points[0].image, [-2, 101]);
});
