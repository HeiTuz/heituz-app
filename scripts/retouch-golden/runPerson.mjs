// Runs the person support golden (F1b of the mobile M1 plan): the grid `applyFaceWarp` builds with `buildMotionWeights` (face/weights.ts), compared between the
// TypeScript engine and the Rust core. Run: scripts/isolated.sh node --experimental-test-module-mocks --import tsx scripts/retouch-golden/runPerson.mjs
// For each input and selected face: the TypeScript side is the `personSha` that faceStageProbe.mjs reads from the grid (the first 16 hex of the sha256 of
// grid.w's bytes; the probe replaces nothing but spies on the stage functions, so it needs --experimental-test-module-mocks and must be imported before
// the engine), the Rust side is `golden_dump --person` on the same .detect.bin bytes. No file is stored: like runWarp.mjs it recomputes the TypeScript
// side every time. An input where the engine builds no grid (no segmentation, no such face) must give none on both sides. The inputs the stage map
// (tests/fixtures/retouch-golden/face-stage-map.json, header.inputs) measured must also give its hash. Exit 1 on any difference.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const { probe } = await import("./faceStageProbe.mjs"); // before the engine: it installs the spies
const { DEFAULT_FACE, normalizeFace } = await import("../../ui/src/lib/retouch/faceKeys.ts");
const { loadDetection } = await import("./extractWarp.mjs");
const { DETECT_DIR } = await import("./detectBin.mjs");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const crateManifest = `${repo}native/retouch-core/Cargo.toml`;
const binary = `${repo}native/retouch-core/target/release/golden_dump`;
const stageMap = JSON.parse(readFileSync(`${repo}tests/fixtures/retouch-golden/face-stage-map.json`, "utf8"));

// [input, selected face]: the synthetic inputs (the two-face and the one-face input also with face 1: the first has it, the second must give none), then every
// G3 photo detection (output/retouch-golden/detect, git-ignored) with face 0 and face 1 (a one-person photo has no face 1, which gives none).
const SYNTHETIC = ["face-plain", "face-pose", "face-crowd", "face-small", "face-nomask", "face-noface"].map((name) => [{ synthetic: name }, 0]);
const PHOTOS = readdirSync(DETECT_DIR).filter((file) => file.endsWith(".detect.bin")).map((file) => file.slice(0, -".detect.bin".length)).sort();
for (const [name, input] of Object.entries(stageMap.header.inputs)) {
  if (input.kind === "photo" && !PHOTOS.includes(name)) throw new Error(`missing stage map input: ${name}.detect.bin`);
}
const RUNS = [...SYNTHETIC, [{ synthetic: "face-crowd" }, 1], [{ synthetic: "face-pose" }, 1], ...PHOTOS.flatMap((id) => [[{ bin: id }, 0], [{ bin: id }, 1]])];

const build = spawnSync("cargo", ["build", "--offline", "--release", "--quiet", "--manifest-path", crateManifest, "--bin", "golden_dump"], { stdio: "inherit" });
if (build.status !== 0) { console.error("cargo build failed"); process.exit(1); }

const scratch = mkdtempSync(`${tmpdir()}/retouch-person-`);
process.on("exit", () => rmSync(scratch, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 }));

const sha16 = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** The Rust grid: { nx, ny, sha } or null where golden_dump says there is none (nx = ny = 0). */
function rustGrid(bytes, selected) {
  const path = `${scratch}/input.detect.bin`;
  writeFileSync(path, bytes);
  const run = spawnSync(binary, ["--person", path, String(selected)], { maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`golden_dump --person exited ${run.status}: ${run.stderr}`);
  const nx = run.stdout.readUInt32LE(0), ny = run.stdout.readUInt32LE(4), cells = run.stdout.subarray(8);
  if (cells.length !== nx * ny * 4) throw new Error(`golden_dump --person wrote ${cells.length} bytes for ${nx}x${ny}`);
  if (nx === 0 && ny === 0) return null;
  if (nx !== 128 || ny !== 128) throw new Error(`golden_dump --person wrote an unexpected ${nx}x${ny} grid`);
  return { nx, ny, sha: sha16(cells) };
}

/** What the stage map measured for an input (selected face 0): the synthetic inputs lose their `face-` prefix there. */
const mapped = (name) => stageMap.header.inputs[name.replace(/^face-/, "")]?.personSha;

/**
 * The TypeScript grid's hash, or null when the engine built none. The probe throws "no spy fired" when composeWarp drew a map without reaching the stage
 * (no segmentation, no such face: applyFaceWarp returns first); that is the answer "none" here. A probe that never fires because the engine was imported
 * first would answer "none" for every input too, and the inputs the stage map measured (`mapped`) catch that.
 */
function typescriptGrid(face, result) {
  try { return probe(face, result).personSha; } catch (error) { if (String(error.message).startsWith("no spy fired")) return null; throw error; }
}

const failures = [];
for (const [detection, selected] of RUNS) {
  const name = detection.synthetic ?? detection.bin;
  const label = `${name} selected ${selected}`;
  const loaded = loadDetection(detection);
  const face = normalizeFace({ ...DEFAULT_FACE, selected, values: { ...DEFAULT_FACE.values, faceSize: 50 } });
  const typescript = typescriptGrid(face, loaded.result);
  const rust = rustGrid(loaded.bytes, selected);
  const problems = [];
  if ((rust?.sha ?? null) !== typescript) problems.push(`Rust ${rust?.sha ?? "none"} vs TypeScript ${typescript ?? "none"}`);
  if (selected === 0 && mapped(name) !== undefined && mapped(name) !== typescript) problems.push(`stage map ${mapped(name)} vs TypeScript ${typescript}`);
  console.log(`${problems.length ? "FAIL" : "ok  "} ${label} (${rust ? `${rust.nx}x${rust.ny} ${rust.sha}` : "none"}${mapped(name) !== undefined && selected === 0 ? ", stage map" : ""})`);
  for (const problem of problems) console.log(`     ${problem}`);
  if (problems.length) failures.push(label);
}
console.log(failures.length ? `${failures.length} failed: ${failures.join(", ")}` : `all ${RUNS.length} person grids match`);
process.exit(failures.length ? 1 : 0);
