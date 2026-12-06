import test from "node:test";
import assert from "node:assert/strict";
import { AUTO_CANDIDATES, parseEditRecipe, type EditRecipe } from "../shared/retouch/editRecipe.ts";

const hex = "a".repeat(64);
const levels = { inBlack: 0.02, gamma: 1.1, inWhite: 0.98, outBlack: 0, outWhite: 1 };

function recipe(): EditRecipe {
  return {
    schema: "imggen2.editRecipe.v1",
    pipeline: "imggen2.pipe.v1",
    colorSpace: "srgb",
    source: { sha256: hex, width: 3024, height: 4032, workingLongEdge: 2048 },
    detection: { backend: "mediapipe", version: "sha256-" + hex, topology: "mediapipe-478", packetSha256: hex },
    versions: { face: { faceSizeVersion: 3, contourVersion: 5 }, body: { bodyWidthVersion: 2 } },
    intensity: 80,
    color: { brightness: 12.5, contrast: 3, saturation: -4, temperature: 0, tint: 0, exposure: 0 },
    levels,
    auto: { candidate: "combo", algorithm: "combo.v1", filled: { brightness: 2.5, contrast: 3 }, levels },
    look: { id: "FT0000001", sha256: hex, strength: 60 },
    selectedFace: 1,
    faces: {
      0: { values: { faceSize: 10 }, right: {}, unlinked: [] },
      1: { values: { eyeSize: -20 }, right: { eyeSize: 15 }, unlinked: ["eyeSize"] },
    },
    body: { shoulder: 30 },
    skin: { smooth: 40, texture: -30 },
  };
}

test("레시피는 JSON을 거쳐도 같은 값으로 돌아온다", () => {
  const original = recipe();
  assert.deepEqual(parseEditRecipe(JSON.parse(JSON.stringify(original))), original);
});

test("자동 후보 4종이 모두 저장된다", () => {
  assert.equal(AUTO_CANDIDATES.length, 4);
  for (const candidate of AUTO_CANDIDATES) {
    const next = { ...recipe(), auto: { candidate, algorithm: "x.v1", filled: {}, levels: null } };
    assert.equal(parseEditRecipe(next).auto?.candidate, candidate);
  }
  assert.equal(parseEditRecipe({ ...recipe(), auto: null, levels: null, look: null, detection: null }).auto, null);
});

test("슬라이더와 강도의 경계값은 받고 바깥은 거부한다", () => {
  const edge = { ...recipe(), intensity: 100, color: { ...recipe().color, brightness: -100, contrast: 100 } };
  assert.equal(parseEditRecipe(edge).color.brightness, -100);
  assert.throws(() => parseEditRecipe({ ...recipe(), intensity: 100.01 }));
  assert.throws(() => parseEditRecipe({ ...recipe(), intensity: -1 }));
  assert.throws(() => parseEditRecipe({ ...recipe(), color: { ...recipe().color, contrast: 100.5 } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), color: { ...recipe().color, exposure: 4.5 } }));
  assert.equal(parseEditRecipe({ ...recipe(), color: { ...recipe().color, exposure: -4 } }).color.exposure, -4);
  assert.throws(() => parseEditRecipe({ ...recipe(), body: { shoulder: -101 } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), skin: { smooth: Number.NaN } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), levels: { ...levels, gamma: 0.05 } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), selectedFace: 64 }));
  assert.throws(() => parseEditRecipe({ ...recipe(), faces: { 100: { values: {}, right: {}, unlinked: [] } } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), faces: { 64: { values: {}, right: {}, unlinked: [] } } }));
  assert.ok(parseEditRecipe({ ...recipe(), faces: { 63: { values: {}, right: {}, unlinked: [] } } }));
});

test("모르는 키는 최상위와 안쪽 모두 거부한다", () => {
  assert.throws(() => parseEditRecipe({ ...recipe(), extra: 1 }));
  assert.throws(() => parseEditRecipe({ ...recipe(), color: { ...recipe().color, hue: 0 } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), source: { ...recipe().source, path: "/x" } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), detection: { ...recipe().detection, packet: "x" } }));
  assert.throws(() => parseEditRecipe({ ...recipe(), faces: { 0: { values: {}, right: {}, unlinked: [], extra: 1 } } }));
});

test("잘못된 schema와 빠진 필드는 거부한다", () => {
  assert.throws(() => parseEditRecipe({ ...recipe(), schema: "imggen2.editRecipe.v2" }), /schema/);
  assert.throws(() => parseEditRecipe({ ...recipe(), pipeline: "imggen2.pipe.v2" }));
  assert.throws(() => parseEditRecipe({ ...recipe(), schema: undefined }), /schema/);
  assert.throws(() => parseEditRecipe(null), /schema/);
  assert.throws(() => parseEditRecipe("imggen2.editRecipe.v1"), /schema/);
  const { topology: _topology, ...withoutTopology } = recipe().detection!;
  assert.throws(() => parseEditRecipe({ ...recipe(), detection: withoutTopology }));
});
