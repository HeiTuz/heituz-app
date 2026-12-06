import assert from "node:assert/strict";
import { it } from "node:test";
import { skinGlossBoundsOfPixels, skinGlossMeshRoi, projectSkinGlossPixelRoi } from "../ui/src/lib/retouch/skinGlossRoi.ts";

it("expands by half a pixel, truncates and keeps exclusive extents without padding", () => {
  const points = [{ x: 10.2, y: 20.2 }, { x: 30.8, y: 40.8 }];
  const before = structuredClone(points);
  assert.deepEqual(skinGlossBoundsOfPixels(points, 100, 100), { left: 9, top: 19, width: 22, height: 22 });
  assert.deepEqual(points, before);
  assert.deepEqual(skinGlossBoundsOfPixels([{ x: -10, y: -20 }, { x: 200, y: 300 }], 100, 80), { left: 0, top: 0, width: 99, height: 79 });
});

it("projects endpoints separately before subtracting miniature extents", () => {
  const roi = { left: 1, top: 1, width: 7, height: 7 };
  assert.deepEqual(projectSkinGlossPixelRoi(roi, 0.4, 10, 10), { left: 0, top: 0, width: 3, height: 3 });
  assert.equal(projectSkinGlossPixelRoi(roi, 0.1, 10, 10), null);
  assert.equal(projectSkinGlossPixelRoi({ left: 0, top: 0, width: 8, height: 6 }, 0.25, 3, 2), null);
  assert.equal(projectSkinGlossPixelRoi(roi, 2, 15, 15), null);
  assert.deepEqual(projectSkinGlossPixelRoi(roi, 2, 16, 16), { left: 2, top: 2, width: 14, height: 14 });
});

it("uses supplied public mesh coordinates and rejects tiny or malformed meshes", () => {
  const face = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  face[0] = { x: 0.1, y: 0.2, z: 0 };
  face[477] = { x: 0.9, y: 0.8, z: 0 };
  const before = structuredClone(face);
  assert.deepEqual(skinGlossMeshRoi(face, 100, 200), { left: 9, top: 39, width: 81, height: 121 });
  assert.deepEqual(face, before);
  assert.equal(skinGlossMeshRoi(face.slice(1), 100, 200), null);
  assert.equal(skinGlossMeshRoi(new Array(478), 100, 200), null);
  assert.equal(skinGlossMeshRoi(Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 })), 100, 200), null);
});

it("rejects invalid dimensions, sparse points and nonfinite float32 coordinates", () => {
  for (const dimension of [0, -1, 1.5, NaN, Infinity, 16777217]) {
    assert.equal(skinGlossBoundsOfPixels([{ x: 1, y: 1 }], dimension, 10), null);
  }
  for (const x of [NaN, Infinity, 1e40]) assert.equal(skinGlossBoundsOfPixels([{ x, y: 1 }], 100, 100), null);
  assert.equal(skinGlossBoundsOfPixels([], 100, 100), null);
  assert.equal(skinGlossBoundsOfPixels(new Array(2), 100, 100), null);
  for (const scale of [0, -1, NaN, Infinity, 1e40]) assert.equal(projectSkinGlossPixelRoi({ left: 1, top: 1, width: 7, height: 7 }, scale, 100, 100), null);
  for (const key of ["left", "top", "width", "height"]) assert.equal(projectSkinGlossPixelRoi({ left: 1, top: 1, width: 7, height: 7, [key]: 1.5 }, 1, 100, 100), null);
});
