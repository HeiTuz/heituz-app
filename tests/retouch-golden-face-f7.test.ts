import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

const manifestCases: Array<ReturnType<typeof buildCase>> = readManifest().cases;
const cases = manifestCases.filter(({ lane }) => lane === "f7");
const byId = new Map(cases.map((entry) => [entry.id, entry] as const));
const get = (id: string) => {
  const entry = byId.get(`f7-${id}`);
  assert.ok(entry, `missing F7 case: ${id}`);
  return entry;
};
const sha = (id: string): string => {
  const { map } = get(id);
  assert.ok(map, `missing F7 map: ${id}`);
  return map.sha256;
};

test("F7 quick cases match the TypeScript engine and all case IDs are in the manifest", () => {
  assert.deepEqual([...byId.keys()], caseDefs({ lanes: ["f7"] }).map(({ def }) => def.id));
  for (const { def, lane } of caseDefs({ lanes: ["f7"], photos: false, quick: true })) {
    assert.deepEqual(buildCase(def, lane), byId.get(def.id), def.id);
  }
});

test("F7 fits are distinct across keys, sides, and feature versions", () => {
  const supported = cases.filter(({ id }) => id.endsWith("-p100") || id.endsWith("-m100"));
  assert.equal(supported.length, 16);
  assert.equal(new Set(supported.map(({ map }) => map.sha256)).size, supported.length);
  assert.equal(new Set(["split", "left-only", "right-only"].map(sha)).size, 3);
  assert.notEqual(sha("combined"), sha("eyeWidth-p100"));
  assert.notEqual(sha("v2-forehead"), sha("v4-forehead"));
});

test("F7 skips faces without a mask and draws the legacy eye routes", () => {
  assert.equal(sha("no-mask"), sha("body-only"));
  assert.ok(get("jaw-eye-width").map);
  for (const id of ["v2-eye-tilt", "v3-eye-height"]) {
    assert.ok(get(id).map, id);
  }
});
