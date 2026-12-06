import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";
import { RIGID_FEATURE_KEYS } from "../ui/src/lib/retouch/faceKeys.ts";

const cases: ReturnType<typeof buildCase>[] = readManifest().cases.filter(({ lane }) => lane === "f3");
const byId = new Map(cases.map((entry) => [entry.id, entry]));
const entry = (name: string) => byId.get(`f3-${name}`);

test("F3 golden covers both ends of all 28 keys", () => {
  assert.equal(RIGID_FEATURE_KEYS.length, 28);
  assert.deepEqual(cases.map(({ id }) => id), caseDefs({ lanes: ["f3"] }).map(({ def }) => def.id));
  for (const key of RIGID_FEATURE_KEYS) {
    const minus = entry(`${key}-minus`)?.map?.sha256;
    const plus = entry(`${key}-plus`)?.map?.sha256;
    assert.ok(minus && plus, key);
    assert.notEqual(minus, plus, key);
  }
});

test("F3 quick recipes match the TypeScript reference", () => {
  const quick = caseDefs({ lanes: ["f3"], photos: false, quick: true });
  assert.equal(quick.length, 6);
  for (const { def, lane } of quick) {
    assert.deepEqual(buildCase(def, lane), byId.get(def.id), def.id);
  }
  assert.ok(entry("crop")?.map && entry("global")?.map);
  assert.notEqual(entry("crop")?.map?.sha256, entry("global")?.map?.sha256);
  assert.equal(entry("no-mask")?.map?.sha256, entry("no-face")?.map?.sha256);
  assert.ok(entry("legacy-mouth-tilt-handle")?.map);
});
