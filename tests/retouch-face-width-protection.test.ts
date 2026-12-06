import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { MAP_SIZE, minJacobian, realDetection, realLandmarks, R7_FACE_KEYS } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const identity = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
const hash = (data: Float32Array) => createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex");

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

function coordinates(map: ReturnType<typeof render>, index: number): readonly [number, number] {
  const point = realLandmarks[index];
  const x = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(point.x * MAP_SIZE - .5)));
  const y = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(point.y * MAP_SIZE - .5)));
  const offset = (y * MAP_SIZE + x) * 2;
  return [map.data[offset], map.data[offset + 1]];
}

function motion(map: ReturnType<typeof render>, index: number): number {
  const actual = coordinates(map, index), neutral = coordinates(identity, index);
  return Math.hypot((actual[0] - neutral[0]) * detection.original.width,
    (actual[1] - neutral[1]) * detection.original.height);
}

it("keeps facial features fixed while a new face-width edit moves the cheeks", () => {
  for (const value of [-100, 100]) {
    const map = render(withFaceValue(DEFAULT_FACE, "faceWidth", value));
    for (const index of [33, 133, 159, 145, 263, 362, 386, 374, 1, 6, 61, 291, 105, 334]) {
      assert.ok(motion(map, index) < .05, `protected feature ${index} at ${value}: ${motion(map, index)}`);
    }
    assert.ok(Math.max(motion(map, 234), motion(map, 454)) > 1);
    assert.ok(minJacobian(map) > .2);
  }
});

it("preserves an old face-width result until that control is edited", () => {
  const legacy = normalizeFace({ values: { faceWidth: 50, eyeSize: 20 } });
  const before = render(legacy);
  assert.equal(hash(render(withFaceValue(legacy, "noseSize", 0)).data), hash(before.data));
  const edited = withFaceValue(legacy, "faceWidth", 50);
  assert.notEqual(hash(render(edited).data), hash(before.data));
  const restored = normalizeFace(JSON.parse(JSON.stringify(edited)));
  assert.deepEqual(restored, edited);
  assert.equal(hash(render(restored).data), hash(render(edited).data));
});

for (const side of ["left", "right"] as const) it(`preserves the opposite legacy cheek when ${side} face width upgrades`, () => {
  const legacy = withFaceLink(normalizeFace({ values: { faceWidth: 30 } }), "faceWidth", false);
  const before = render(legacy);
  const edited = withFaceValue(legacy, "faceWidth", 31, side);
  const after = render(edited);
  for (const index of side === "left" ? [234, 93, 127] : [454, 323, 356]) {
    assert.deepEqual(coordinates(after, index), coordinates(before, index), `untouched ${index}`);
  }
  assert.notEqual(hash(after.data), hash(before.data));
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(edited))), edited);
});

it("relinks face width using the retained side's legacy result", () => {
  const legacy = withFaceLink(normalizeFace({ values: { faceWidth: 30 } }), "faceWidth", false);
  const edited = withFaceValue(legacy, "faceWidth", 50, "right");
  const linked = withFaceLink(edited, "faceWidth", true);
  assert.equal(hash(render(linked).data), hash(render(normalizeFace({ values: { faceWidth: 30 } })).data));
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(linked))), linked);
  assert.equal(hash(render(withFaceLink(linked, "faceWidth", false)).data), hash(render(linked).data));
});

it("preserves the legacy eye calculation in a mixed face-width recipe", () => {
  const legacy = normalizeFace({ values: { eyeSize: 50 } });
  const actual = render(withFaceValue(legacy, "faceWidth", 50));
  const mixed = normalizeFace({ eyeSizeVersion: 1, faceWidthVersion: 4, values: { eyeSize: 50, faceWidth: 50 } });
  assert.equal(hash(actual.data), hash(render(mixed).data));
  assert.notEqual(hash(actual.data), hash(render({ ...mixed, eyeSizeVersion: 2 }).data));
});

it("keeps the updated width, eye and size geometry invertible in R7 endpoint combinations", () => {
  for (const value of [-100, 100]) {
    const face = normalizeFace({ ...DEFAULT_FACE, values: Object.fromEntries(R7_FACE_KEYS.map(key => [key, value])) });
    assert.ok(minJacobian(render(face)) > .2);
  }
});
