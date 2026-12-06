import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { HEAD_CONTOUR_POINTS, buildHeadContourMesh, headContourPoint, headContourSource } from "../ui/src/lib/retouch/face/headContourMesh.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const aspect = detection.original.width / detection.original.height;
const FEATURES = [33, 133, 263, 362, 1, 61, 291, 105, 334];

it("moves every contour control point and leaves the features still", () => {
  for (const value of [-100, 100]) {
    const mesh = buildHeadContourMesh(realLandmarks, value, aspect);
    assert.ok(mesh);
    const moves = Array.from({ length: HEAD_CONTOUR_POINTS }, (_, k) => {
      const p = headContourPoint(mesh, k), [sx, sy] = headContourSource(mesh, p.x, p.y);
      return Math.hypot(sx - p.x, sy - p.y);
    });
    const mean = moves.reduce((sum, v) => sum + v, 0) / moves.length;
    assert.ok(mean > 0.005);
    assert.ok(Math.min(...moves) > mean * 0.5, `least moved ${Math.min(...moves)} against mean ${mean}`);
    for (const index of FEATURES) {
      const p = realLandmarks[index];
      assert.deepEqual(headContourSource(mesh, p.x, p.y), [p.x, p.y], `landmark ${index}`);
    }
  }
});

it("reaches the recipe: edited and reopened head size uses the contour mesh", () => {
  const face = withFaceValue(DEFAULT_FACE, "headZoom", -100);
  assert.equal(normalizeFace(JSON.parse(JSON.stringify(face))).headZoomVersion, 2);
  const map = bodyDisplacement(DEFAULT_BODY, 256, 256);
  applyFaceWarp(map.data, 256, 256, face, detection);
  const at = (p: { x: number; y: number }) => Math.hypot(map.data[(Math.floor(p.y * 256) * 256 + Math.floor(p.x * 256)) * 2] - p.x, map.data[(Math.floor(p.y * 256) * 256 + Math.floor(p.x * 256)) * 2 + 1] - p.y);
  assert.ok(at(realLandmarks[152]) > 0.005, "chin moves");
  assert.ok(at(realLandmarks[33]) < 0.5 / 256 + 0.004, "eye corner stays");
});

const sourceAt = (map: { data: Float32Array }, p: { x: number; y: number }) => {
  const offset = (Math.floor(p.y * 512) * 512 + Math.floor(p.x * 512)) * 2;
  return Math.hypot(map.data[offset] - (Math.floor(p.x * 512) + 0.5) / 512, map.data[offset + 1] - (Math.floor(p.y * 512) + 0.5) / 512);
};

it("leaves a keepout such as another person alone", () => {
  const free = buildHeadContourMesh(realLandmarks, -100, aspect);
  assert.ok(free);
  const p = headContourPoint(free, 30);
  const guarded = buildHeadContourMesh(realLandmarks, -100, aspect, undefined, [{ x: p.x, y: p.y, radius: 0.05 }]);
  assert.ok(guarded);
  const [fx, fy] = headContourSource(free, p.x, p.y);
  assert.ok(Math.hypot(fx - p.x, fy - p.y) > 1e-3);
  assert.deepEqual(headContourSource(guarded, p.x, p.y), [p.x, p.y]);
});

it("leaves a hand on the jaw alone", () => {
  const jaw = realLandmarks[172];
  const pose = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  for (const index of [15, 17, 19, 21]) pose[index] = { x: jaw.x, y: jaw.y, z: 0, visibility: 1 };
  pose[0] = { ...realLandmarks[1], visibility: 1 };
  pose[11] = { x: 0.7, y: 0.9, z: 0, visibility: 1 };
  pose[12] = { x: 0.2, y: 0.9, z: 0, visibility: 1 };
  const handed = { ...detection, poses: [pose] };
  const face = withFaceValue(DEFAULT_FACE, "headZoom", -100);
  const alone = bodyDisplacement(DEFAULT_BODY, 512, 512), held = bodyDisplacement(DEFAULT_BODY, 512, 512);
  applyFaceWarp(alone.data, 512, 512, face, detection);
  applyFaceWarp(held.data, 512, 512, face, handed);
  assert.ok(sourceAt(alone, jaw) > 1e-3);
  assert.ok(sourceAt(held, jaw) < sourceAt(alone, jaw) * 0.2, "hand moved");
});
