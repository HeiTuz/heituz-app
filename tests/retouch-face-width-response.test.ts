import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { faceGeometryVersion, normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { MAP_SIZE, realDetection } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
function render(face: FaceAdjustment): string {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return createHash("sha256").update(Buffer.from(map.data.buffer)).digest("hex");
}

const v2 = [
  [-100, "fb0a8dae15d9c8100af583d68a1eb42e8e35aaef7aff7af6ffed8307ea322361"],
  [-50, "a021459db29d85267f52900c7d745b0a51317c5c3bda373e963a7cd912afce6e"],
  [0, "f687609c68c4ccaf50e36f4f6a4bdfd11ab3bd5962d186446d94ee0457d4ab8d"],
  [50, "fc827c800cbe3245ae8e9d7918fcefa976ac85e127dd1df0b8a5c4020442383e"],
  [100, "1e70f2d9095dda0101eb91c10061b772e36075d61bb69780741e1acba47951b6"],
] as const;

it("preserves captured linear protected width recipes", () => {
  for (const [value, expected] of v2) {
    assert.equal(render(normalizeFace({ faceWidthVersion: 2, values: { faceWidth: value } })), expected);
  }
});

it("preserves signed-square strength for saved version-three width recipes", () => {
  for (const value of [-100, -50, -25, 0, 25, 50, 100]) {
    const actual = normalizeFace({ faceWidthVersion: 3, values: { faceWidth: value } });
    assert.equal(faceGeometryVersion(actual, "faceWidth", "left"), 3);
    const reference = normalizeFace({ faceWidthVersion: 2, values: { faceWidth: value * Math.abs(value) / 100 } });
    assert.equal(render(actual), render(reference), `strength ${value}`);
  }
});

for (const side of ["left", "right"] as const) it(`upgrades only the edited ${side} width while retaining v2`, () => {
  const old = withFaceLink(normalizeFace({ faceWidthVersion: 2, values: { faceWidth: 50 } }), "faceWidth", false);
  const actual = withFaceValue(old, "faceWidth", 50, side);
  assert.equal(faceGeometryVersion(actual, "faceWidth", side), 4);
  assert.equal(faceGeometryVersion(actual, "faceWidth", side === "left" ? "right" : "left"), 2);
  assert.notEqual(render(actual), render(old));
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(actual))), actual);
  assert.equal(render(normalizeFace(JSON.parse(JSON.stringify(actual)))), render(actual));
  const linked = withFaceLink(actual, "faceWidth", true);
  assert.equal(faceGeometryVersion(linked, "faceWidth", "right"), side === "left" ? 4 : 2);
});

it("does not accept width-only versions as eye geometry", () => {
  for (const version of [3, 4]) {
    const face = normalizeFace({ eyeSizeVersion: version, eyeSizeRightVersion: version, faceWidthVersion: version,
      faceWidthRightVersion: version, unlinked: ["eyeSize", "faceWidth"] });
    assert.equal(faceGeometryVersion(face, "eyeSize", "left"), 1);
    assert.equal(faceGeometryVersion(face, "eyeSize", "right"), 1);
    assert.equal(faceGeometryVersion(face, "faceWidth", "left"), version);
    assert.equal(faceGeometryVersion(face, "faceWidth", "right"), version);
  }
});
