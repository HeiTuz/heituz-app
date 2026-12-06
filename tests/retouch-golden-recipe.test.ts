import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, FACE_KEYS } from "../ui/src/lib/retouch/faceKeys.ts";
import { expandRecipe, MANIFEST_PATH, readManifest, serializeManifest, shrinkRecipe } from "../scripts/retouch-golden/warpManifest.mjs";

// The stored recipe form of the warp golden manifest (v2): only what differs from the engine defaults, and "absent" kept apart from "equal".
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const baseRecipe = () => clone({ body: DEFAULT_BODY, face: DEFAULT_FACE, otherFaces: {} }) as any;
const otherFace = (index: number) => clone({ ...DEFAULT_FACE, selected: index });
const json = JSON.stringify;
/** Shrinks, expands and checks the round trip is the same JSON string (key order included); returns the stored form. */
function roundTrip(recipe: any) {
  const stored = shrinkRecipe(recipe);
  assert.equal(json(expandRecipe(stored)), json(recipe));
  return stored;
}

test("a default recipe is stored as nothing, and nothing expands to the default", () => {
  assert.deepEqual(roundTrip(baseRecipe()), {});
  assert.equal(json(expandRecipe({})), json(baseRecipe()));
});

test("one changed key is stored alone", () => {
  const recipe = baseRecipe();
  recipe.body.legs = 0.5;
  assert.deepEqual(roundTrip(recipe), { body: { set: { legs: 0.5 } } });
  const face = baseRecipe();
  face.face.values.jaw = -30;
  assert.deepEqual(roundTrip(face), { face: { values: { set: { jaw: -30 } } } });
});

test("a field the recipe lacks is not the same as a field equal to the default", () => {
  const recipe = baseRecipe();
  delete recipe.body.legWidthVersion;
  delete recipe.face.contourVersion;
  assert.deepEqual(roundTrip(recipe), { body: { unset: ["legWidthVersion"] }, face: { unset: ["contourVersion"] } });
  const expanded = expandRecipe({ body: { unset: ["legWidthVersion"] } });
  assert.ok(!("legWidthVersion" in expanded.body));
  assert.ok("legWidthVersion" in expandRecipe({}).body);
  // the other keys keep their places
  assert.deepEqual(Object.keys(expanded.body), Object.keys(DEFAULT_BODY).filter((key) => key !== "legWidthVersion"));
});

test("a field the defaults do not have is stored as a set and lands last", () => {
  const recipe = baseRecipe();
  recipe.body.legShin = 0.5;
  recipe.face.eyeSizeRightVersion = 2;
  assert.deepEqual(roundTrip(recipe), { body: { set: { legShin: 0.5 } }, face: { set: { eyeSizeRightVersion: 2 } } });
  assert.equal(Object.keys(expandRecipe(shrinkRecipe(recipe)).body).at(-1), "legShin");
});

test("a face with unlinked keys, right values and a changed selection round-trips", () => {
  const recipe = baseRecipe();
  Object.assign(recipe.face, { selected: 2, unlinked: ["eyeSize", "jaw"], right: { eyeSize: 40, jaw: -10 }, faceWidthRightVersion: 3 });
  recipe.face.values.eyeSize = 25;
  const stored = roundTrip(recipe);
  assert.deepEqual(stored.face.set, { selected: 2, right: { eyeSize: 40, jaw: -10 }, unlinked: ["eyeSize", "jaw"], faceWidthRightVersion: 3 });
  assert.deepEqual(Object.keys(expandRecipe(stored).face.values), [...FACE_KEYS]);
});

test("otherFaces: an entry stays even when it equals a blank face, and its index is its default selection", () => {
  const recipe = baseRecipe();
  recipe.otherFaces = { 1: otherFace(1), 3: { ...otherFace(3), unlinked: ["jaw"], right: { jaw: 5 } } };
  recipe.otherFaces[3].values.noseSize = 60;
  assert.deepEqual(roundTrip(recipe), { otherFaces: { 1: {}, 3: { set: { right: { jaw: 5 }, unlinked: ["jaw"] }, values: { set: { noseSize: 60 } } } } });
});

test("key order survives: sets in listed order, defaults in their own order", () => {
  const recipe = baseRecipe();
  recipe.body = { ...recipe.body, legReference: 1, legThigh: 2 };
  recipe.body.neck = 0.3;
  const stored = roundTrip(recipe);
  assert.deepEqual(Object.keys(stored.body.set), ["neck", "legReference", "legThigh"]);
  assert.deepEqual(Object.keys(expandRecipe(stored).body).slice(-2), ["legReference", "legThigh"]);
  // a recipe whose existing keys are in another order cannot be stored without changing its bytes
  const moved = baseRecipe();
  const { neck, ...rest } = moved.body;
  moved.body = { ...rest, neck };
  assert.throws(() => shrinkRecipe(moved), /survive/);
});

test("unknown keys throw instead of being kept", () => {
  assert.throws(() => expandRecipe({ bodi: {} } as any), /unknown key bodi/);
  assert.throws(() => expandRecipe({ body: { sett: {} } } as any), /unknown key sett/);
  assert.throws(() => expandRecipe({ body: { set: { legz: 1 } } }), /unknown key legz/);
  assert.throws(() => expandRecipe({ body: { unset: ["legz"] } }), /not a default key/);
  assert.throws(() => expandRecipe({ face: { values: { set: { jawz: 1 } } } }), /unknown key jawz/);
  assert.throws(() => expandRecipe({ face: { set: { values: {} } } }), /values goes in its own field/);
  const recipe = baseRecipe();
  recipe.body.legz = 1;
  assert.throws(() => shrinkRecipe(recipe), /unknown key legz/);
  const faceTypo = baseRecipe();
  faceTypo.face.contourVersoin = 5;
  assert.throws(() => shrinkRecipe(faceTypo), /unknown key contourVersoin/);
});

test("the stored manifest is v2 and canonical, and another format is refused", () => {
  const raw = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  for (const entry of raw.cases) assert.deepEqual(shrinkRecipe(expandRecipe(entry.recipe)), entry.recipe, entry.id);
  // the file is exactly what serializeManifest writes for its own cases and header
  assert.equal(readFileSync(MANIFEST_PATH, "utf8"), serializeManifest(readManifest().cases, raw.header));
  const scratch = mkdtempSync(join(tmpdir(), "warp-manifest-"));
  try {
    const old = join(scratch, "v1.json");
    writeFileSync(old, json({ ...raw, format: "imggen2.retouchGolden.warp.v1" }));
    assert.throws(() => readManifest(old), /warp\.v1, expected imggen2\.retouchGolden\.warp\.v2/);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
