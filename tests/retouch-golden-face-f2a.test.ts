import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

const lane: ReturnType<typeof buildCase>[] = readManifest().cases.filter((entry) => entry.lane === "f2a");
const byId = new Map(lane.map((entry) => [entry.id, entry]));
const get = (name: string) => {
  const entry = byId.get(`f2a-${name}`);
  assert.ok(entry, name);
  return entry;
};
const sha = (name: string) => {
  const entry = get(name);
  assert.ok(entry.map, name);
  return entry.map.sha256;
};

test("F2a quick cases match the golden manifest", { timeout: 3000 }, () => {
  const quick = caseDefs({ photos: false, quick: true, lanes: ["f2a"] });
  assert.equal(quick.length, 9);
  for (const { def, lane } of quick) {
    assert.deepEqual(buildCase(def, lane), get(def.id.slice("f2a-".length)), def.id);
  }
  assert.deepEqual(lane.map(({ id }) => id), caseDefs({ lanes: ["f2a"] }).map(({ def }) => def.id));
});

test("F2a retains legacy mouth motion and permits smile in current recipes", () => {
  assert.equal(new Set(["mouthWidth-p37_5", "upperLip-p37_5", "smile-p37_5"].map(sha)).size, 3);
  assert.notEqual(sha("mixed-legs"), sha("neutral-legs"));
  assert.equal(sha("nomask-legs"), sha("neutral-legs"));
  assert.equal(sha("current-smile"), sha("smile-p37_5"));
  assert.ok(sha("rigid-mouth-and-smile"));
});
