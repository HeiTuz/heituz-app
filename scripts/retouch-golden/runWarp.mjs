// Runs the warp golden against the Rust core. Run: scripts/isolated.sh node --import tsx scripts/retouch-golden/runWarp.mjs --lane w1 [--keep] [--features v8-arm64-fma]
// For every manifest case of the lane: rebuild the TypeScript map and check its sha256 against the manifest (the reference has not
// moved), run native/retouch-core's golden_dump on the same recipe JSON and the same .detect.bin bytes (synthetic detections are
// encoded, photo detections read from output/retouch-golden/detect; a missing file or a changed sha256 fails the case), and
// compare bit for bit (compareWarp mode "bit").
// Refusals must return the manifest's expectError, and an empty recipe must give no map on both sides. faceRelax (the fold guard's gain per eased
// face, golden_dump's header) must equal the manifest's, the TypeScript engine's and the Rust core's, bit for bit (f64).
// --features builds golden_dump with that cargo feature (math diagnosis, math decisions 3.2: passes with it and fails without = math difference).
// --keep writes both maps to output/retouch-golden/warp/<id>.{ts,rust}.f32. Exit 1 on any failure.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { compareWarp } from "./compareWarp.mjs";
import { loadDetection, measureRecipe } from "./extractWarp.mjs";
import { readManifest } from "./warpManifest.mjs";
import { warpSha256, writeWarp } from "./warpFile.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const crateManifest = `${repo}native/retouch-core/Cargo.toml`;
const binary = `${repo}native/retouch-core/target/release/golden_dump`;
const keepDir = `${repo}output/retouch-golden/warp`;
const JSON_ERROR = -3;
// golden_dump's header (native/retouch-core/src/bin/golden_dump.rs): i32 code, u32 width, height, heightScale bits, u32 relax_count, 4 x (u32 face, f64 gain)
const RELAX_AT = 16, RELAX_SLOTS = 4, HEADER_BYTES = RELAX_AT + 4 + RELAX_SLOTS * 12;

const args = process.argv.slice(2);
const lane = args.includes("--lane") ? args[args.indexOf("--lane") + 1] : null;
const keep = args.includes("--keep");
const features = args.includes("--features") ? ["--features", args[args.indexOf("--features") + 1]] : [];
if (!lane) { console.error("usage: runWarp.mjs --lane <lane> [--keep] [--features <cargo feature>]"); process.exit(2); }

const build = spawnSync("cargo", ["build", "--offline", "--release", "--quiet", "--manifest-path", crateManifest, "--bin", "golden_dump", ...features], { stdio: "inherit" });
if (build.status !== 0) { console.error("cargo build failed"); process.exit(1); }

const scratch = mkdtempSync(`${tmpdir()}/retouch-golden-`);
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

/** Runs golden_dump on raw recipe bytes and an optional .detect.bin path: { code, map } where map is null or { data, width, height, heightScale, faceRelax }. */
function runRust(input, detectPath = null) {
  const run = spawnSync(binary, detectPath ? [detectPath] : [], { input, maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`golden_dump exited ${run.status}: ${run.stderr}`);
  const out = run.stdout;
  const code = out.readInt32LE(0), width = out.readUInt32LE(4), height = out.readUInt32LE(8);
  const heightScale = new DataView(out.buffer, out.byteOffset + 12, 4).getFloat32(0, true);
  if (width === 0) return { code, map: null };
  const bytes = out.subarray(HEADER_BYTES);
  if (bytes.length !== width * height * 2 * 4) throw new Error(`golden_dump wrote ${bytes.length} map bytes for ${width}x${height}`);
  const data = new Float32Array(width * height * 2);
  for (let i = 0; i < data.length; i += 1) data[i] = bytes.readFloatLE(i * 4);
  const relaxCount = out.readUInt32LE(RELAX_AT);
  if (relaxCount > RELAX_SLOTS) throw new Error(`golden_dump says ${relaxCount} relax entries`);
  const faceRelax = {};
  for (let slot = 0; slot < relaxCount; slot += 1) faceRelax[out.readUInt32LE(RELAX_AT + 4 + slot * 12)] = out.readDoubleLE(RELAX_AT + 8 + slot * 12);
  return { code, map: { data, width, height, heightScale, faceRelax } };
}

/** The same faces with the same f64 bits (faceRelax of the manifest, of the engine, of the core). */
const sameRelax = (a = {}, b = {}) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((face) => face in b && Object.is(a[face], b[face]));

const manifest = readManifest();
const cases = manifest.cases.filter((entry) => entry.lane === lane);
if (!cases.length) { console.error(`no cases for lane ${lane}`); process.exit(1); }
if (keep) mkdirSync(keepDir, { recursive: true });

const failures = [];
for (const entry of cases) {
  const problems = [];
  let detection;
  try {
    detection = loadDetection(entry.detection);
  } catch (error) {
    console.log(`FAIL ${entry.id}\n     detection: ${error.message}`);
    failures.push(entry.id);
    continue;
  }
  if (detection.field?.sha256 !== entry.detection?.sha256) problems.push(`detection sha256 ${detection.field?.sha256} differs from the manifest ${entry.detection?.sha256}`);
  let detectPath = null;
  if (detection.bytes) { detectPath = `${scratch}/${entry.id}.detect.bin`; writeFileSync(detectPath, detection.bytes); }
  const reference = measureRecipe(entry.recipe, detection.result);
  if ((reference.fields.expectError ?? null) !== (entry.expectError ?? null)) problems.push(`TypeScript expectError ${reference.fields.expectError} vs manifest ${entry.expectError}`);
  if ((reference.warp === null) !== (entry.map === null)) problems.push("TypeScript map presence differs from the manifest");
  if (reference.warp && entry.map && warpSha256(reference.warp.data) !== entry.map.sha256) problems.push("TypeScript map sha256 differs from the manifest (re-extract first)");
  const rust = runRust(Buffer.from(JSON.stringify(entry.recipe)), detectPath);
  const expectedCode = entry.expectError ?? 0;
  if (rust.code !== expectedCode) problems.push(`Rust code ${rust.code}, expected ${expectedCode}`);
  if ((rust.map === null) !== (entry.map === null)) problems.push(`Rust map ${rust.map ? "present" : "missing"}, manifest ${entry.map ? "has a map" : "has none"}`);
  if (rust.map && entry.map && !sameRelax(entry.faceRelax, rust.map.faceRelax)) problems.push(`faceRelax ${JSON.stringify(rust.map.faceRelax)} differs from the manifest ${JSON.stringify(entry.faceRelax)}`);
  let detail = "";
  if (rust.map && reference.warp) {
    const report = compareWarp(reference.warp, rust.map, { mode: "bit" });
    detail = ` cells differ ${report.differentCells}, max diff ${report.maxAbsDiff}, heightScale diff ${report.heightScaleDiff}`;
    if (!report.ok) problems.push(`${report.reasons.join("; ")}; first ${JSON.stringify(report.firstDifferent)}`);
    if (keep) {
      await writeWarp(`${keepDir}/${entry.id}.ts.f32`, reference.warp.data);
      await writeWarp(`${keepDir}/${entry.id}.rust.f32`, rust.map.data);
    }
  }
  const label = entry.expectError !== undefined ? `refused ${rust.code}` : rust.map ? "map" : "no map";
  console.log(`${problems.length ? "FAIL" : "ok  "} ${entry.id} (${label})${detail}`);
  for (const problem of problems) console.log(`     ${problem}`);
  if (problems.length) failures.push(entry.id);
}

// Boundary checks of the recipe reader: malformed JSON, input past the depth or length cap, and a recipe that normalizeFace/normalizeBody
// would not have written (a missing key reads as "active" in TypeScript) are -3.
const mutated = (change) => { const recipe = structuredClone(cases[0].recipe); change(recipe); return Buffer.from(JSON.stringify(recipe)); };
const malformed = [
  ["face values with a key missing", mutated((recipe) => { delete recipe.face.values.jaw; })],
  ["face without right", mutated((recipe) => { delete recipe.face.right; })],
  ["body without torso", mutated((recipe) => { delete recipe.body.torso; })],
  ["otherFaces entry at the selected index", mutated((recipe) => { recipe.otherFaces = { [recipe.face.selected]: structuredClone(recipe.face) }; })],
  ["broken JSON", Buffer.from('{"body":{"legs":1,')],
  ["nesting past the cap", Buffer.from(`${"[".repeat(64)}${"]".repeat(64)}`)],
  ["input past the length cap", Buffer.from(`{"pad":"${"a".repeat(256 * 1024)}"}`)],
];
if (lane === "w7") {
  malformed.push(
    ["head size as a string", mutated((recipe) => { recipe.body.headSize = "1"; })],
    ["head owner as null", mutated((recipe) => { recipe.body.headSizeFace = null; })],
  );
}
for (const [name, input] of malformed) {
  const { code, map } = runRust(input);
  const ok = code === JSON_ERROR && map === null;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (code ${code})`);
  if (!ok) failures.push(name);
}

console.log(failures.length ? `${failures.length} failed: ${failures.join(", ")}` : `all ${cases.length} ${lane} cases and ${malformed.length} boundary checks passed`);
process.exit(failures.length ? 1 : 0);
