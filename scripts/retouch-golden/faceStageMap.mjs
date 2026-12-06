// F0 of the mobile M1 engine plan (7.6, 8.2): the key -> stage map of the face warp. For each of the 57 face keys it records which stage of
// applyFaceWarp changed the map, as the plan's F numbers, measured by faceStageProbe.mjs on the unmodified TypeScript engine.
// Run:  scripts/isolated.sh node --experimental-test-module-mocks --import tsx scripts/retouch-golden/faceStageMap.mjs
//   (no flag)    write tests/fixtures/retouch-golden/face-stage-map.json
//   --check      exit 1 unless that file is byte-identical to what the engine produces now (needs the G3 photo detections)
//   --out PATH   write somewhere else (to run the extraction twice and diff)
//   --keys a,b   print the records of those keys only and write nothing (development)
//   --verify     compare the maps the spies saw with the maps of an un-spied engine run in a child process (the spies must change nothing)
// F1 is not a key stage: `p` lists the F stages that read the person weight field, `relax` the lowest gain the fold relaxation kept (when < 1).
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FACE_GROUPS, FACE_KEYS, PAIRED_FACE_KEYS, RIGID_FEATURE_KEYS, UNIPOLAR_FACE_KEYS } from "../../ui/src/lib/retouch/faceKeys.ts";
// The probe installs its spies before the engine loads; faceStageCases.mjs imports the engine through a test fixture, so it comes second and dynamically.
const { probe } = await import("./faceStageProbe.mjs");
const { AXES, BASE_INPUT, INPUTS, PHOTO_INPUTS, SYNTHETIC_INPUTS, VARIANTS, detectionOf, faceWith, mixedWidthRecipe, sideRecipes, valuesOf } = await import("./faceStageCases.mjs");

export const FORMAT = "imggen2.retouchGolden.faceStageMap.v1";
export const MAP_PATH = fileURLToPath(new URL("../../tests/fixtures/retouch-golden/face-stage-map.json", import.meta.url));
const GENERATOR = "scripts/isolated.sh node --experimental-test-module-mocks --import tsx scripts/retouch-golden/faceStageMap.mjs";

/** The probe's stage names as the plan's F numbers (7.6). person and relax are F1 and not key stages. */
const F_OF = { handles: "F2", rigid: "F3", size: "F4", head: "F5", contour: "F6", blobs: "F7" };
const STAGES = {
  F1: "common: person weights (buildMotionWeights) and fold relaxation (relaxFolds); also the handle weights, topology and context the F2 builders share",
  F2: "handles: buildFaceHandles builders, applied by the private applyHandleGroup calls in faceWarp.ts",
  F3: "applyRigidFeatures (rigidFeatureVersion 1, RIGID_FEATURE_KEYS)",
  F4: "applyFaceSizeWarp (faceSizeVersion 2 or later)",
  F5: "applyHeadContourWarp (headZoomVersion 2)",
  F6: "applyContourRule (contourVersion 1 or later)",
  F7: "applyFeatureBlobs (reference topology; featureVersion 2 or later draws keys with blobs)",
};
const groupOf = (key) => Object.entries(FACE_GROUPS).find(([, keys]) => keys.includes(key))[0];

/** The F stages that changed the map in one probe run, "+"-joined in F order; "-" when the engine drew no map, "none" when it drew and nothing changed. */
function stageText(run) {
  if (!run.shown) return "-";
  const names = run.changed.filter((stage) => stage !== "relax").map((stage) => F_OF[stage] ?? stage).sort();
  return names.length ? names.join("+") : "none";
}

/** value -> text map to one text when all agree, else per sign when each sign agrees, else per value. */
function collapse(byValue) {
  const entries = Object.entries(byValue);
  const texts = new Set(entries.map(([, text]) => text));
  if (texts.size === 1) return entries[0][1];
  const signs = { "-": new Set(), "+": new Set() };
  for (const [value, text] of entries) signs[Number(value) < 0 ? "-" : "+"].add(text);
  if (signs["-"].size <= 1 && signs["+"].size <= 1) return Object.fromEntries(Object.entries(signs).filter(([, set]) => set.size).map(([sign, set]) => [sign, [...set][0]]));
  return byValue;
}

const differs = (variant, base) => Object.entries(variant).some(([value, text]) => base[value] !== undefined && base[value] !== text);

/** Every run of the key being recorded (keyRecord resets it): the Math functions of all its paths are summed from here. */
let sink = [];

function measure(make, values, input) {
  return Object.fromEntries(values.map((value) => {
    const run = probe(make(value), detectionOf(input));
    sink.push(run);
    return [value, run];
  }));
}

/** The Math functions called inside the stages that changed the map, by F stage (a stage that ran and changed nothing does not count). */
const unionFn = (runs) => {
  const out = {};
  for (const run of Object.values(runs)) {
    for (const stage of run.changed) {
      if (stage === "relax") continue;
      const list = run.fn[stage];
      if (list) out[F_OF[stage]] = [...new Set([...(out[F_OF[stage]] ?? []), ...list])].sort();
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
};

const mergeFn = (...maps) => {
  const out = {};
  for (const map of maps) for (const [stage, list] of Object.entries(map ?? {})) out[stage] = [...new Set([...(out[stage] ?? []), ...list])].sort();
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
};

const texts = (runs) => Object.fromEntries(Object.entries(runs).map(([value, run]) => [value, stageText(run)]));

/** What the quick test recomputes: the latest and the oldest recipe on the base input, every value. */
export function baseSection(key) {
  const values = valuesOf(key);
  const now = measure((value) => faceWith(VARIANTS.current, key, value), values, BASE_INPUT);
  const legacy = measure((value) => faceWith(VARIANTS.legacy, key, value), values, BASE_INPUT);
  const all = [...Object.values(now), ...Object.values(legacy)];
  const person = [...new Set(all.flatMap((run) => run.person.map((stage) => F_OF[stage] ?? stage)))].sort();
  const gains = all.filter((run) => run.reached && run.gain < 1).map((run) => Math.round(run.gain * 100) / 100);
  const fnNow = unionFn(now), fnOld = unionFn(legacy);
  const section = { disp: Object.values(now).some((run) => run.shown), now: collapse(texts(now)), legacy: collapse(texts(legacy)), fn: fnNow };
  if (JSON.stringify(fnNow) !== JSON.stringify(fnOld)) section.fnLegacy = fnOld;
  if (person.length) section.p = person;
  if (gains.length) section.relax = Math.min(...gains);
  for (const run of all.filter((entry) => entry.reached)) { facts.called.add(run.called.join(",")); facts.person.add(run.personSha); }
  return { section, now: texts(now), legacy: texts(legacy) };
}

/** What every measured base run called and the person weight field it built: both must not depend on the key (buildMap checks). */
const facts = { called: new Set(), person: new Set() };

/** One-at-a-time version variants on the base input: only the ones whose stages differ from the latest recipe; `pow` from the contour 2 -> 3 step. */
function versionSection(key, now) {
  const ver = {};
  const hashes = {};
  for (const [name, base] of Object.entries(VARIANTS)) {
    if (name === "current" || name === "legacy") continue;
    const mids = name === "contourVersion=2" || name === "contourVersion=3";
    const runs = measure((value) => faceWith(base, key, value), valuesOf(key, { mids }), BASE_INPUT);
    if (mids) hashes[name] = runs;
    const text = texts(runs);
    if (differs(text, now)) ver[name] = collapse(text);
  }
  const pow = Object.keys(hashes["contourVersion=3"]).filter((value) => hashes["contourVersion=3"][value].mapSha !== hashes["contourVersion=2"][value].mapSha);
  const signs = [...new Set(pow.map((value) => (Number(value) < 0 ? "-" : "+")))].sort();
  return { ver, pow: signs };
}

/** Left and right set apart (paired keys), and faceWidth with one side upgraded over a legacy width version. */
function sideSection(key, now) {
  const side = {};
  const values = valuesOf(key, { mids: false });
  for (const name of ["right-only", "left-only"]) {
    const text = texts(measure((value) => sideRecipes(key, value)[name], values, BASE_INPUT));
    if (differs(text, now)) side[name] = collapse(text);
  }
  // opposite signs on the two sides: the only recipe where one key can meet two stages at once
  const split = texts(measure((value) => sideRecipes(key, value).split, valuesOf(key, { ends: true, mids: true }).filter((value) => value > 0), BASE_INPUT));
  if (new Set(Object.values(split)).size > 1 || Object.values(split)[0] !== (now[100] ?? now[50])) side.split = collapse(split);
  if (key === "faceWidth") {
    for (const [name, handles] of [["mixed", false], ["mixed-handles", true]]) {
      const runs = measure((value) => mixedWidthRecipe(value, { handles }), values, BASE_INPUT);
      side[name] = collapse(texts(runs));
      side[`${name}-builds`] = [...new Set(Object.values(runs).map((run) => run.handleBuilds))].sort();
    }
  }
  return side;
}

/** The other inputs, current and legacy recipe, ends only: a stage set that differs from the base input is recorded. */
function inputSection(key, names, now, legacy) {
  const out = {};
  for (const name of names) {
    const values = valuesOf(key, { mids: false });
    const entry = {};
    for (const [variant, expected] of [["current", now], ["legacy", legacy]]) {
      const text = texts(measure((value) => faceWith(VARIANTS[variant], key, value), values, name));
      if (differs(text, expected)) entry[variant] = collapse(text);
    }
    if (Object.keys(entry).length) out[name] = entry;
  }
  return out;
}

export function keyRecord(key, { photos = true, extras = true } = {}) {
  sink = [];
  const { section, now, legacy } = baseSection(key);
  const record = { group: groupOf(key), range: UNIPOLAR_FACE_KEYS.has(key) ? "0..100" : "-100..100", paired: PAIRED_FACE_KEYS.has(key), rigid: RIGID_FEATURE_KEYS.includes(key), ...section };
  if (!extras) return record;
  const { ver, pow } = versionSection(key, now);
  if (Object.keys(ver).length) record.ver = ver;
  if (pow.length) record.pow = pow;
  const side = record.paired ? sideSection(key, now) : {};
  if (Object.keys(side).length) record.side = side;
  const synthetic = inputSection(key, SYNTHETIC_INPUTS.filter((name) => name !== BASE_INPUT), now, legacy);
  if (Object.keys(synthetic).length) record.in = synthetic;
  const photo = photos ? inputSection(key, PHOTO_INPUTS, now, legacy) : {};
  if (Object.keys(photo).length) record.photo = photo;
  const any = unionFn(sink);
  if (JSON.stringify(any) !== JSON.stringify(mergeFn(record.fn, record.fnLegacy))) record.fnAny = any;
  return record;
}

/** Which stages applyFaceWarp calls per recipe variant, from a key that draws something (the calls depend on the version fields only). */
function calledByVariant() {
  return Object.fromEntries(Object.keys(VARIANTS).map((name) => [name, probe(faceWith(VARIANTS[name], "noseSize", 100), detectionOf(BASE_INPUT)).called]));
}

/** Calls as one text per variant, only the variants that differ from `current` (the other variants call the same stages). */
function calledText(byVariant) {
  const text = (list) => list.join(" ");
  return Object.fromEntries(Object.entries(byVariant).filter(([name, list]) => name === "current" || text(list) !== text(byVariant.current)).map(([name, list]) => [name, text(list)]));
}

function personShas(names) {
  return Object.fromEntries(names.map((name) => [name, probe(faceWith(VARIANTS.current, "jaw", 100), detectionOf(name)).personSha]));
}

export function buildMap({ photos = true, keys = FACE_KEYS } = {}) {
  const called = calledByVariant();
  const inputs = Object.fromEntries([...SYNTHETIC_INPUTS, ...(photos ? PHOTO_INPUTS : [])].map((name) => [name, INPUTS[name].kind]));
  const shas = personShas(Object.keys(inputs));
  for (const name of Object.keys(inputs)) inputs[name] = { kind: inputs[name], personSha: shas[name] };
  const header = {
    generator: GENERATOR,
    note: "keys.<key>: now = stages that changed the map with the latest versions (DEFAULT_FACE) on the base input; legacy = a recipe with no version field; fn = Math functions called in those stages (fnLegacy: the legacy recipe when it differs; fnAny: every measured path when that adds functions); p = stages reading the person weights; relax = lowest fold-relax gain below 1; ver/side/in/photo list only what differs from now (ver: one version field changed at a time; side: left or right alone, split = opposite signs on the two sides, mixed = faceWidth with one side upgraded over a legacy width version, -builds = how many times buildFaceHandles ran; in, photo: other inputs, ends only); pow = signs where the contour response curve (version 3, a variable-exponent power) changes the map. A text is stages joined with +, none = drew nothing, - = the engine drew no map (tone-only). now/legacy/ver values are a text, or per sign (- and +), or per slider value.",
    base: BASE_INPUT, stages: STAGES, axes: AXES,
    values: { bipolar: valuesOf("jaw"), unipolar: valuesOf("faceSymmetry") },
    inputs, called: calledText(called),
  };
  const records = Object.fromEntries(keys.map((key) => [key, keyRecord(key, { photos })]));
  const expected = new Set([called.current.join(","), called.legacy.join(",")]);
  if (facts.person.size > 1 || [...facts.called].some((text) => !expected.has(text))) throw new Error(`the stage calls or the person weights depend on the key: ${[...facts.called]}, ${[...facts.person]}`);
  return { format: FORMAT, header, keys: records };
}

/** The file text: the header one entry per line, one key per line (reads as a diff). */
export function serialize(map) {
  const row = (name, value, indent) => `${indent}${JSON.stringify(name)}: ${JSON.stringify(value)}`;
  const nested = (name, object, indent) => `${indent}${JSON.stringify(name)}: {\n${Object.entries(object).map(([k, v]) => row(k, v, indent + "  ")).join(",\n")}\n${indent}}`;
  const header = Object.entries(map.header).map(([name, value]) => (["stages", "inputs", "called"].includes(name) ? nested(name, value, "    ") : row(name, value, "    ")));
  const keys = Object.entries(map.keys).map(([key, record]) => row(key, record, "    "));
  return `{\n  "format": ${JSON.stringify(map.format)},\n  "header": {\n${header.join(",\n")}\n  },\n  "keys": {\n${keys.join(",\n")}\n  }\n}\n`;
}

const UNMODIFIED = `import { composeWarp } from "./ui/src/lib/retouch/warpMap.ts"; import { DEFAULT_BODY } from "./ui/src/lib/retouch/bodyWarp.ts";
import { createHash } from "node:crypto"; import { DEFAULT_FACE } from "./ui/src/lib/retouch/faceKeys.ts"; import { realDetection } from "./tests/_retouchFaceRealFixture.ts";
const jobs = JSON.parse(process.argv[1]); const det = realDetection();
console.log(JSON.stringify(jobs.map(([key, value]) => { const face = { ...DEFAULT_FACE, values: { ...DEFAULT_FACE.values, [key]: value } };
  const warp = composeWarp(DEFAULT_BODY, face, det); return warp && createHash("sha256").update(Buffer.from(warp.data.buffer)).digest("hex").slice(0, 16); })));`;

/** The spies must not change a map: the same recipes through the spied engine and through a child process with no spies. */
function verify() {
  const jobs = [["jaw", 100], ["jaw", -50], ["noseSize", 100], ["eyeSize", -100], ["faceSize", 60], ["headZoom", 100], ["browThickness", 100], ["mouthTilt", -100], ["doubleChin", 80], ["faceSymmetry", 100]];
  const spied = jobs.map(([key, value]) => probe(faceWith(VARIANTS.current, key, value), detectionOf("plain")).mapSha);
  if (spied.includes(null)) throw new Error("a verify recipe drew no map");
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const child = spawnSync("scripts/isolated.sh", ["node", "--import", "tsx", "--input-type=module", "-e", UNMODIFIED, JSON.stringify(jobs)], { cwd: root, encoding: "utf8" });
  if (child.status !== 0) throw new Error(`un-spied run failed: ${child.stderr}`);
  const plain = JSON.parse(child.stdout.trim().split("\n").pop());
  const bad = jobs.filter((_, i) => spied[i] !== plain[i]).map(([key, value]) => `${key} ${value}`);
  if (bad.length) { console.error(`spies changed the map: ${bad.join(", ")}`); process.exit(1); }
  console.log(`spied and un-spied maps agree (${jobs.length} recipes)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  if (args.includes("--verify")) verify();
  else if (flag("--keys")) {
    for (const key of flag("--keys").split(",")) console.log(key, JSON.stringify(keyRecord(key)));
  } else {
    const text = serialize(buildMap());
    if (args.includes("--check")) {
      if (readFileSync(MAP_PATH, "utf8") !== text) { console.error("face stage map differs from the current engine (re-extract)"); process.exit(1); }
      console.log(`face stage map matches (${FACE_KEYS.length} keys)`);
    } else {
      const out = flag("--out") ?? MAP_PATH;
      writeFileSync(out, text);
      console.log(`wrote ${FACE_KEYS.length} keys to ${out}`);
    }
  }
}
