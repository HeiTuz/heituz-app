import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { MAP_SIZE, minJacobian, realDetection, realLandmarks, realMap, R7_FACE_KEYS } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const identity = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
const hash = (data: Float32Array) => createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex");
const captured = [
  [-100, "d9aff0af6b94057824a1020d46f2c5b7dbf6791177997aaea4386c82f1dea71c"],
  [-50, "75860a13d2fd1576d58e718b99e80b560a0855cba72a4fe552269fda7ace2639"],
  [0, "f687609c68c4ccaf50e36f4f6a4bdfd11ab3bd5962d186446d94ee0457d4ab8d"],
  [50, "7b5bae9f2145dac88567647400fd779e09cbb81a376fe30df87462fdad1b7d99"],
  [100, "3a7a3e091182b837e7c99a29257e5259931f1e7982d251a15585f2ed41595b53"],
] as const;

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

function motion(map: ReturnType<typeof render>, index: number): number {
  const point = realLandmarks[index];
  const x = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(point.x * MAP_SIZE - .5)));
  const y = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(point.y * MAP_SIZE - .5)));
  const offset = (y * MAP_SIZE + x) * 2;
  return Math.hypot((map.data[offset] - identity.data[offset]) * detection.original.width,
    (map.data[offset + 1] - identity.data[offset + 1]) * detection.original.height);
}

it("preserves every captured eye-size recipe saved without a version", () => {
  for (const [value, expected] of captured) assert.equal(hash(realMap({ eyeSize: value }).data), expected);
});

it("moves both inner eye corners without moving the actual nose and eyebrows", () => {
  const map = render(withFaceValue(DEFAULT_FACE, "eyeSize", 50));
  for (const index of [133, 362]) assert.ok(motion(map, index) > .2, `inner corner ${index} must move`);
  for (const index of [1, 6, 105, 334]) assert.ok(motion(map, index) < .05, `protected feature ${index}`);
});

it("serializes new eye geometry and upgrades only after editing eye size", () => {
  const legacy = normalizeFace({ values: { eyeSize: 50 } });
  const another = withFaceValue(legacy, "faceWidth", 0);
  assert.equal(hash(render(another).data), captured[3][1]);
  const updated = withFaceValue(another, "eyeSize", 50);
  const actual = render(updated);
  assert.notEqual(hash(actual.data), captured[3][1]);
  assert.equal(hash(render(normalizeFace(JSON.parse(JSON.stringify(updated)))).data), hash(actual.data));
});

it("keeps the other eye still when the photo-left eye is edited independently", () => {
  const face = withFaceLink(DEFAULT_FACE, "eyeSize", false);
  const map = render(withFaceValue(face, "eyeSize", 50, "right"));
  assert.ok(motion(map, 133) > .2);
  for (const index of [263, 362, 386, 374]) assert.ok(motion(map, index) < .001);
});

it("preserves the untouched legacy eye when only its opposite side upgrades", () => {
  for (const side of ["left", "right"] as const) {
    const legacy = withFaceLink(normalizeFace({ values: { eyeSize: 30 } }), "eyeSize", false);
    const before = render(legacy);
    const edited = withFaceValue(legacy, "eyeSize", 31, side);
    const after = render(edited);
    const untouched = side === "left" ? [33, 133, 159, 145] : [263, 362, 386, 374];
    for (const index of untouched) assert.equal(motion(after, index), motion(before, index), `unchanged ${side} opposite ${index}`);
    const restored = normalizeFace(JSON.parse(JSON.stringify(edited)));
    assert.deepEqual(restored, edited);
    assert.equal(hash(render(restored).data), hash(after.data));
  }
});

it("relinking and unlinking use the retained side's eye geometry", () => {
  const legacy = withFaceLink(normalizeFace({ values: { eyeSize: 30 } }), "eyeSize", false);
  const edited = withFaceValue(legacy, "eyeSize", 50, "right");
  const relinked = withFaceLink(edited, "eyeSize", true);
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(relinked))), relinked);
  assert.equal(hash(render(relinked).data), hash(render(normalizeFace({ values: { eyeSize: 30 } })).data));
  assert.equal(hash(render(withFaceLink(relinked, "eyeSize", false)).data), hash(render(relinked).data));
});

it("keeps the updated face and eye geometry invertible with all R7 shape controls at their endpoints", () => {
  for (const value of [-100, 100]) {
    const face = normalizeFace({ faceSizeVersion: 2, eyeSizeVersion: 2,
      values: Object.fromEntries(R7_FACE_KEYS.map(key => [key, value])) });
    assert.ok(minJacobian(render(face)) > .2);
  }
});
