import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { DEFAULT_FACE, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { resample } from "../ui/src/lib/retouch/face/referenceContour.ts";
import { applyContourRule } from "../ui/src/lib/retouch/face/referenceContourRule.ts";
import { MEDIAPIPE_478 } from "../ui/src/lib/retouch/face/topology.ts";

interface ManifestCase {
  id: string;
  lane: string;
  map: { sha256: string } | null;
  expectError?: number;
}

const manifest: { cases: ManifestCase[] } = readManifest();
const cases = manifest.cases.filter(({ lane }) => lane === "f6");

function byId(id: string): ManifestCase {
  const found = manifest.cases.find((entry) => entry.id === id);
  assert.ok(found, id);
  return found;
}

const entry = (name: string) => byId(`f6-${name}`);

function sha(name: string): string {
  const { map } = entry(name);
  assert.ok(map, name);
  return map.sha256;
}

test("F6 quick cases match the extracted manifest", () => {
  const all = caseDefs({ lanes: ["f6"] });
  assert.deepEqual(cases.map(({ id }) => id), all.map(({ def }) => def.id));
  const quick = caseDefs({ lanes: ["f6"], photos: false, quick: true });
  assert.equal(quick.length, 14);
  for (const { def, lane } of quick) {
    assert.deepEqual(buildCase(def, lane), cases.find(({ id }) => id === def.id), def.id);
  }
});

test("F6 uses the versioned response and keeps the legacy routes", () => {
  assert.notEqual(sha("pow-jaw-v2-37_5"), sha("pow-jaw-v3-37_5"));
  assert.equal(sha("pow-jaw-v3-37_5"), sha("pow-jaw-v5-37_5"));
  assert.notEqual(sha("temple-v3"), sha("temple-v4"));
  assert.equal(sha("no-mask"), sha("no-face"));
  assert.ok(entry("v4-faceLift").map);
  assert.ok(entry("v2-chinTaper-plus").map);
  assert.ok(entry("chinTaper-minus").map);
});

test("F6 skips the contour at exactly eight pixels and draws it above eight", () => {
  const identity = byId("w1-split-face-width-nodetect").map;
  assert.ok(identity);
  assert.equal(sha("width-at-8px"), identity.sha256);
  assert.notEqual(sha("width-over-8px"), identity.sha256);
});

test("the three cases opened by F6 return maps", () => {
  for (const id of ["w1-legs-jaw-nodetect", "w1-split-face-width-nodetect", "w5-asym-with-jaw"]) {
    const record = byId(id);
    assert.equal(record.expectError, undefined, id);
    assert.ok(record.map, id);
  }
});

test("F6 resampling keeps the same point at a segment tie and after rounding", () => {
  const path = [{ x: 1, y: 0 }, { x: Number.EPSILON / 4, y: 0 }, { x: 54, y: 0 }];
  const points = resample(path, 56);
  assert.deepEqual(points[1], { x: 0, y: 0 });
  assert.deepEqual(points[7], { x: 6, y: 0 });
});

test("F6 map y preserves point, key and split-end order at f32 ties", () => {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.75, z: 0 }));
  MEDIAPIPE_478.contourPath.forEach((i, k) => { points[i] = { x: (4 + k) / 32, y: 0, z: 0 }; });
  for (const i of [33, 133]) points[i].x = 0.25;
  for (const i of [263, 362]) points[i].x = 0.75;
  const size = { width: 256, height: 256 };
  const detection: DetectionResult = { imageId: "edge-contour", original: size, input: size, kinds: ["face"], faces: [points], poses: null, segmentation: null };
  // Same edge samples as the Rust contour rule tests. Slider fractions put the first delta store at f32 ties.
  const cases = [
    { axis: "point", x: 49 / 128, values: { jaw: -92, faceWidth: 48, cheekbone: -63, vShape: -92.00000086772862 }, rightJaw: 44, yBits: 0x3c430910 },
    { axis: "key", x: 49 / 128, values: { jaw: 44, faceWidth: 44.00000806487219, cheekbone: -63 }, rightJaw: -92, yBits: 0x3c0a216b },
    { axis: "split-end", x: 53 / 128, values: { jaw: -92, faceWidth: 48, cheekbone: -63, vShape: -92.00000319542443 }, rightJaw: 61, yBits: 0x3c2e8e3b },
  ];
  for (const { axis, x, values, rightJaw, yBits } of cases) {
    const recipe: FaceAdjustment = {
      ...DEFAULT_FACE, contourVersion: 2, values: { ...DEFAULT_FACE.values, ...values }, right: { jaw: rightJaw }, unlinked: ["jaw"],
    };
    const map = Float32Array.of(x, 0);
    applyContourRule(map, 1, 1, recipe, detection);
    assert.equal(new Uint32Array(map.buffer)[1], yBits, axis);
  }
});
