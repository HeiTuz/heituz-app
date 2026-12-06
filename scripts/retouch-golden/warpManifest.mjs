// The warp golden manifest file (format imggen2.retouchGolden.warp.v2): shrinking a case's recipe against the engine defaults, expanding
// it back, and reading and writing the file. extractWarp.mjs (write, --check), runWarp.mjs and tests/retouch-golden-manifest.test.ts all
// go through here, so the stored form exists in one place.
//
// A stored recipe lists only what differs from DEFAULT_BODY, DEFAULT_FACE and an empty otherFaces (the engine exports are the reference;
// the manifest carries no copy of them, a changed default moves the map hashes). "Absent" and "equal to the default" are different
// things: a version field the recipe lacks takes the older code path (plan 7.1), so the stored form says `unset` for a key the
// default has and the recipe does not, and `set` for a key that differs or that the default lacks.
//   recipe = { body?: D, face?: F, otherFaces?: { "<index>": F } }          D = { set?: {key: value}, unset?: [key] }
//   F      = { set?, unset?, values?: D }   (`values` is the face's 57-key map; every other face key goes through set/unset as a whole value)
// A part equal to its default is left out. Expansion starts from the defaults, drops `unset`, then assigns `set` in listed order, so a key
// the default has keeps its place and a new key lands at the end: that is the order JSON.stringify gave the full recipe, and the bytes
// the Rust golden_dump reads. shrinkRecipe expands its own result and throws unless it is the same JSON string.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_BODY } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE } from "../../ui/src/lib/retouch/faceKeys.ts";

export const FORMAT = "imggen2.retouchGolden.warp.v2";
export const MANIFEST_PATH = fileURLToPath(new URL("../../tests/fixtures/retouch-golden/warp-manifest.json", import.meta.url));

// Keys a recipe may carry that the defaults do not (BodyAdjustment legThigh..legReference are refused fields the golden exercises; the
// face ones are the optional geometry fields of FaceAdjustment). Anything else in `set` is taken for a typo.
const BODY_EXTRA = ["legThigh", "legShin", "legSegment", "legReference", "headSize", "headSizeFace"];
const FACE_EXTRA = ["eyeSizeRightVersion", "faceWidthRightVersion", "faceWidthBaseline"];

const clean = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isPlain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const bodyDefaults = () => clean(DEFAULT_BODY);
const faceDefaults = (selected) => clean({ ...DEFAULT_FACE, selected });

function onlyKeys(object, allowed, where) {
  if (!isPlain(object)) throw new Error(`${where}: expected an object`);
  const stray = Object.keys(object).filter((key) => !allowed.includes(key));
  if (stray.length) throw new Error(`${where}: unknown key ${stray.join(", ")}`);
}

/** What differs between a defaults object and an actual one, both flat: { set?, unset? }. */
function diff(base, actual, extra, where) {
  onlyKeys(actual, [...Object.keys(base), ...extra], where);
  const set = Object.fromEntries(Object.entries(actual).filter(([key, value]) => !(key in base) || !same(base[key], value)));
  const unset = Object.keys(base).filter((key) => !(key in actual));
  return { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
}

/** The reverse of diff: a copy of base without `unset`, then `set` assigned in order. */
function patch(base, change, extra, where) {
  onlyKeys(change, ["set", "unset"], where);
  onlyKeys(change.set ?? {}, [...Object.keys(base), ...extra], `${where}.set`);
  const out = clean(base);
  for (const key of change.unset ?? []) {
    if (!(key in out)) throw new Error(`${where}.unset: ${key} is not a default key`);
    delete out[key];
  }
  for (const [key, value] of Object.entries(change.set ?? {})) out[key] = clean(value);
  return out;
}

function shrinkFace(face, selected, where) {
  const base = faceDefaults(selected);
  onlyKeys(face, [...Object.keys(base), ...FACE_EXTRA], where);
  const { values: baseValues, ...baseTop } = base;
  const { values, ...top } = face;
  const out = diff(baseTop, top, FACE_EXTRA, where);
  const changedValues = diff(baseValues, values, [], `${where}.values`);
  return Object.keys(changedValues).length ? { ...out, values: changedValues } : out;
}

function expandFace(change, selected, where) {
  onlyKeys(change, ["set", "unset", "values"], where);
  if ("values" in (change.set ?? {}) || (change.unset ?? []).includes("values")) throw new Error(`${where}: values goes in its own field`);
  const base = faceDefaults(selected);
  const face = patch(base, { set: change.set, unset: change.unset }, FACE_EXTRA, where);
  face.values = patch(base.values, change.values ?? {}, [], `${where}.values`);
  return face;
}

/** The stored form of a full recipe ({ body, face, otherFaces } as caseRecipe makes it). Throws if the result would not expand to it. */
export function shrinkRecipe(recipe) {
  onlyKeys(recipe, ["body", "face", "otherFaces"], "recipe");
  for (const key of ["body", "face", "otherFaces"]) if (!(key in recipe)) throw new Error(`recipe: ${key} is missing`);
  const out = {};
  const body = diff(bodyDefaults(), recipe.body, BODY_EXTRA, "recipe.body");
  if (Object.keys(body).length) out.body = body;
  const face = shrinkFace(recipe.face, 0, "recipe.face");
  if (Object.keys(face).length) out.face = face;
  if (!isPlain(recipe.otherFaces)) throw new Error("recipe.otherFaces: expected an object");
  const others = Object.entries(recipe.otherFaces).map(([index, other]) => [index, shrinkFace(other, Number(index), `recipe.otherFaces.${index}`)]);
  if (others.length) out.otherFaces = Object.fromEntries(others);
  if (!same(expandRecipe(out), recipe)) throw new Error("recipe does not survive shrink and expand (key order or an odd value)");
  return out;
}

/** The full recipe of a stored one: exactly the JSON string caseRecipe made, which is what golden_dump reads. */
export function expandRecipe(stored) {
  onlyKeys(stored, ["body", "face", "otherFaces"], "recipe");
  const others = stored.otherFaces ?? {};
  if (!isPlain(others)) throw new Error("recipe.otherFaces: expected an object");
  return {
    body: patch(bodyDefaults(), stored.body ?? {}, BODY_EXTRA, "recipe.body"),
    face: expandFace(stored.face ?? {}, 0, "recipe.face"),
    otherFaces: Object.fromEntries(Object.entries(others).map(([index, other]) => [index, expandFace(other, Number(index), `recipe.otherFaces.${index}`)])),
  };
}

/** Reads the manifest with every recipe expanded. A file of another format is an error, never a silent pass. */
export function readManifest(path = MANIFEST_PATH) {
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.format !== FORMAT) throw new Error(`warp manifest format ${manifest.format}, expected ${FORMAT} (re-extract with extractWarp.mjs)`);
  return { ...manifest, cases: manifest.cases.map((entry) => ({ ...entry, recipe: expandRecipe(entry.recipe) })) };
}

const members = (object) => JSON.stringify(object).slice(1, -1);

/** One case on two lines, so a new case is two added lines in a diff: the inputs (id, lane, recipe, detection), then what they produced. */
function caseLines(entry) {
  const parts = Object.entries({ ...entry, recipe: shrinkRecipe(entry.recipe) });
  const cut = parts.findIndex(([key]) => key === "detection") + 1;
  if (cut === 0 || cut === parts.length) throw new Error(`case ${entry.id}: needs a detection field and at least one output field`);
  return `  {${members(Object.fromEntries(parts.slice(0, cut)))},\n   ${members(Object.fromEntries(parts.slice(cut)))}}`;
}

/** The file text for full cases (recipes shrunk here). */
export const serializeManifest = (cases, header) => `{\n "format": ${JSON.stringify(FORMAT)},\n "header": ${JSON.stringify(header)},\n "cases": [\n${cases.map(caseLines).join(",\n")}\n ]\n}\n`;
