import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { MAP_SIZE, realDetection, realLandmarks, realMap } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const identity = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
const legacy = JSON.parse(readFileSync(new URL("./fixtures/retouch-paired-shape-legacy.json", import.meta.url), "utf8")) as Record<string, string>;

function render(face: FaceAdjustment): Float32Array {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map.data;
}

function movedCentre(data: Float32Array): number {
  let sum = 0;
  let weightedX = 0;
  for (let i = 0; i < MAP_SIZE * MAP_SIZE; i++) {
    const amount = Math.hypot(data[i * 2] - identity.data[i * 2], data[i * 2 + 1] - identity.data[i * 2 + 1]);
    sum += amount;
    weightedX += amount * ((i % MAP_SIZE) + 0.5) / MAP_SIZE;
  }
  assert.ok(sum > 0.01, "the selected side must move");
  return weightedX / sum;
}

for (const key of ["faceWidth", "vShape", "eyeDistance"] as const) describe(key + " independent sides", () => {
  it("round-trips distinct left and right values and restores linked values", () => {
    let face = withFaceLink(withFaceValue(normalizeFace({}), key, 30), key, false);
    face = withFaceValue(face, key, -20, "right");
    const restored = normalizeFace(JSON.parse(JSON.stringify(face)));
    assert.deepEqual(restored.unlinked, [key]);
    assert.equal(restored.values[key], 30);
    assert.equal(restored.right[key], -20);
    const linked = withFaceLink(restored, key, true);
    assert.deepEqual(linked.unlinked, []);
    assert.equal(linked.right[key], undefined);
    assert.equal(linked.values[key], 30);
  });

  it("moves the chosen person's side while the opposite slider remains zero", () => {
    const face = withFaceLink(normalizeFace({}), key, false);
    const rightOnly = render(withFaceValue(face, key, 50, "right"));
    const leftOnly = render(withFaceValue(face, key, 50, "left"));
    const centre = (realLandmarks[234].x + realLandmarks[454].x) / 2;
    assert.ok(movedCentre(rightOnly) < centre, "person's right is on the photo's left");
    assert.ok(movedCentre(leftOnly) > centre, "person's left is on the photo's right");
    assert.notDeepEqual(rightOnly, leftOnly);
  });

  it("preserves every captured linked warp exactly", () => {
    for (const value of [-100, -50, 0, 50, 100]) {
      const { data } = realMap({ [key]: value });
      const digest = createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex");
      assert.equal(digest, legacy[`${key}:${value}`]);
    }
  });
});
