import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

interface Entry {
  id: string;
  lane: string;
  map: { sha256: string } | null;
  faceRelax?: Record<string, number>;
}

const entries: Entry[] = readManifest().cases.filter((item: Entry) => item.lane === "f8");
const entry = (id: string) => {
  const found = entries.find(item => item.id === `f8-${id}`);
  assert.ok(found, id);
  return found;
};
const sha = (id: string) => entry(id).map?.sha256;

test("F8 전체 조합과 얼굴 선택 순서를 매니페스트에 고정한다", () => {
  assert.deepEqual(entries.map(item => item.id), caseDefs({ lanes: ["f8"] }).map(({ def }) => def.id));
  for (const { def, lane } of caseDefs({ lanes: ["f8"], photos: false, quick: true })) {
    assert.deepEqual(buildCase(def, lane), entries.find(item => item.id === def.id));
  }
  assert.equal(entry("tone-only").map, null);
  assert.equal(sha("missing-face"), sha("body-only"));
  assert.notEqual(sha("body-face"), sha("body-only"));
  assert.equal(sha("crowd-both"), sha("crowd-selected-one"));
  assert.equal(sha("crowd-both"), sha("crowd-outside"));
  assert.equal(new Set(["crowd-first", "crowd-second", "crowd-both"].map(sha)).size, 3);
  for (const photo of ["a6", "b6"]) {
    assert.equal(new Set(["both", "body", "both-body"].map(suffix => sha(`${photo}-${suffix}`))).size, 3);
    assert.equal(sha(`${photo}-both`), sha(`${photo}-selected-one`));
  }
  assert.deepEqual(Object.keys(entry("crowd-all-min").faceRelax ?? {}), ["0", "1"]);
  let gain = 1;
  for (let step = 0; step < 7; step++) gain -= 0.05;
  assert.deepEqual(entry("pose-zoom").faceRelax, { 0: gain });
});

test("F8은 접힘을 완화한 얼굴 번호와 그 얼굴의 이득을 짝지어 반환한다", () => {
  const oneStep = 1 - 0.05;
  const twoSteps = oneStep - 0.05;
  assert.deepEqual(entry("crowd-relax-second").faceRelax, { 1: twoSteps });
  assert.deepEqual(entry("a6-asymmetric-relax").faceRelax, { 0: oneStep, 1: twoSteps });
});
