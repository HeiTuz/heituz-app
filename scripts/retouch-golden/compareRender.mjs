// Compares two golden renders per lane sample (canonical design 6.9 render row, engine plan heituz-mobile-m1-engine-plan-20261126.md
// 6.3/6.4): the baseline PNG and the candidate PNG of one sample (for example the harness render against the simulator's
// Skia render) are decoded, checked for size, colour space and channel count, and compared per pixel with CIEDE2000.
// The canonical "크기" criterion (design 6.9 line 687 "저장 파일의 크기·색 공간", plan 6.4 "크기·색 공간 태그 같음") is the
// saved file's byte size, so byte equality gates only saved-file samples (--saved-files or manifest savedFile: true);
// the same pixel dimensions on both sides are the comparator's own precondition for a per-pixel DeltaE00 comparison.
// Colour space: sharp reads every RGB profile's space as "srgb", so the embedded ICC profile's sha256 (PNG iCCP, JPEG
// APP2, renderProfile.mjs) is compared along with format, space and profile presence.
// Alpha: the engine output is straight RGBA (ui/src/lib/retouch/png.ts, renderer.ts keeps alpha: true) and neither
// document states an alpha criterion, so the comparator keeps the alpha channel instead of stripping it and fails on
// any alpha difference.
// Pass criteria (plan 6.4): mean DeltaE00 <= 0.5 and max DeltaE00 <= 2 (maxMetric "p999" records the pending user
// decision on the 99.9th percentile), auto colour slider values must differ by <= 0.095 each (ED-2). Missing or
// undecodable inputs fail, never skip. The JSON report goes to stdout and, with --report, to a file; the same inputs
// produce byte-identical output.
// Run: scripts/isolated.sh node --import tsx scripts/retouch-golden/compareRender.mjs --candidate <dir> [--baseline <dir>] [--manifest PATH] [--report PATH] [--saved-files]
// Exit 0 when everything passes, 1 on any difference, 2 on a usage error.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { deltaE00Srgb } from "./ciede2000.mjs";
import { sha256 } from "./detectBin.mjs";
import { profileSha256 } from "./renderProfile.mjs";
import { parseRenderManifest } from "./renderNumbers.mjs";
import { deltaEok, srgb8ToOklab } from "./oklab.mjs";
import { ssimL } from "./ssim.mjs";

export const FORMAT = "imggen2.retouchGolden.renderCompare.v1";
export const RENDER_MANIFEST_FORMAT = "imggen2.retouchGolden.render.v1";
export const THRESHOLDS = { meanDeltaE: 0.5, maxDeltaE: 2, autoValueMaxDiff: 0.095 };
const RENDER_DIR = fileURLToPath(new URL("../../output/retouch-golden/render", import.meta.url));

const round6 = (value) => (Number.isFinite(value) ? Number(value.toFixed(6)) : value);
const missingFile = (error) => error?.code === "ENOENT";

/** Decodes one render into { pixels, width, height, channels, depth, colorSpace }; no colourspace coercion, no alpha strip. */
async function decodeRender(source) {
  const image = sharp(source);
  const [raw, metadata] = await Promise.all([image.clone().raw().toBuffer({ resolveWithObject: true }), image.clone().metadata()]);
  return {
    pixels: raw.data, width: raw.info.width, height: raw.info.height, channels: raw.info.channels, depth: metadata.depth,
    colorSpace: { format: metadata.format, space: metadata.space, hasProfile: metadata.hasProfile ?? false, profileSha256: profileSha256(source) },
  };
}

const colorSpaceTag = (colorSpace) => `${colorSpace.format}/${colorSpace.space}${colorSpace.hasProfile ? "+icc" : ""}`;

/** Reported file facts. The colour space tag gates on every sample, the byte size only for saved-file samples (plan 6.4). */
function fileSection(base, cand, fail, savedFile) {
  const sizeEqual = base.bytes.length === cand.bytes.length;
  const tagEqual = base.colorSpace.format === cand.colorSpace.format && base.colorSpace.space === cand.colorSpace.space && base.colorSpace.hasProfile === cand.colorSpace.hasProfile && base.colorSpace.profileSha256 === cand.colorSpace.profileSha256;
  if (!tagEqual) fail(`color space tag differs (${colorSpaceTag(base.colorSpace)}, profile ${base.colorSpace.profileSha256 ?? "none"} vs ${colorSpaceTag(cand.colorSpace)}, profile ${cand.colorSpace.profileSha256 ?? "none"})`);
  if (savedFile && !sizeEqual) fail(`saved file size differs (${base.bytes.length} vs ${cand.bytes.length} bytes)`);
  return { baselineBytes: base.bytes.length, candidateBytes: cand.bytes.length, sizeEqual, colorSpaceEqual: tagEqual, colorSpace: { baseline: base.colorSpace, candidate: cand.colorSpace } };
}

/** Per-pixel DeltaE00 statistics. p999 is the nearest-rank 99.9th percentile, recorded because gating on it is a pending user approval. */
function pixelStats(base, cand) {
  const n = base.width * base.height, stride = base.channels;
  const deltas = new Float64Array(n), okDeltas = new Float64Array(n), lBase = new Float64Array(n), lCand = new Float64Array(n);
  let okTotal = 0, total = 0, different = 0, max = 0, maxIndex = 0, alphaDifferent = 0;
  for (let p = 0; p < n; p += 1) {
    const i = p * stride, delta = deltaE00Srgb(base.pixels, cand.pixels, i);
    deltas[p] = delta;
    const labBase = srgb8ToOklab(base.pixels[i], base.pixels[i + 1], base.pixels[i + 2]), labCand = srgb8ToOklab(cand.pixels[i], cand.pixels[i + 1], cand.pixels[i + 2]);
    okDeltas[p] = deltaEok(labBase, labCand);
    okTotal += okDeltas[p];
    lBase[p] = labBase[0];
    lCand[p] = labCand[0];
    total += delta;
    if (delta > 0) different += 1;
    if (delta > max) { max = delta; maxIndex = p; }
    if (stride === 4 && base.pixels[i + 3] !== cand.pixels[i + 3]) alphaDifferent += 1;
  }
  deltas.sort();
  const quantile = (q) => deltas[Math.min(n - 1, Math.floor(q * n))];
  okDeltas.sort();
  const ssim = ssimL(lBase, lCand, base.width, base.height); // report only: null when the image is smaller than the 11x11 window
  return {
    okMean: round6(okTotal / n), okP999: round6(okDeltas[Math.min(n - 1, Math.floor(0.999 * n))]), okMax: round6(okDeltas[n - 1]),
    ssim: ssim ? round6(ssim.mean) : null, ssimMin: ssim ? round6(ssim.min) : null,
    differentPixels: different, meanDeltaE: round6(total / n), maxDeltaE: round6(max),
    maxPixel: { x: maxIndex % base.width, y: Math.floor(maxIndex / base.width) },
    p50DeltaE: round6(quantile(0.5)), p99DeltaE: round6(quantile(0.99)), p999DeltaE: round6(quantile(0.999)),
    alphaDifferentPixels: stride === 4 ? alphaDifferent : null,
  };
}

/** Auto colour values (ED-2): every slider on the key union must be finite and differ by <= 0.095. */
function autoSection(base, cand, fail) {
  if (base === null && cand === null) return null;
  if (base === null || cand === null) { fail("auto values are missing on one side"); return { provided: true, complete: false, keys: [], values: {}, maxDiff: null }; }
  const keys = [...new Set([...Object.keys(base), ...Object.keys(cand)])].sort();
  const values = {};
  let complete = true, maxDiff = 0;
  for (const key of keys) {
    const a = base[key], b = cand[key];
    if (!Number.isFinite(a) || !Number.isFinite(b)) { fail(`auto value ${key} is missing or not a finite number`); complete = false; continue; }
    const diff = Math.abs(a - b);
    values[key] = round6(diff);
    maxDiff = Math.max(maxDiff, diff);
    if (diff > THRESHOLDS.autoValueMaxDiff) { fail(`auto value ${key} differs by ${round6(diff)} (limit ${THRESHOLDS.autoValueMaxDiff})`); complete = false; }
  }
  return { provided: true, complete, keys, values, maxDiff: round6(maxDiff) };
}

/**
 * One sample report. autoBase/autoCand are the auto colour slider values ({temperature, tint, ...}); maxMetric picks the
 * pending p99.9 gate ("p999") or the plan's max gate ("max", default); savedFile turns on the byte-size equality gate.
 */
export async function compareSample(id, baseBytes, candBytes, { autoBase = null, autoCand = null, savedFile = false, maxMetric = "max" } = {}) {
  if (maxMetric !== "max" && maxMetric !== "p999") throw new Error(`unknown maxMetric ${maxMetric}`);
  const report = { id, ok: true, thresholds: THRESHOLDS, maxMetric, savedFile, baselineSha256: sha256(baseBytes), candidateSha256: sha256(candBytes), pixels: null, autoValues: null, file: null, reasons: [] };
  const fail = (reason) => { report.reasons.push(reason); report.ok = false; };
  let base = null, cand = null;
  try { base = await decodeRender(baseBytes); } catch (error) { fail(`baseline decode failed (${error.message})`); }
  try { cand = await decodeRender(candBytes); } catch (error) { fail(`candidate decode failed (${error.message})`); }
  if (base && cand) {
    report.file = fileSection({ ...base, bytes: baseBytes }, { ...cand, bytes: candBytes }, fail, savedFile);
    if (base.width !== cand.width || base.height !== cand.height) fail(`size ${base.width}x${base.height} vs ${cand.width}x${cand.height}`);
    else if (base.channels !== cand.channels || (base.channels !== 3 && base.channels !== 4)) fail(`channel count differs or is not RGB(A) (${base.channels} vs ${cand.channels})`);
    else {
      report.pixels = pixelStats(base, cand);
      const limit = maxMetric === "p999" ? report.pixels.p999DeltaE : report.pixels.maxDeltaE;
      if (report.pixels.meanDeltaE > THRESHOLDS.meanDeltaE) fail(`mean DeltaE00 ${report.pixels.meanDeltaE} exceeds ${THRESHOLDS.meanDeltaE}`);
      if (limit > THRESHOLDS.maxDeltaE) fail(`max (${maxMetric}) DeltaE00 ${limit} exceeds ${THRESHOLDS.maxDeltaE}`);
      if (report.pixels.alphaDifferentPixels) fail(`alpha differs on ${report.pixels.alphaDifferentPixels} pixels`);
    }
  }
  report.autoValues = autoSection(autoBase, autoCand, fail);
  return report;
}

/** Reads the render manifest; a missing manifest is not an error (the candidate file list is the sample list then). */
function readManifest(manifestPath, fail) {
  if (!manifestPath) return null;
  try {
    const manifest = parseRenderManifest(readFileSync(manifestPath, "utf8"));
    const formats = [RENDER_MANIFEST_FORMAT, "imggen2.retouchGolden.skin.v1", "imggen2.retouchGolden.recipe.v1"];
    if (manifest.format !== undefined && !formats.includes(manifest.format)) fail(`unsupported render manifest format ${manifest.format}`);
    if (!Array.isArray(manifest.samples)) { fail(`manifest ${manifestPath} lists no samples`); return null; }
    return manifest;
  } catch (error) {
    if (!missingFile(error)) throw error;
    fail(`manifest ${manifestPath} is not readable`);
    return null;
  }
}

/** Reads one side's <id>.render.png, converting a missing file into a failed sample (never skip) and checking the manifest sha256. */
function readRender(dir, id, side, expectedSha256) {
  try {
    const bytes = readFileSync(resolve(dir, `${id}.render.png`));
    const actual = sha256(bytes);
    if (expectedSha256 && actual !== expectedSha256) return { error: `sha256 ${actual} does not match the manifest's ${expectedSha256}` };
    return { bytes };
  } catch (error) {
    if (!missingFile(error)) throw error;
    return { error: "render is missing" };
  }
}

// 앱이 실제로 적용한 값만 읽는다. 기준값과 후보값은 서로 다른 파일에서 온다.
function readAppliedValues(dir, sample) {
  const actual = JSON.parse(readFileSync(resolve(dir, sample.id + ".auto.json"), "utf8"));
  if (actual.id !== sample.id || actual.photo !== sample.photo) throw new Error("자동 색감 사례가 다릅니다");
  const applied = { ...actual.applied?.color, ...actual.applied?.levelsRgb };
  return Object.fromEntries(Object.keys(sample.auto.baseline).map(key => [key, applied[key]]));
}

async function compareRenderPair(baselineDir, candidateDir, id, sample, savedFiles, probe) {
  const base = readRender(baselineDir, id, "baseline", sample.baselineSha256);
  const cand = readRender(candidateDir, id, "candidate", sample.candidateSha256);
  if (base.error || cand.error) {
    return { id, ok: false, reasons: [base.error && `baseline ${base.error}`, cand.error && `candidate ${cand.error}`].filter(Boolean) };
  }
  let autoCand = sample.auto?.candidate ?? null;
  if (probe === "auto") {
    try {
      autoCand = readAppliedValues(candidateDir, sample);
    } catch (error) {
      return { id, ok: false, reasons: [String(error)] };
    }
  }
  return compareSample(id, base.bytes, cand.bytes, {
    autoBase: sample.auto?.baseline ?? null,
    autoCand,
    savedFile: sample.savedFile === true || savedFiles,
  });
}

/**
 * The full directory report. The sample list comes from the manifest (format imggen2.retouchGolden.render.v1) or, without
 * one, from the candidate directory's .render.png files. A missing baseline file fails, an extra candidate file fails.
 */
export async function compareDirectories({ baselineDir = RENDER_DIR, candidateDir = null, manifestPath = null, savedFiles = false, probe = null } = {}) {
  const report = { format: FORMAT, ok: true, thresholds: THRESHOLDS, baseline: baselineDir, candidate: candidateDir, samples: [], reasons: [] };
  const fail = (reason) => { report.reasons.push(reason); report.ok = false; };
  const manifest = readManifest(manifestPath, fail);
  if (probe) {
    if (!manifest || !["auto", "color", "warp"].includes(probe)) {
      fail("하네스 비교에는 매니페스트와 auto, color, warp 중 하나가 필요합니다");
      return report;
    }
    manifest.samples = manifest.samples.filter(sample => probe === "warp" ? sample.lane === "v2"
      : sample.lane === "v1" && Boolean(sample.auto?.baseline) === (probe === "auto"));
  }
  const candidateFiles = candidateDir === null ? null : listCandidateFiles(candidateDir, fail);
  const ids = manifest ? manifest.samples.map((sample) => sample.id) : (candidateFiles ?? []).map((name) => name.replace(/\.render\.png$/, ""));
  if (!ids.length) fail("the sample list is empty");
  for (const name of candidateFiles ?? []) {
    const id = name.replace(/\.render\.png$/, "");
    if (manifest && !ids.includes(id)) fail(`candidate has an extra .render.png that the manifest does not list: ${id}`);
  }
  for (const id of ids) {
    const sample = manifest?.samples.find((entry) => entry.id === id) ?? {};
    const entry = await compareRenderPair(baselineDir, candidateDir, id, sample, savedFiles, probe);
    report.samples.push(entry);
    if (!entry.ok) fail(`${id}: ${entry.reasons.join("; ")}`);
  }
  return report;
}

/** The candidate directory's .render.png list; a missing dir fails (never skip). */
function listCandidateFiles(candidateDir, fail) {
  try {
    return readdirSync(candidateDir).filter((name) => name.endsWith(".render.png"));
  } catch (error) {
    if (!missingFile(error)) throw error;
    fail(`candidate dir ${candidateDir} is not readable`);
    return null;
  }
}

const argument = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const candidateArg = argument("--candidate");
  if (!candidateArg) {
    console.error("usage: scripts/isolated.sh node --import tsx scripts/retouch-golden/compareRender.mjs --candidate <dir> [--baseline <dir>] [--manifest PATH] [--report PATH] [--saved-files]");
    process.exit(2);
  }
  const report = await compareDirectories({
    candidateDir: resolve(candidateArg),
    baselineDir: resolve(argument("--baseline") ?? RENDER_DIR),
    manifestPath: argument("--manifest") ? resolve(argument("--manifest")) : null,
    savedFiles: process.argv.includes("--saved-files"),
    probe: argument("--probe"),
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (argument("--report")) writeFileSync(resolve(argument("--report")), json);
  process.stdout.write(json);
  process.exit(report.ok ? 0 : 1);
}
