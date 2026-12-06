// Packs the V1/V2 desktop baseline render samples (plan 8.2 V1·V2, 정본 6.9 색감·피부·변형 렌더 rows): the web engine's
// own PNG renders in headless Chromium (SwiftShader WebGL2, loopback only) plus the displacement maps and the auto color
// values they were built from, so the mobile renderers and the comparator read one manifest and fixed files.
//   scripts/isolated.sh env IMGGEN2_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     node --import tsx scripts/retouch-golden/packRender.mjs [--out DIR] [--manifest PATH] [--check]
//   --out       default output/retouch-golden/render (<id>.render.png, <id>.warp.{ts,rust}.f32, lut/RGTEST1.rgba8.bin)
//   --manifest  default tests/fixtures/retouch-golden/render-manifest.json
//   --check     repack and exit 1 unless the manifest file on disk is byte-identical to what the engine produces now
//               (running twice with different --out/--manifest and diffing proves the same file by file)
// Needs npm run ui:build first and, for the V2 cases, the packed detections of packDetect.mjs
// (output/retouch-golden/detect). Exits 1 when a photo hash, a detection sha256, the TypeScript/Rust map agreement, the
// outputHeight gate, the look-LUT difference gate or the loopback-only record is off.
//
// harness.mjs's page driver has no color/levels/filter recipe support, so packRender bundles its own page driver
// (renderDriver.mjs) with the same loopback server, the same SwiftShader flags and the same route blocking. The recipes
// are built here in Node and sent to the page whole, so page and Node cannot diverge.
// Manifest contract (scripts/retouch-golden/compareRender.mjs): "samples" is the render case list — the comparator reads
// id, baselineSha256, auto.baseline (plain finite numbers) and savedFile from each one; the candidate side adds
// auto.candidate and candidateSha256. compareRender reads <id>.render.png from both directories.
// Numbers: every real value is used and tested as its actual f64 — nothing is rounded before a render. In the tracked
// JSON a real number stays a plain JSON number (V8's shortest decimal round-trips bit for bit), except when its decimal
// would print the banned digit run (tests/rebrand-contract.test.ts): then the value is stored reversibly as
// { "f64": "0x…" } and decoded at runtime (Number(new DataView(...).setFloat64 semantics)). heightScale, faceRelax and
// the auto diag reals follow the warp manifest's existing hex bit string convention.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../../ui/node_modules/playwright/index.mjs";
import { DETECT_DIR, decodeDetection, readDetectBin, sha256 } from "./detectBin.mjs";
import { warpSha256, writeWarp } from "./warpFile.mjs";
import { V1_CASES, V1_PHOTOS_EXTRA } from "./renderCasesV1.mjs";
import { V2_CASES } from "./renderCasesV2.mjs";
import { DEFAULT_RECIPE, normalizeBody } from "../../ui/src/lib/retouch/recipe.ts";
import { DEFAULT_BODY, bodyBoundaries } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { withFaceValue } from "../../ui/src/lib/retouch/faceKeys.ts";
import { encodeFilter, normalizeFilter } from "../../ui/src/lib/retouch/filterRecipe.ts";
import { toRgba8LayerArray } from "../../ui/src/lib/retouch/filterLut.ts";
import { composeRecipeWarp } from "../../ui/src/lib/retouch/warpMap.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAT = "imggen2.retouchGolden.render.v1";
const KINDS = ["face", "pose", "segmentation"];
const DRIVER = join(dirname(fileURLToPath(import.meta.url)), "renderDriver.mjs");
const DETECT_MANIFEST = join(ROOT, "tests/fixtures/retouch-golden/detect-manifest.json");
const LOOK_ID = "RGTEST1";
const GOLDEN_DUMP = join(ROOT, "native/retouch-core/target/release/golden_dump");
// golden_dump's header (native/retouch-core/src/bin/golden_dump.rs): i32 code, u32 width, height, heightScale bits,
// u32 relax_count, 4 x (u32 face, f64 gain). runWarp.mjs reads the same layout.
const RELAX_AT = 16, RELAX_SLOTS = 4, HEADER_BYTES = RELAX_AT + 4 + RELAX_SLOTS * 12;
const AUTO_LONG_SIDE = 512; // ED-2: the auto color computation input is the long-edge-512 image.
const KNOWN_ABORTED_HOSTS = new Set(["odml.pa.googleapis.com"]); // MediaPipe statistics post, aborted (harness.mjs).
// Built from pieces so this file does not match its own needle (rebrand-contract builds its needles the same way).
const BANNED = new RegExp("(?<![0-9A-Fa-f])33" + "33(?![0-9A-Fa-f])");
const MIME = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json",
  ".html": "text/html", ".task": "application/octet-stream", ".tflite": "application/octet-stream", ".png": "image/png", ".jpg": "image/jpeg" };

const fail = (message) => { throw new Error(message); };
const f64Bits = (value) => { const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value); return `0x${view.getBigUint64(0).toString(16).padStart(16, "0")}`; };
const f32Bits = (value) => { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value); return `0x${view.getUint32(0).toString(16).padStart(8, "0")}`; };

function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? resolve(process.argv[at + 1]) : resolve(ROOT, fallback);
}

/** The real home for "~/" source fields (isolated.sh gives a throwaway HOME, so pass --samples-home on changed setups;
 * packDetect.mjs solves the same problem with its --generated argument). */
const SAMPLES_HOME = arg("--samples-home", (process.env.HOME ?? ""));

/** Width and height from the file header (PNG IHDR or the JPEG frame header), for photos outside the detect manifest. */
function fileSizeOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  for (let offset = 2; offset + 9 < bytes.length;) {
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    offset += 2 + view.getUint16(offset + 2);
  }
  fail("no JPEG frame header");
}

/** A source field as recorded: "~/" under SAMPLES_HOME, absolute as is, else repo-relative. */
const sourcePathOf = (source) => (source.startsWith("~") ? join(SAMPLES_HOME, source.slice(1)) : resolve(ROOT, source));

/** A real number for the tracked JSON: a plain number when its decimal is safe, else the reversible { f64 } form. */
const plainOrBits = (value) => (!Number.isFinite(value) || Number.isInteger(value) || !BANNED.test(String(value)) ? value : { f64: f64Bits(value) });

/** Walks a manifest tree and applies plainOrBits to every real number (arrays, objects, hex strings untouched). */
function reversible(tree) {
  if (Array.isArray(tree)) return tree.map(reversible);
  if (tree === null || typeof tree !== "object") return typeof tree === "number" ? plainOrBits(tree) : tree;
  return Object.fromEntries(Object.entries(tree).map(([key, value]) => [key, reversible(value)]));
}

/**
 * RGTEST1, the synthetic look LUT: out = 0.8·own + 0.2·previous axis over 0..1, where previous(r) = b, previous(g) = r,
 * previous(b) = g, generated in cube order (b outer, g, r inner) so filterLut's layer index matches. Non-identity by
 * construction (a blue-only pixel gains red), CI-reproducible, and carrying no license question.
 */
function syntheticLookRgba() {
  const size = 64;
  const values = new Float32Array(size * size * size * 3);
  let index = 0;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        values[index + 0] = Math.min(1, Math.max(0, 0.8 * (r / (size - 1)) + 0.2 * (b / (size - 1))));
        values[index + 1] = Math.min(1, Math.max(0, 0.8 * (g / (size - 1)) + 0.2 * (r / (size - 1))));
        values[index + 2] = Math.min(1, Math.max(0, 0.8 * (b / (size - 1)) + 0.2 * (g / (size - 1))));
        index += 3;
      }
    }
  }
  return toRgba8LayerArray({ size, values });
}

/** What the file header says: PNG color type/depth and ICC/EXIF markers, JPEG ICC/EXIF markers. */
function codingFlags(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47) return pngFlags(bytes, view);
  return jpegFlags(bytes, view);
}

function pngFlags(bytes, view) {
  let colorType = null, depth = null, hasIcc = false, hasExif = false;
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset), name = bytes.toString("latin1", offset + 4, offset + 8);
    if (name === "IHDR") { depth = bytes[offset + 16]; colorType = bytes[offset + 17]; }
    if (name === "iCCP") hasIcc = true;
    if (name === "eXIf") hasExif = true;
    if (name === "IEND") break;
    offset += 12 + length;
  }
  return { format: "png", colorType, depth, hasIcc, hasExif, opaque: colorType !== 4 && colorType !== 6 };
}

function jpegFlags(bytes, view) {
  let hasIcc = false, hasExif = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1], length = view.getUint16(offset + 2);
    if (marker === 0xe1) hasExif = true;
    if (marker === 0xe2) hasIcc = true;
    offset += 2 + length;
    if (marker === 0xda) break;
  }
  return { format: "jpeg", hasIcc, hasExif };
}

/** The loopback server: ui/dist plus the given images from 127.0.0.1. */
function startLoopback(images, distDir) {
  return new Promise((ok) => {
    const server = createServer(async (req, res) => {
      const path = new URL(req.url, "http://x").pathname;
      if (path === "/__blank.html") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><title>render-golden</title>"); }
      if (path.startsWith("/__img/")) {
        const image = images.get(decodeURIComponent(path.slice("/__img/".length)));
        if (!image) { res.statusCode = 404; return res.end(); }
        res.setHeader("content-type", MIME[extname(path)] ?? "application/octet-stream");
        return res.end(image);
      }
      try {
        const file = resolve(distDir, `.${path}`);
        if (!file.startsWith(distDir)) throw new Error("outside dist");
        res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
        res.end(await readFile(file));
      } catch { res.statusCode = 404; res.end(); }
    });
    server.listen(0, "127.0.0.1", () => ok(server));
  });
}

/** The SwiftShader page: a blank tab with the bundled driver, every non-loopback request aborted and recorded. */
async function openPage(base, external, driver) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.IMGGEN2_CHROMIUM ?? undefined,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (error) => { throw error; });
    page.on("request", (request) => { if (new URL(request.url()).origin !== base) external.push(request.url()); });
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === base) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(`${base}/__blank.html`);
    await page.addScriptTag({ content: driver });
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

/** The loopback harness: ui/dist plus the given images from 127.0.0.1, headless Chromium on SwiftShader WebGL2. */
export async function createRenderHarness() {
  const images = new Map();
  const distDir = resolve(ROOT, "ui/dist");
  const workerFile = (await readdir(join(distDir, "assets"))).find((name) => /^detect\.worker-.+\.js$/.test(name));
  if (!workerFile) fail("run npm run ui:build first");
  const driver = (await build({
    stdin: { contents: `export * from ${JSON.stringify(DRIVER)};`, resolveDir: ROOT, loader: "js" },
    bundle: true, format: "iife", globalName: "PAR", write: false,
  })).outputFiles[0].text;
  const external = [];
  const server = await startLoopback(images, distDir);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const { browser, page } = await openPage(base, external, driver);
    return {
      external,
      /** (Re)boots the page for one photo: a fresh detect worker, detection and renderer. */
      async boot(sourcePath, name, kinds = KINDS) {
        images.set(name, readFileSync(sourcePath));
        return page.evaluate((args) => globalThis.PAR.boot(args), { workerFile, sourceUrl: `/__img/${encodeURIComponent(name)}`, kinds });
      },
      async call(method, payload) {
        return page.evaluate((args) => globalThis.PAR[args.method](args.payload), { method, payload });
      },
      close: async () => { await browser.close(); server.close(); },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}

/** The full recipe of one case (the engine's own construction, mirrored in Node): auto values first, then the case's
 * own color/levels/filter, then (V2) the body over DEFAULT_BODY plus the photo's automatic boundaries and the face
 * values through withFaceValue. Auto values are used raw — nothing is rounded before a render. */
function buildRecipe(entry, auto, lutRgbaBase64) {
  const recipe = structuredClone(DEFAULT_RECIPE);
  if (entry.auto === "levels") recipe.levels = { ...recipe.levels, rgb: { ...recipe.levels.rgb, ...auto.levels.levels } };
  if (entry.auto === "grayworld" || entry.auto === "combo") recipe.color = { ...recipe.color, ...auto.grayworld.color };
  if (entry.color) recipe.color = { ...recipe.color, ...entry.color };
  if (entry.levels) recipe.levels = { ...recipe.levels, rgb: { ...recipe.levels.rgb, ...entry.levels } };
  if (entry.filter) recipe.filter = normalizeFilter({ id: entry.filter.id, strength: entry.filter.strength, rgba: lutRgbaBase64 });
  const detection = entry.lane === "v2" ? decodeDetection(readDetectBin(entry.photo).bytes, entry.photo) : null;
  if (detection) {
    const boundaries = detection.poses?.[0] ? bodyBoundaries(detection.poses[0]) : null;
    recipe.body = normalizeBody({ ...DEFAULT_BODY, ...(boundaries ?? {}), ...(entry.body ?? {}) });
    for (const [key, value] of Object.entries(entry.faceValues ?? {})) recipe.face = withFaceValue(recipe.face, key, value);
  }
  return { recipe, detection };
}

/** Runs golden_dump on the recipe JSON bytes and the photo's .detect.bin: { code, map } (runWarp.mjs's contract). */
function runGoldenDump(recipe, detectPath) {
  if (!existsSync(GOLDEN_DUMP)) fail("golden_dump is not built; run scripts/isolated.sh node --import tsx scripts/retouch-golden/runWarp.mjs --lane w1 once");
  const run = spawnSync(GOLDEN_DUMP, detectPath ? [detectPath] : [], { input: Buffer.from(JSON.stringify(recipe)), maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) fail(`golden_dump exited ${run.status}: ${run.stderr}`);
  const out = run.stdout;
  const code = out.readInt32LE(0), width = out.readUInt32LE(4), height = out.readUInt32LE(8);
  const heightScale = new DataView(out.buffer, out.byteOffset + 12, 4).getFloat32(0, true);
  if (width === 0) return { code, map: null };
  const bytes = out.subarray(HEADER_BYTES);
  if (bytes.length !== width * height * 2 * 4) fail(`golden_dump wrote ${bytes.length} map bytes for ${width}x${height}`);
  const data = new Float32Array(width * height * 2);
  for (let i = 0; i < data.length; i += 1) data[i] = bytes.readFloatLE(i * 4);
  const relaxCount = out.readUInt32LE(RELAX_AT);
  if (relaxCount > RELAX_SLOTS) fail(`golden_dump says ${relaxCount} relax entries`);
  const faceRelax = {};
  for (let slot = 0; slot < relaxCount; slot += 1) faceRelax[out.readUInt32LE(RELAX_AT + 4 + slot * 12)] = out.readDoubleLE(RELAX_AT + 8 + slot * 12);
  return { code, map: { data, width, height, heightScale, faceRelax } };
}

/** CLI arguments and the case definitions with their photo prerequisites validated. */
function loadCases() {
  const args = {
    outDir: arg("--out", "output/retouch-golden/render"),
    manifestPath: arg("--manifest", "tests/fixtures/retouch-golden/render-manifest.json"),
    check: process.argv.includes("--check"),
  };
  const cases = [...V1_CASES, ...V2_CASES];
  const detectManifest = JSON.parse(readFileSync(DETECT_MANIFEST, "utf8"));
  if (detectManifest.format !== "imggen2.retouchGolden.detect.v1") fail(`detect manifest format ${detectManifest.format}`);
  const samplesById = new Map(detectManifest.samples.map((sample) => [sample.id, sample]));
  for (const extra of V1_PHOTOS_EXTRA) {
    if (samplesById.has(extra.id)) fail(`extra photo ${extra.id} collides with a detect-manifest id`);
    samplesById.set(extra.id, { id: extra.id, source: extra.source });
  }
  if (new Set(cases.map((entry) => entry.id)).size !== cases.length) fail("duplicate case id");
  for (const entry of cases) {
    if (!samplesById.has(entry.photo)) fail(`${entry.id}: unknown photo ${entry.photo}`);
    if (entry.lane === "v1" && (entry.body || entry.faceValues)) fail(`${entry.id}: v1 cases carry no warp keys`);
    if (entry.lane === "v2" && (entry.color || entry.levels || entry.filter || entry.auto)) fail(`${entry.id}: v2 cases carry no color keys`);
  }
  return { ...args, cases, samplesById };
}

/** The manifest's photo entry: source identity, header facts (alpha/ICC/size) and the detector's orientation size. */
function photoSample(sample, bytes) {
  return { id: sample.id, source: sample.source, sourceSha256: sample.sourceSha256, sourceBytes: bytes.length,
    fileSize: sample.fileSize, coding: codingFlags(bytes), original: sample.original };
}

/** Boots the page for one photo and checks its hash and face prerequisite. Photos whose cases are all v1 boot
 * source-only (no detector kinds): the color lane needs no detection at all. */
async function bootPhoto(harness, sample, cases) {
  const path = sourcePathOf(sample.source);
  const bytes = readFileSync(path);
  if (!sample.sourceSha256) {
    sample.sourceSha256 = sha256(bytes);
    sample.fileSize = fileSizeOf(bytes);
    sample.original = sample.fileSize;
  } else if (sha256(bytes) !== sample.sourceSha256) fail(`${sample.id}: source sha256 differs from detect-manifest.json`);
  const kinds = cases.some((entry) => entry.photo === sample.id && entry.lane === "v2") ? KINDS : [];
  const info = await harness.boot(path, basename(path), kinds);
  const needsFace = V2_CASES.some((entry) => entry.photo === sample.id && Object.keys(entry.faceValues ?? {}).length > 0);
  if (needsFace && info.faces < 1) fail(`${sample.id}: no face for a faceValues case`);
  return bytes;
}

/** The auto color candidates of one photo (raw f64, computed once and reused across its cases). */
async function photoAuto(harness, cases, photoId) {
  if (!cases.some((entry) => entry.photo === photoId && entry.auto)) return null;
  return {
    levels: await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "levels" }),
    grayworld: await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "grayworld" }),
  };
}

/** The comparator's auto section for one case: plain numbers of exactly what buildRecipe patched in. */
function caseAuto(entry, auto, combo) {
  if (!entry.auto) return null;
  if (entry.auto === "levels") return { baseline: { ...auto.levels.levels } };
  if (entry.auto === "grayworld") return { baseline: { ...auto.grayworld.color } };
  return { baseline: { ...auto.grayworld.color, ...combo.levels } };
}

/** The auto diag record of the manifest: the candidate name, the ED-2 input and the raw diagnostics (hex bit strings). */
function autoRecord(entry, auto, combo) {
  if (!entry.auto) return null;
  if (entry.auto === "levels") return { algo: "levels", inputLongSide: AUTO_LONG_SIDE, diag: { ...auto.levels.diag } };
  if (entry.auto === "grayworld") {
    return { algo: "grayworld", inputLongSide: AUTO_LONG_SIDE,
      diag: { meanLinear: auto.grayworld.diag.meanLinear.map(f64Bits), usedFraction: f64Bits(auto.grayworld.diag.usedFraction) } };
  }
  return { algo: "combo", inputLongSide: AUTO_LONG_SIDE, diag: { ...combo.diag } };
}

/** V2 gate: the Node map of the same recipe and detection must equal the page's map bit for bit. */
async function checkMaps(harness, recipe, detection, problems) {
  const nodeMap = composeRecipeWarp(recipe, detection);
  const pageWarp = await harness.call("warpField", { recipe });
  if ((pageWarp === null) !== (nodeMap === null)) problems.push("page map presence differs from Node");
  if (pageWarp && nodeMap) {
    if (sha256(Buffer.from(pageWarp.data, "base64")) !== warpSha256(nodeMap.data)) problems.push("page map sha256 differs from Node");
    if (f32Bits(pageWarp.heightScale) !== f32Bits(nodeMap.heightScale)) problems.push("heightScale differs from Node");
    const nodeRelax = Object.fromEntries(Object.entries(nodeMap.faceRelax ?? {}).map(([face, gain]) => [face, f64Bits(gain)]));
    const pageRelax = Object.fromEntries(Object.entries(pageWarp.faceRelax ?? {}).map(([face, gain]) => [face, f64Bits(gain)]));
    if (JSON.stringify(pageRelax) !== JSON.stringify(nodeRelax)) problems.push("faceRelax differs from Node");
  }
  return nodeMap;
}

/** One case's PNG: the combo candidate measures its levels from the small render first, then Node renders the final
 * recipe, so the manifest recipe and the pixels always carry the same numbers. */
async function casePng(harness, entry, recipe) {
  let combo = null;
  if (entry.auto === "combo") {
    combo = await harness.call("comboLevels", { recipe });
    recipe.levels = { ...recipe.levels, rgb: combo.levels };
  }
  return { png: await harness.call("renderPng", { recipe }), combo };
}

/** A look case must really change pixels: the same recipe without the filter has to render differently. */
async function lookGate(harness, recipe, png, problems) {
  if (!recipe.filter.id) return;
  const withoutLook = structuredClone(recipe);
  withoutLook.filter = structuredClone(DEFAULT_RECIPE.filter);
  const plain = await harness.call("renderPng", { recipe: withoutLook });
  if (plain.png === png.png) problems.push("the look render equals the no-filter render");
}

/** The V2 warp section: the TypeScript f32 file plus golden_dump's Rust f32 — the two real maps must agree bit for bit
 * on data, heightScale and faceRelax; a refusal or any mismatch fails the case. */
async function warpSection(entry, recipe, nodeMap, outDir) {
  const relax = (map) => Object.fromEntries(Object.entries(map.faceRelax ?? {}).map(([face, gain]) => [face, f64Bits(gain)]));
  const rust = runGoldenDump(recipe, join(DETECT_DIR, `${entry.photo}.detect.bin`));
  if (rust.code !== 0 || !rust.map) fail(`${entry.id}: golden_dump refused (${rust.code})`);
  const problems = [];
  if (warpSha256(rust.map.data) !== warpSha256(nodeMap.data)) problems.push("the Rust map differs from the TypeScript map");
  if (f32Bits(rust.map.heightScale) !== f32Bits(nodeMap.heightScale)) problems.push("the Rust heightScale differs from TypeScript");
  if (JSON.stringify(relax(rust.map)) !== JSON.stringify(relax(nodeMap))) problems.push("the Rust faceRelax differs from TypeScript");
  if (problems.length) fail(`${entry.id}: ${problems.join("; ")}`);
  await writeWarp(join(outDir, `${entry.id}.warp.ts.f32`), nodeMap.data);
  await writeWarp(join(outDir, `${entry.id}.warp.rust.f32`), rust.map.data);
  return { path: `${entry.id}.warp.ts.f32`, sha256: warpSha256(nodeMap.data), width: nodeMap.width, height: nodeMap.height,
    heightScale: f32Bits(nodeMap.heightScale), faceRelax: relax(nodeMap),
    rust: { path: `${entry.id}.warp.rust.f32`, sha256: warpSha256(rust.map.data), heightScale: f32Bits(rust.map.heightScale) } };
}

/** Packs one case end to end and returns its manifest sample (the comparator's case list entry). */
async function packCase(harness, entry, sample, auto, look, outDir) {
  const { recipe, detection } = buildRecipe(entry, auto, look.rgbaBase64);
  const problems = [];
  const nodeMap = detection ? await checkMaps(harness, recipe, detection, problems) : null;
  const { png, combo } = await casePng(harness, entry, recipe);
  if (nodeMap && png.height !== Math.round(sample.original.height * nodeMap.heightScale)) {
    problems.push(`render height ${png.height} is not round(sourceHeight * heightScale)`);
  }
  await lookGate(harness, recipe, png, problems);
  const pngBytes = Buffer.from(png.png, "base64");
  writeFileSync(join(outDir, `${entry.id}.render.png`), pngBytes);
  const manifestRecipe = JSON.parse(JSON.stringify(recipe));
  if (entry.filter) manifestRecipe.filter = { id: entry.filter.id, strength: entry.filter.strength,
    lut: { path: `lut/${LOOK_ID}.rgba8.bin`, sha256: look.sha256 } };
  const record = { id: entry.id, lane: entry.lane, photo: entry.photo, recipe: manifestRecipe,
    baselineSha256: sha256(pngBytes), render: { bytes: pngBytes.length, sha256: sha256(pngBytes), width: png.width, height: png.height },
    auto: { ...(caseAuto(entry, auto, combo) ?? {}), ...(autoRecord(entry, auto, combo) ?? {}) }, warp: null };
  if (nodeMap) record.warp = await warpSection(entry, recipe, nodeMap, outDir);
  const label = problems.length ? "FAIL" : "ok  ";
  console.log(`${label} ${entry.id} (${png.width}x${png.height})`);
  for (const problem of problems) console.log(`     ${problem}`);
  if (problems.length) throw new Error(`${entry.id}: ${problems.join("; ")}`);
  return record;
}

/** Writes the synthetic look LUT once and returns its manifest entry plus the recipe-ready base64. */
function writeLook(outDir) {
  const rgba = syntheticLookRgba();
  writeFileSync(join(outDir, "lut", `${LOOK_ID}.rgba8.bin`), rgba);
  const entry = { id: LOOK_ID, size: 64,
    formula: "out = 0.8*own + 0.2*previous axis, previous(r)=b previous(g)=r previous(b)=g, cube order b,g,r; r innermost",
    bin: { path: `lut/${LOOK_ID}.rgba8.bin`, bytes: rgba.length, sha256: sha256(rgba) } };
  return { entry,
    sha256: sha256(rgba), rgbaBase64: encodeFilter(rgba) };
}

/** Boots every used photo once, then packs its cases; a case failure aborts the run (never skip). */
async function packAll(harness, cases, samplesById, outDir, look) {
  const photos = [];
  const samples = [];
  for (const photoId of [...new Set(cases.map((entry) => entry.photo))]) {
    const sample = samplesById.get(photoId);
    const bytes = await bootPhoto(harness, sample, cases);
    photos.push(photoSample(sample, bytes));
    const auto = await photoAuto(harness, cases, photoId);
    for (const entry of cases.filter((one) => one.photo === photoId)) {
      samples.push(await packCase(harness, entry, sample, auto, look, outDir));
    }
  }
  const blocked = harness.external.filter((url) => !KNOWN_ABORTED_HOSTS.has(new URL(url).hostname));
  if (blocked.length) fail(`external requests recorded: ${blocked.join(", ")}`);
  return { looks: [look.entry], photos, samples };
}

/** The manifest header: formats, conventions and the pending-look note. */
function manifestHeader() {
  return {
    generator: "scripts/retouch-golden/packRender.mjs",
    casesIn: ["scripts/retouch-golden/renderCasesV1.mjs", "scripts/retouch-golden/renderCasesV2.mjs"],
    sourceDetect: "tests/fixtures/retouch-golden/detect-manifest.json",
    pngFormat: "canvas toDataURL PNG (RGBA, no ICC, sRGB) at the renderer's full outputHeight; V2 verifies the grown output",
    warpFormat: "warpFile.mjs: little endian f32, top row first, (x, y) per cell; heightScale and faceRelax as hex bit strings",
    autoColor: "measurement record t12 levelsFrom/grayWorldFrom, input long edge 512 (ED-2); values are the engine's raw f64",
    numbers: "real values are plain JSON numbers (shortest decimal, exact round trip); where the decimal would print the banned digit run the value is { f64: hex bits } and decoded at runtime; heightScale/faceRelax/diag reals are hex bit strings",
    realLook: "look assets wait for Q/E1; RGTEST1 is the synthetic non-identity axis mix in looks[0], not an approved look",
    extraSources: "chart24 is the measurement record's 24-patch chart (sRGB-tagged control, no generation call); A3/B3 are reused generated results — sources stay out of the repo, photos[] records path and sha256",
  };
}

/** Serializes the manifest (reversible numbers applied) and writes it, or in --check mode compares bytes and exits. */
function finish(manifest, manifestPath, check) {
  const text = `${JSON.stringify({ ...manifest, format: FORMAT, header: manifestHeader() }, (key, value) => reversible(value), null, 1)}\n`;
  if (BANNED.test(text)) fail("the manifest text still prints the banned digit run");
  mkdirSync(dirname(manifestPath), { recursive: true });
  if (check) {
    const same = Buffer.compare(readFileSync(manifestPath), Buffer.from(text)) === 0;
    console.log(same ? "check: manifest is byte-identical" : "check: manifest differs from the file on disk");
    return process.exit(same ? 0 : 1);
  }
  writeFileSync(manifestPath, text);
  console.log(`wrote ${manifest.samples.length} cases to the out dir and ${manifestPath}`);
}

async function main() {
  const { outDir, manifestPath, check, cases, samplesById } = loadCases();
  mkdirSync(join(outDir, "lut"), { recursive: true });
  const look = writeLook(outDir);
  const harness = await createRenderHarness();
  let manifest;
  try {
    manifest = await packAll(harness, cases, samplesById, outDir, look);
  } finally {
    await harness.close();
  }
  finish(manifest, manifestPath, check);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
