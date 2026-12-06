import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

const entries: ReturnType<typeof buildCase>[] = readManifest().cases.filter(({ lane }) => lane === "f2c");
const byId = new Map(entries.map((entry) => [entry.id, entry]));
const sha = (id: string) => {
  const entry = byId.get(`f2c-${id}`);
  assert.ok(entry?.map, id);
  return entry.map.sha256;
};

test("F2c quick cases match the golden manifest", { timeout: 3000 }, () => {
  const quick = caseDefs({ photos: false, quick: true, lanes: ["f2c"] });
  assert.equal(quick.length, 6);
  for (const { def, lane } of quick) {
    assert.deepEqual(buildCase(def, lane), byId.get(def.id), def.id);
  }
  assert.deepEqual(entries.map(({ id }) => id), caseDefs({ lanes: ["f2c"] }).map(({ def }) => def.id));
});

test("F2c keeps width versions, the mixed baseline and the legacy zoom distinct", () => {
  assert.equal(new Set([1, 2, 3, 4].map((version) => sha(`width-v${version}-p50`))).size, 4);
  assert.notEqual(sha("width-v3-v4-left"), sha("width-v3-v4-left-no-baseline"));
  assert.notEqual(sha("headZoom-p37_5"), sha("doubleChin-p37_5"));
  assert.equal(sha("no-mask-legs"), sha("neutral-legs"));
});
