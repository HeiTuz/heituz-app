// Extracts the warp golden manifest from the TypeScript engine (composeWarp). Run: scripts/isolated.sh node --import tsx scripts/retouch-golden/extractWarp.mjs
//   (no flag)   write tests/fixtures/retouch-golden/warp-manifest.json
//   --check     exit 1 unless the file (format v2, see warpManifest.mjs) is byte-identical to what the engine produces now, apart from its header;
//               a file of another format fails
//   --out PATH  write somewhere else (to run the extraction twice and diff)
// Cases that read a G3 photo detection (output/retouch-golden/detect/<id>.detect.bin) need that file; a missing file is an error.
// Maps are not stored; the manifest keeps their sha256. Real numbers that could print as long decimals are stored as hex bit patterns
// (f64 for minJacobian, f32 for heightScale), which is exact and keeps tests/rebrand-contract.test.ts quiet.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bodyBoundaries, DEFAULT_BODY } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace } from "../../ui/src/lib/retouch/faceKeys.ts";
import { composeWarp } from "../../ui/src/lib/retouch/warpMap.ts";
import { jacobianStats } from "./compareWarp.mjs";
import { W1_CASES, expectedError } from "./casesW1.mjs";
import { SYNTHETIC_DETECTIONS, W2_CASES } from "./casesW2.mjs";
import { W3_CASES, W3_SYNTHETIC } from "./casesW3.mjs";
import { W4_CASES, W4_SYNTHETIC } from "./casesW4.mjs";
import { W5_CASES, W5_SYNTHETIC } from "./casesW5.mjs";
import { W6_CASES, W6_SYNTHETIC } from "./casesW6.mjs";
import { W7_CASES, W7_SYNTHETIC } from "./casesW7.mjs";
import { decodeDetection, encodeDetection, readDetectBin, sha256 } from "./detectBin.mjs";
import { FACE_SYNTHETIC } from "./faceInputs.mjs";
import { FACE_LANES } from "./faceLanes.mjs";
import { warpSha256 } from "./warpFile.mjs";
import { FORMAT, MANIFEST_PATH, readManifest, serializeManifest } from "./warpManifest.mjs";

export { FORMAT, MANIFEST_PATH };

const f64Bits = (value) => { const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value); return `0x${view.getBigUint64(0).toString(16).padStart(16, "0")}`; };
const f32Bits = (value) => { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value); return `0x${view.getUint32(0).toString(16).padStart(8, "0")}`; };

/** `fields` set (or, when undefined, remove) top-level fields after normalizeFace: version fields, faceWidthBaseline, a recipe from before a field existed. */
const faceOf = (selected, values, right = {}, fields = {}) => {
  const face = normalizeFace({ ...DEFAULT_FACE, selected, values: { ...DEFAULT_FACE.values, ...values }, right, unlinked: Object.keys(right) });
  for (const [name, value] of Object.entries(fields)) if (value === undefined) delete face[name]; else face[name] = value;
  return face;
};

/** An otherFaces entry of a case: the face's values, or { values, right, fields } (no face key is called values, right or fields). */
const otherFaceOf = (index, entry) => ("values" in entry || "right" in entry || "fields" in entry)
  ? faceOf(index, entry.values, entry.right, entry.fields) : faceOf(index, entry);

export const caseRecipe = (def) => JSON.parse(JSON.stringify({
  body: { ...DEFAULT_BODY, ...def.body },
  face: faceOf(def.selected ?? 0, def.faceValues, def.rightValues, def.faceFields),
  otherFaces: Object.fromEntries(Object.entries(def.otherFaces ?? {}).map(([index, entry]) => [index, otherFaceOf(Number(index), entry)])),
}));

/**
 * A case's detection: `result` for the TypeScript engine, `bytes` (.detect.bin) for the Rust core, `field` for the manifest.
 * Both sides read the same bytes: a synthetic detection goes through encode and decode first.
 */
export function loadDetection(detection) {
  if (detection === null) return { result: null, bytes: null, field: null };
  if (detection.synthetic !== undefined) {
    const make = SYNTHETIC_DETECTIONS[detection.synthetic] ?? W3_SYNTHETIC[detection.synthetic] ?? W4_SYNTHETIC[detection.synthetic] ?? W5_SYNTHETIC[detection.synthetic] ?? W6_SYNTHETIC[detection.synthetic] ?? W7_SYNTHETIC[detection.synthetic] ?? FACE_SYNTHETIC[detection.synthetic];
    if (!make) throw new Error(`unknown synthetic detection ${detection.synthetic}`);
    const bytes = encodeDetection(make());
    return { result: decodeDetection(bytes, `synthetic:${detection.synthetic}`), bytes, field: { synthetic: detection.synthetic, sha256: sha256(bytes) } };
  }
  const { bytes, sha256: hash } = readDetectBin(detection.bin);
  return { result: decodeDetection(bytes, detection.bin), bytes, field: { bin: detection.bin, sha256: hash } };
}

const round3 = (value) => Number(value.toFixed(3));

/** Runs the current TypeScript engine on a recipe and returns the manifest fields (plus the map itself as `warp`, not stored). */
export function measureRecipe(recipe, result = null) {
  const expectError = expectedError(recipe);
  if (expectError !== null) return { fields: { map: null, expectError }, warp: null };
  const warp = composeWarp(recipe.body, recipe.face, result, [], recipe.otherFaces);
  if (!warp) return { fields: { map: null }, warp: null };
  const { minJacobian, foldCells } = jacobianStats(warp);
  return {
    warp,
    fields: {
      map: { width: warp.width, height: warp.height, sha256: warpSha256(warp.data) },
      heightScale: f32Bits(warp.heightScale),
      faceRelax: warp.faceRelax ?? {},
      minJacobian: f64Bits(minJacobian),
      foldCells,
    },
  };
}

export function buildCase(def, lane) {
  const detection = loadDetection(def.detection ?? null);
  const pose = detection.result?.poses?.[0];
  const boundaries = def.detection?.boundaries && pose ? bodyBoundaries(pose) : null;
  const body = boundaries ? { ...def.body, ...Object.fromEntries(Object.entries(boundaries).map(([key, value]) => [key, round3(value)])) } : def.body;
  const recipe = caseRecipe({ ...def, body });
  return { id: def.id, lane, recipe, detection: detection.field, ...measureRecipe(recipe, detection.result).fields };
}

/** The body lanes (W1..W7); the face lanes come after them, from faceLanes.mjs. */
export const BODY_LANES = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"];
const LANES = [["w1", W1_CASES], ["w2", W2_CASES], ["w3", W3_CASES], ["w4", W4_CASES], ["w5", W5_CASES], ["w6", W6_CASES], ["w7", W7_CASES], ...FACE_LANES.map(([lane, cases]) => [lane, cases])];

/**
 * Every case definition in manifest order, as { def, lane }. `photos: false` leaves out the cases on G3 photo detections (npm test has
 * no such files); `quick: true` also leaves out the ones a definition marks `runWarpOnly` (slow in the TypeScript engine, plan 6.6);
 * `lanes` (names) keeps only those lanes.
 */
export function caseDefs({ photos = true, quick = false, lanes = null } = {}) {
  const keep = (def) => (photos || def.detection?.bin === undefined) && !(quick && def.runWarpOnly);
  return LANES.filter(([lane]) => lanes === null || lanes.includes(lane)).flatMap(([lane, defs]) => defs.filter(keep).map((def) => ({ def, lane })));
}

/** Every manifest case in order (options: see caseDefs). */
export const buildCases = (options) => caseDefs(options).map(({ def, lane }) => buildCase(def, lane));

const GENERATOR = "scripts/isolated.sh node --import tsx scripts/retouch-golden/extractWarp.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const cases = buildCases();
  if (args.includes("--check")) {
    let saved;
    try { saved = readManifest(); } catch (error) { console.error(error.message); process.exit(1); }
    if (JSON.stringify(saved.cases) !== JSON.stringify(cases)) { console.error("warp manifest cases differ from the current engine"); process.exit(1); }
    if (readFileSync(MANIFEST_PATH, "utf8") !== serializeManifest(cases, saved.header)) { console.error("warp manifest cases match, but the file is not in the form extractWarp.mjs writes (re-extract)"); process.exit(1); }
    console.log(`warp manifest matches (${cases.length} cases)`);
  } else {
    const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : MANIFEST_PATH;
    const header = { generator: GENERATOR, node: process.version, note: "minJacobian is f64 bits, heightScale is f32 bits; recipe lists only what differs from DEFAULT_BODY, DEFAULT_FACE and an empty otherFaces" };
    writeFileSync(out, serializeManifest(cases, header));
    console.log(`wrote ${cases.length} cases to ${out}`);
  }
}
