import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FACE_KEYS } from "../ui/src/lib/retouch/faceKeys.ts";

// The face stage map (F0, plan 7.6): which stage of applyFaceWarp draws each of the 57 face keys. The file is made by
// scripts/retouch-golden/faceStageMap.mjs from the TypeScript engine, with spies on the stage functions (node:test mock.module,
// which needs --experimental-test-module-mocks; npm test passes it). The whole file takes minutes (every version, side and photo),
// so this test rebuilds only the per-key base section of a few keys: faceStageMap.mjs --check does the rest.
const { FORMAT, MAP_PATH, keyRecord } = await import("../scripts/retouch-golden/faceStageMap.mjs");
const saved = JSON.parse(readFileSync(MAP_PATH, "utf8"));
const stageOf = (text: unknown): string[] => JSON.stringify(text).match(/F\d/g) ?? [];

test("the map lists the 57 face keys, in FACE_KEYS order", () => {
  assert.equal(saved.format, FORMAT);
  assert.equal(FACE_KEYS.length, 57);
  assert.deepEqual(Object.keys(saved.keys), [...FACE_KEYS]);
});

test("every key that moves pixels is assigned to at least one stage, now and for a recipe with no version field", () => {
  for (const key of FACE_KEYS) {
    const record = saved.keys[key];
    if (!record.disp) continue;
    for (const field of ["now", "legacy"]) assert.ok(stageOf(record[field]).length > 0, `${key} ${field} ${JSON.stringify(record[field])}`);
  }
});

test("faceHighlight is tone only: the engine draws no map for it, so no stage is assigned", () => {
  assert.deepEqual(FACE_KEYS.filter((key) => !saved.keys[key].disp), ["faceHighlight"]);
  assert.equal(saved.keys.faceHighlight.now, "-");
  assert.deepEqual(saved.keys.faceHighlight.fn, {});
});

test("a stage named in a key's record is a stage the header describes", () => {
  const known = Object.keys(saved.header.stages);
  for (const key of FACE_KEYS) {
    const { group, range, paired, rigid, disp, ...rest } = saved.keys[key];
    assert.ok(group && range && typeof paired === "boolean" && typeof rigid === "boolean" && typeof disp === "boolean", key);
    for (const stage of stageOf(rest)) assert.ok(known.includes(stage), `${key} ${stage}`);
  }
});

// One key per stage (F2 handles, F3 rigid with tanh, F4 size, F5 head with the fold relaxation, F6 contour, F7 blobs) and the tone-only key.
test("the engine still draws a few keys through the stages the map says", () => {
  for (const key of ["eyeSize", "noseBridge", "faceSize", "headZoom", "jaw", "eyeDistance", "faceHighlight"]) {
    const rebuilt = keyRecord(key, { extras: false });
    // the fields keyRecord makes without `extras`; ver, pow, side, in, photo and fnAny come from variants and inputs this test does not run
    const base = Object.fromEntries(Object.entries(saved.keys[key]).filter(([field]) => !["ver", "pow", "side", "in", "photo", "fnAny"].includes(field)));
    assert.deepEqual(rebuilt, base, key);
  }
});
