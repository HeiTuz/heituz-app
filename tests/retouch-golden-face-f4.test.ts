import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs, loadDetection } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyFaceSizeMesh, faceSizeMeshForFace } from "../ui/src/lib/retouch/face/faceSizeMesh.ts";
import { buildPersonWeights, FACE_SIZE_FEATHER } from "../ui/src/lib/retouch/face/weights.ts";
import { relaxFolds } from "../ui/src/lib/retouch/face/foldGuard.ts";

// The F4 lane of the face golden (face size, faceSize at faceSizeVersion 2 and 3): the quick cases rebuilt from the TypeScript engine against the
// manifest, and what the cases say about the stage. The photo cases and the slower synthetic ones (`runWarpOnly`) are built by runWarp.mjs --lane f4
// and extractWarp.mjs --check; the Rust core is compared with all of them there. The person grid is compared by runPerson.mjs.
const manifest = readManifest();
const entry = (id: string) => manifest.cases.find((one: any) => one.id === id);
const sha = (id: string) => entry(id).map?.sha256 ?? null;
const lane = manifest.cases.filter((one: any) => one.lane === "f4");

test("크기 단계 안에서 접힘을 완화하면 최종 얼굴 이득에는 기록하지 않는다", () => {
  const fixture = entry("f4-inner-fold");
  const { result } = loadDetection(fixture.detection);
  const mesh = faceSizeMeshForFace(result.faces, 100, 0, 3);
  assert.ok(mesh);
  const { left, right, top, bottom } = mesh.box;
  const grid = buildPersonWeights(result.segmentation, [left, right, top, bottom], FACE_SIZE_FEATHER);
  const map = bodyDisplacement(DEFAULT_BODY);
  const before = map.data.slice();
  applyFaceSizeMesh(map.data, map.width, map.height, mesh, grid);
  assert.equal(relaxFolds(map.data, before, map.width, map.height), 0.7999999999999998);
  assert.deepEqual(fixture.faceRelax, {});
});

const built = new Map<string, any>();
const quick = () => {
  if (built.size === 0) for (const { def, lane: name } of caseDefs({ photos: false, quick: true, lanes: ["f4"] })) built.set(def.id, buildCase(def, name));
  return built;
};

test("the quick f4 cases are what the TypeScript engine builds now", () => {
  const cases = quick();
  assert.ok(cases.size >= 20 && cases.size <= 30, `${cases.size} quick cases`);
  for (const [id, made] of cases) assert.deepEqual(entry(id), made, id);
  // every case definition is in the manifest, the photo ones too
  assert.deepEqual(lane.map((one: any) => one.id), caseDefs({ lanes: ["f4"] }).map(({ def }) => def.id));
  assert.ok(lane.some((one: any) => one.detection?.bin === "A6") && lane.some((one: any) => one.detection?.bin === "juri-frontal"));
});

test("building a case twice gives the same case", () => {
  const defs = caseDefs({ photos: false, quick: true, lanes: ["f4"] }).filter(({ def }) => ["f4-pose-p100", "f4-crowd-both-selected-0", "f4-body-keys-p100"].includes(def.id));
  assert.equal(defs.length, 3);
  for (const { def, lane: name } of defs) assert.deepEqual(buildCase(def, name), quick().get(def.id), def.id);
});

test("the slider value, the version and the body map change the map; clamped, equivalent and unrelated recipes do not", () => {
  const distinct = new Set(["f4-pose-p100", "f4-pose-m100", "f4-pose-p50", "f4-pose-m50", "f4-pose-p37_5", "f4-pose-m62_5", "f4-pose-p1", "f4-pose-v2-p100", "f4-legs-p100",
    "f4-body-keys-p100", "f4-plain-p100", "f4-small-p100", "f4-legs-only"].map(sha));
  assert.equal(distinct.size, 13);
  // the scale clamps at +-100
  assert.equal(sha("f4-pose-over-range-p250"), sha("f4-pose-p100"));
  assert.equal(sha("f4-pose-over-range-m250"), sha("f4-pose-m100"));
  // the face crop segmentation is not read by the size stage
  assert.equal(sha("f4-crop-p100"), sha("f4-pose-p100"));
  // the map does not depend on which of two faces is the selected one
  assert.equal(sha("f4-crowd-both-selected-0"), sha("f4-crowd-both-selected-1"));
  assert.notEqual(sha("f4-crowd-both-selected-0"), sha("f4-crowd-selected-0-p100"));
  assert.notEqual(sha("f4-crowd-selected-0-p100"), sha("f4-crowd-selected-1-p100"));
  // body width and the waist contour draw after the face, on a photo that has hips: neither the face nor they are lost in the other's map
  const standing = ["f4-juri-fullbody-standing-p100", "f4-juri-fullbody-standing-width-waist", "f4-juri-fullbody-standing-width-waist-only"].map(sha);
  assert.equal(new Set(standing).size, 3);
  // faceHighlight only tones: alone it makes no map, beside a body key it is that body map, beside faceSize it is faceSize's
  assert.equal(entry("f4-tone-only").map, null);
  assert.equal(sha("f4-tone-legs"), sha("f4-legs-only"));
  assert.equal(sha("f4-tone-and-size"), sha("f4-pose-p50"));
});

test("without a mask, a face or a face of that number the face draws nothing and the body map is left as it is", () => {
  const legs = sha("f4-legs-only");
  for (const id of ["f4-nomask-p100-legs", "f4-noface-p100-legs", "f4-nodetect-p100-legs", "f4-pose-selected-2-legs", "f4-pose-other-only-1-legs"]) assert.equal(sha(id), legs, id);
  assert.equal(sha("f4-nomask-m100-body-keys"), sha("f4-noface-p100-body-keys"));
  assert.notEqual(sha("f4-pose-other-1-legs"), legs);
  assert.notEqual(sha("f4-pose-other-64-legs"), legs);
  // the face that is not in the detection is skipped; the detected face of another number is drawn
  assert.notEqual(entry("f4-crowd-selected-2-other-0").map, null);
  assert.notEqual(sha("f4-crowd-selected-2-other-0"), sha("f4-crowd-selected-0-p100"));
});

test("옛 얼굴 크기 핸들을 허용하고 F4 사례의 최종 얼굴 이득은 비어 있다", () => {
  for (const id of ["f4-size-no-version", "f4-size-version-1", "f4-size-version-1-nodetect"]) {
    assert.equal(entry(id).expectError, undefined, id);
    assert.ok(entry(id).map, id);
  }
  const drawn = lane.filter((one: any) => one.map !== null);
  assert.ok(drawn.length > 40);
  for (const one of drawn) assert.deepEqual(one.faceRelax, {}, one.id);
});
