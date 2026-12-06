import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { FACE_OVAL } from "../ui/src/lib/retouch/skinGeometry.ts";
import {
  applyFaceSizeWarp, buildFaceSizeMesh, faceSizeMeshForFace, faceSizeMeshSource, faceSizeScale,
} from "../ui/src/lib/retouch/face/faceSizeMesh.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

function mesh(value: number) {
  const result = buildFaceSizeMesh(realLandmarks, value);
  assert.ok(result);
  return result;
}

it("keeps neutral coordinates byte-identical", () => {
  const map = bodyDisplacement(DEFAULT_BODY, 64, 64);
  const before = map.data.slice();
  applyFaceSizeWarp(map.data, 64, 64, normalizeFace({}), realDetection());
  assert.deepEqual(map.data, before);
  assert.equal(buildFaceSizeMesh(realLandmarks, 0), null);
});

it("inverts the same affine scale at both eyes, nose, lips and moving face outline", () => {
  for (const value of [-100, -50, 50, 100]) {
    const candidate = mesh(value);
    for (const index of [33, 133, 263, 362, 1, 13, 14, 152, 234, 454]) {
      const point = realLandmarks[index];
      const x = candidate.anchor.x + (point.x - candidate.anchor.x) * candidate.scale;
      const y = candidate.anchor.y + (point.y - candidate.anchor.y) * candidate.scale;
      const source = faceSizeMeshSource(candidate, x, y);
      assert.ok(Math.abs(source[0] - point.x) < 1e-8, `${value} landmark ${index} x`);
      assert.ok(Math.abs(source[1] - point.y) < 1e-8, `${value} landmark ${index} y`);
      assert.ok(Math.hypot(source[0] - x, source[1] - y) > 1e-4, "identity must fail");
    }
  }
});

it("anchors above the eyes and follows the bounded REA height-dependent gain", () => {
  const candidate = mesh(50);
  assert.ok(candidate.anchor.y < realLandmarks[168].y);
  assert.ok(candidate.scale > 1.04 && candidate.scale < 1.05);
  assert.equal(faceSizeScale(100, 0), 1.08);
  assert.equal(faceSizeScale(-100, 1), 0.9);
  assert.equal(faceSizeScale(500, 2), 1.1);
});

it("version 3 reduces excess vertical eye drift while retaining horizontal face scaling", () => {
  for (const value of [-100, -50, 50, 100]) {
    const oldMesh = buildFaceSizeMesh(realLandmarks, value, 2);
    const newMesh = buildFaceSizeMesh(realLandmarks, value, 3);
    assert.ok(oldMesh && newMesh);
    for (const index of [33, 263]) {
      const p = realLandmarks[index];
      const before = faceSizeMeshSource(oldMesh, p.x, p.y);
      const after = faceSizeMeshSource(newMesh, p.x, p.y);
      assert.ok(Math.abs(after[1] - p.y) < Math.abs(before[1] - p.y) * 0.7);
      const xRatio = Math.abs((after[0] - p.x) / (before[0] - p.x));
      assert.ok(xRatio > 0.85 && xRatio < 1.15, `${value}: horizontal scale ${xRatio}`);
    }
  }
});

it("round-trips saved mesh versions and selects version 3 for a new face-size edit", () => {
  const detection = realDetection();
  for (const version of [2, 3] as const) {
    const recipe = normalizeFace({ faceSizeVersion: version, values: { faceSize: 50 } });
    const before = bodyDisplacement(DEFAULT_BODY, 64, 64), after = bodyDisplacement(DEFAULT_BODY, 64, 64);
    applyFaceSizeWarp(before.data, 64, 64, recipe, detection);
    applyFaceSizeWarp(after.data, 64, 64, normalizeFace(JSON.parse(JSON.stringify(recipe))), detection);
    assert.deepEqual(after.data, before.data);
    assert.equal(recipe.faceSizeVersion, version);
  }
  assert.equal(withFaceValue(DEFAULT_FACE, "faceSize", 50).faceSizeVersion, 3);
});

it("holds the expanded outer ring and all four image edges", () => {
  for (const value of [-100, 100]) {
    const candidate = mesh(value);
    for (let i = 0; i < FACE_OVAL.length; i++) {
      const outer = candidate.triangles[i * 3 + 1].dst[1];
      const result = faceSizeMeshSource(candidate, outer.x, outer.y);
      assert.ok(Math.hypot(result[0] - outer.x, result[1] - outer.y) < 1e-9);
    }
    for (let i = 0; i <= 100; i++) {
      for (const point of [[0, i / 100], [1, i / 100], [i / 100, 0], [i / 100, 1]]) {
        assert.deepEqual(faceSizeMeshSource(candidate, point[0], point[1]), point);
      }
    }
  }
});

it("edits the selected face while protecting a nearby overlapping face", () => {
  const first = realLandmarks.map(point => ({ ...point, x: point.x * 0.4 + 0.05, y: point.y * 0.4 + 0.3 }));
  const second = first.map(point => ({ ...point, x: point.x + 0.12 }));
  const candidate = faceSizeMeshForFace([first, second], 100, 0);
  assert.ok(candidate);
  for (const index of [33, 133, 263, 362, 1, 13, 152]) {
    const other = second[index];
    assert.deepEqual(faceSizeMeshSource(candidate, other.x, other.y), [other.x, other.y]);
  }
  const own = first[234];
  const changed = faceSizeMeshSource(candidate, own.x, own.y);
  assert.ok(Math.hypot(changed[0] - own.x, changed[1] - own.y) > 1e-4);
  assert.equal(faceSizeMeshForFace([first], 50, 2), null);
});

it("keeps every triangle and the sampled full map free of folds at the endpoints", () => {
  const size = 256;
  for (const version of [2, 3] as const) for (const value of [-100, -50, 50, 100]) {
    const candidate = buildFaceSizeMesh(realLandmarks, value, version);
    assert.ok(candidate);
    for (const triangle of candidate.triangles) {
      const [a, b, c] = triangle.src;
      const sourceArea = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      assert.ok(sourceArea / triangle.area > 0.2);
    }
    const map = bodyDisplacement(DEFAULT_BODY, size, size);
    applyFaceSizeWarp(map.data, size, size, normalizeFace({ faceSizeVersion: version, values: { faceSize: value } }), realDetection());
    const at = (x: number, y: number, axis: number) => map.data[(y * size + x) * 2 + axis];
    let lowest = Infinity;
    for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
      const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * size / 2;
      const xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * size / 2;
      const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * size / 2;
      const yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * size / 2;
      lowest = Math.min(lowest, xx * yy - xy * yx);
    }
    assert.ok(lowest > 0.2, `${value}: determinant ${lowest}`);
  }
});

it("shrinks past the detected oval, so the hair above the forehead follows the face", () => {
  const top = realLandmarks[10], chin = realLandmarks[152];
  const above = { x: top.x, y: top.y - (chin.y - top.y) * 0.1 };
  const [, sourceY] = faceSizeMeshSource(mesh(-100), above.x, above.y);
  assert.ok(sourceY < above.y - 0.002, `output row reads the hair above it: ${above.y} -> ${sourceY}`);
});
