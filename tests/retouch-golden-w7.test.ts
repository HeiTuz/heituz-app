import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs, loadDetection } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

const manifest = readManifest();
type GoldenCase = ReturnType<typeof buildCase>;

test("W7 얼굴 선택·소유, 크기 범위와 얼굴 문맥 경계", () => {
  const entries = new Map<string, GoldenCase>(manifest.cases.filter((entry: GoldenCase) => entry.lane === "w7")
    .map((entry: GoldenCase) => [entry.id, entry] as const));
  const entry = (id: string) => {
    const record = entries.get(`w7-${id}`);
    assert.ok(record, id);
    return record;
  };
  const sha = (id: string) => {
    const hash = entry(id).map?.sha256;
    assert.equal(typeof hash, "string", id);
    return hash;
  };
  assert.equal(entry("excluded").expectError, -4);
  assert.equal(entry("zero").map, null);
  const identity = sha("no-detection");
  for (const id of ["no-face", "owner-missing", "owner-huge", "selected-missing", "width-below", "chin-level", "chin-above"]) assert.equal(sha(id), identity, id);
  for (const id of ["width-at-min", "origin", "image-edges", "positive", "negative", "fraction"]) assert.notEqual(sha(id), identity, id);
  assert.equal(entry("a6-owner-second").expectError, undefined);
  assert.notEqual(sha("a6-owner-second"), identity);
  assert.equal(sha("owner-first"), sha("selected-first"));
  assert.equal(sha("owner-second"), sha("selected-second"));
  assert.notEqual(sha("owner-first"), sha("owner-second"));
  assert.equal(sha("over"), sha("positive"));
  assert.equal(sha("under"), sha("negative"));
  assert.equal(sha("masked"), sha("positive"));
  assert.equal(new Set(["negative", "fraction", "positive"].map(sha)).size, 3);
});

test("W7 합성 검출은 사례 생성 순서와 무관하다", () => {
  const ids = ["combo-no-mask", "w7-chin-level", "w7-origin", "w7-width-below", "combo-standing"];
  const hash = (synthetic: string) => loadDetection({ synthetic }).field.sha256;
  const initial = ids.map(hash);
  assert.deepEqual([...ids].reverse().map(hash).reverse(), initial);
});

test("W7 합성 입력의 변위 맵을 TypeScript에서 다시 계산한다", () => {
  const expected = new Map<string, GoldenCase>(manifest.cases.map((record: GoldenCase) => [record.id, record]));
  for (const { def, lane } of caseDefs({ photos: false, lanes: ["w7"] })) {
    assert.deepEqual(buildCase(def, lane), expected.get(def.id), def.id);
  }
});
