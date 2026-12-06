import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { applyFaceSizeWarp } from "../ui/src/lib/retouch/face/faceSizeMesh.ts";
import { MAP_SIZE, realDetection, realMap } from "./_retouchFaceRealFixture.ts";

const captured = [
  [-100, "d83c648d5d43aa5a9f49ffc6add679cdb8451f062221ff6b613ba6f6f13d409e"],
  [-50, "6c16c6052f4677fd363a54e8e956f64882444561931d39623db82e83459c2f9c"],
  [0, "f687609c68c4ccaf50e36f4f6a4bdfd11ab3bd5962d186446d94ee0457d4ab8d"],
  [50, "3559b03792e6d592f1ee6cef6c322212488ebbcf14f57c0456f19a9e617c52b0"],
  [100, "3696f4bb7356a00a767540b74e880d856641a14db75dc00387dd56343ccf6221"],
] as const;

const hashMap = (data: Float32Array) => createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex");

it("keeps recipes saved without a face-size version byte-identical", () => {
  for (const [value, hash] of captured) {
    const { data } = realMap({ faceSize: value });
    assert.equal(hashMap(data), hash);
  }
});

it("new face-size edits use the full-face mesh through the real warp pipeline", () => {
  const face = withFaceValue(DEFAULT_FACE, "faceSize", 50);
  const restored = normalizeFace(JSON.parse(JSON.stringify(face)));
  const actual = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  const expected = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(actual.data, MAP_SIZE, MAP_SIZE, restored, realDetection());
  applyFaceSizeWarp(expected.data, MAP_SIZE, MAP_SIZE, restored, realDetection());
  assert.equal(hashMap(actual.data), hashMap(expected.data));
});

it("editing another control keeps an old face-size result until face size itself is edited", () => {
  const legacy = normalizeFace({ values: { faceSize: 50 } });
  const untouched = withFaceValue(legacy, "noseSize", 0);
  const old = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(old.data, MAP_SIZE, MAP_SIZE, untouched, realDetection());
  assert.equal(hashMap(old.data), hashMap(realMap({ faceSize: 50 }).data));
  const updated = withFaceValue(untouched, "faceSize", 50);
  const next = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(next.data, MAP_SIZE, MAP_SIZE, updated, realDetection());
  assert.notEqual(hashMap(next.data), hashMap(old.data));
});
