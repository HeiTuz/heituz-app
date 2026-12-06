import { test } from "node:test";
import assert from "node:assert/strict";
import { hasFaceDetail, mapCropFace, refineFaceDetections } from "../ui/src/lib/retouch/faceDetection.ts";
import { realLandmarks } from "./_retouchFaceRealFixture.ts";

test("flat or transparent crops cannot manufacture a face", () => {
  assert.equal(hasFaceDetail(new Uint8ClampedArray([221, 221, 221, 255, 221, 221, 221, 255])), false);
  assert.equal(hasFaceDetail(new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255])), false);
  assert.equal(hasFaceDetail(new Uint8ClampedArray([0, 20, 100, 0, 255, 128, 77, 0])), false);
  assert.equal(hasFaceDetail(new Uint8ClampedArray([221, 221, 221, 255, 200, 160, 80, 255])), true);
});

test("crop detections return original normalized coordinates and deduplicate overlap", () => {
  let calls = 0;
  const faces = refineFaceDetections([], { width: 2048, height: 2048 }, crop => {
    calls += 1;
    return [realLandmarks.map(p => ({ ...p, x: (p.x - crop.left) / crop.width, y: (p.y - crop.top) / crop.height }))];
  });
  assert.equal(calls, 5); assert.equal(faces.length, 1);
  assert.ok(Math.abs(faces[0][1].x - realLandmarks[1].x) < 1e-12);
  assert.ok(Math.abs(faces[0][1].y - realLandmarks[1].y) < 1e-12);
});

test("large faces are unchanged and a small-face refinement cannot swap to another face", () => {
  const large = [realLandmarks];
  assert.deepEqual(refineFaceDetections(large, { width: 4096, height: 4096 }, () => { throw Error("unneeded crop"); }), large);
  const small = realLandmarks.map(p => ({ ...p, x: p.x * 0.1, y: p.y * 0.1 }));
  assert.deepEqual(refineFaceDetections([small], { width: 1024, height: 1024 }, () => [realLandmarks.map(p => ({ ...p, x: p.x + 2 }))]), [small]);
  assert.deepEqual(mapCropFace([{ x: 0.5, y: 0.5, z: 0.1 }], { left: 0.2, top: 0.3, width: 0.4, height: 0.2 }), [{ x: 0.4, y: 0.4, z: 0.04000000000000001 }]);
});
