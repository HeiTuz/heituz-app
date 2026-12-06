import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs } from "../scripts/retouch-golden/extractWarp.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

const lane: ReturnType<typeof buildCase>[] = readManifest().cases.filter((entry) => entry.lane === "f2b");
const byId = new Map(lane.map((entry) => [entry.id, entry]));
const get = (name: string) => {
  const entry = byId.get(`f2b-${name}`);
  assert.ok(entry, name);
  return entry;
};
const sha = (name: string) => {
  const entry = get(name);
  assert.ok(entry.map, name);
  return entry.map.sha256;
};

test("F2b quick cases match the golden manifest", { timeout: 3000 }, () => {
  const quick = caseDefs({ photos: false, quick: true, lanes: ["f2b"] });
  assert.equal(quick.length, 13);
  for (const { def, lane } of quick) {
    assert.deepEqual(buildCase(def, lane), get(def.id.slice("f2b-".length)), def.id);
  }
  assert.deepEqual(lane.map(({ id }) => id), caseDefs({ lanes: ["f2b"] }).map(({ def }) => def.id));
});

test("F2b keeps the four handle groups, the paired eye paths and the rigid route", () => {
  // One shape per builder family: grow, iris grow, stretch, spin, translate and the symmetry trio all differ.
  assert.equal(new Set(["eyeSize-p37_5", "eyeballSize-p37_5", "eyeOuter-p37_5", "eyeTilt-p37_5", "browThickness-p37_5", "browArch-p37_5", "noseLength-p37_5", "noseWidth-p37_5", "faceSymmetry-p50"].map(sha)).size, 9);
  assert.notEqual(sha("faceSymmetry-p50"), get("faceSymmetry-p100").map!.sha256);
  assert.notEqual(sha("eyeSize-p50"), sha("eyeSize-m50"));
  // The revised eye size builds per side: the version 1 right eye keeps the plain builder, version 2 the whole eye.
  assert.notEqual(sha("eyeSize-right-v1"), sha("eyeSize-split-v2"));
  // No mask, no occluders: the nose handles run at confidence 1 either way, as the F2a smile case.
  assert.equal(sha("nomask-legs"), sha("neutral-legs"));
  assert.ok(sha("rigid-eye-inner-nose-size"));
});
