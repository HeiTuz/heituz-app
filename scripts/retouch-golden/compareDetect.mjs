// Compares golden .detect.bin detections: the repo baseline (the G3 packer's output/retouch-golden/detect) against a
// candidate directory (for example the phone detector's dumps of the same G3 samples, plan
// heituz-mobile-m1-engine-plan-20261126.md 6.3, 6.4, 8.2 D1).
// Run: scripts/isolated.sh node --import tsx scripts/retouch-golden/compareDetect.mjs --candidate <dir>
//   [--baseline <dir>] [--manifest PATH] [--candidate-manifest PATH] [--report PATH] [--no-ts-diagnostic]
// The sample list and the model hashes come from the manifest (default tests/fixtures/retouch-golden/detect-manifest.json);
// every sample must exist in both directories (missing files fail, never skip) and extra candidate .detect.bin ids fail.
// Strict pass criteria (plan 6.4): requested kinds, face and pose counts and the left-to-right face order must match; the
// mean landmark error of a face divided by its face width (landmarks 234 to 454) must be <= 0.01; every global and crop
// segmentation must agree on >= 0.98 of the 6-class argmax pixels and on >= 0.97 of the person-class (hair, body skin, face
// skin, clothes) union IoU. The EXIF-applied original size and the input size are reported in their own metadata section and
// a difference fails. A passing candidate must provide matching model hashes in a manifest
// (default detect-manifest.json inside the candidate dir). Pose mean distance uses the same face-width threshold: with several
// faces the smallest positive baseline face width is the reference (no face-pose correspondence is established), and poses
// without any positive baseline face width fail as indeterminate instead of passing. The TypeScript warp
// recomputed from both detections with one fixed recipe is a diagnostic only (plan 6.4) and never gates.
// The JSON report goes to stdout and, with --report, to a file; the same inputs produce byte-identical output.
// Exit 0 when everything passes, 1 on any difference, 2 on a usage error.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_BODY, bodyBoundaries } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace } from "../../ui/src/lib/retouch/faceKeys.ts";
import { sortFacesLeftToRight } from "../../ui/src/lib/retouch/face/order.ts";
import { composeWarp } from "../../ui/src/lib/retouch/warpMap.ts";
import { DETECT_DIR, decodeDetection, sha256 } from "./detectBin.mjs";
import { faceWidth, finiteIssues, landmarkError, maskStats, poseMetrics } from "./detectMetrics.mjs";

export const FORMAT = "imggen2.retouchGolden.detectCompare.v1";
export const THRESHOLDS = { landmarkMeanError: 0.01, argmaxMatchRate: 0.98, personIoU: 0.97 };
export const DEFAULT_MANIFEST = fileURLToPath(new URL("../../tests/fixtures/retouch-golden/detect-manifest.json", import.meta.url));

const round6 = (value) => (Number.isFinite(value) ? Number(value.toFixed(6)) : value);
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const missingFile = (error) => error?.code === "ENOENT";

/** Face section: counts, the left-to-right order contract (face/order.ts) and the landmark criterion. */
function facesSection(base, cand, fail, countsEqual, cleanFaces) {
  const section = { baselineCount: base.faces?.length ?? 0, candidateCount: cand.faces?.length ?? 0, orderOk: null, maxMeanErrorRelFaceWidth: null, perFace: [] };
  if (!countsEqual) fail(`face count differs (${section.baselineCount} vs ${section.candidateCount})`);
  if (countsEqual && base.faces) {
    section.orderOk = [base, cand].every((result) => sortFacesLeftToRight(result.faces).every((face, index) => face === result.faces[index]));
    if (!section.orderOk) fail("faces are not sorted left to right");
  }
  if (countsEqual && cleanFaces && base.faces?.length) {
    let worst = 0;
    base.faces.forEach((baseFace, index) => {
      const width = faceWidth(baseFace);
      if (!(width > 0)) { fail(`face ${index} has no positive face width`); return; }
      const relative = landmarkError(baseFace, cand.faces[index]).mean / width;
      worst = Math.max(worst, relative);
      const image = base.original;
      const pixelError = landmarkError(baseFace, cand.faces[index], image.width, image.height);
      const pixelWidth = faceWidth(baseFace, image.width, image.height);
      section.perFace.push({ index, meanErrorRelFaceWidth: round6(relative), pixelMeanErrorRelFaceWidth: round6(pixelError.mean / pixelWidth) });
      if (relative > THRESHOLDS.landmarkMeanError) fail(`face ${index} mean landmark error ${round6(relative)} of the face width exceeds ${THRESHOLDS.landmarkMeanError}`);
    });
    section.maxMeanErrorRelFaceWidth = round6(worst);
  }
  return section;
}

/** 실제 얼굴 폭이 있는 표본에서 포즈 좌표에도 같은 기준을 적용한다. 검출 인코딩은 얼굴과 포즈를 연결하지 않고 앱의
 *  얼굴-포즈 연결(facePoseFit.ts)에는 프로덕션 호출처가 없으므로(engine plan 3.2) 얼굴이 여러 개면 대응이 확실치 않다:
 *  모든 얼굴 폭 중 가장 작은 폭이 어떤 대응에도 맞는 상한이 되어 틀린 합격을 막는다. 포즈가 있는데 기준 얼굴 폭이
 *  하나도 없으면 조용히 통과하지 않고 판정 불가로 실패한다. */
function posesSection(base, cand, fail, countsEqual, cleanPoses) {
  const section = { baselineCount: base.poses?.length ?? 0, candidateCount: cand.poses?.length ?? 0, referenceFaceWidth: null, referenceBasis: null };
  if (!countsEqual) fail(`pose count differs (${section.baselineCount} vs ${section.candidateCount})`);
  if (countsEqual && cleanPoses && base.poses?.length && cand.poses?.length) {
    const widths = (base.faces ?? []).map((face) => faceWidth(face)).filter((width) => Number.isFinite(width) && width > 0);
    let referenceFaceWidth = null, referenceBasis = null;
    if (widths.length === 1) { referenceFaceWidth = widths[0]; referenceBasis = "the only positive face width"; }
    else if (widths.length > 1) {
      referenceFaceWidth = Math.min(...widths);
      referenceBasis = `the smallest of ${widths.length} positive face widths (no established face-pose correspondence)`;
    } else fail(`pose landmark error is indeterminate: ${section.baselineCount} poses exist but no positive baseline face width (${base.faces?.length ?? 0} faces)`);
    const metrics = poseMetrics(base.poses, cand.poses, referenceFaceWidth);
    if (metrics.meanErrorRelFaceWidth !== null && metrics.meanErrorRelFaceWidth > THRESHOLDS.landmarkMeanError) {
      fail(`pose mean landmark error ${round6(metrics.meanErrorRelFaceWidth)} of the face width (${referenceBasis}) exceeds ${THRESHOLDS.landmarkMeanError}`);
    }
    section.referenceFaceWidth = round6(referenceFaceWidth);
    section.referenceBasis = referenceBasis;
    section.meanError = round6(metrics.meanError);
    section.meanErrorRelFaceWidth = round6(metrics.meanErrorRelFaceWidth);
    section.maxVisibilityDiff = round6(metrics.maxVisibilityDiff);
    section.visibilityPresenceMismatch = metrics.visibilityPresenceMismatch;
  }
  return section;
}

/** Segmentation section: global mask and per-face crops, paired by faceIndex (the encoding's only crop identity). */
function segmentationSection(base, cand, fail, countsEqual, cleanMasks) {
  const section = { global: null, crops: [] };
  if (base.segmentation && cand.segmentation) {
    const sizeDiffers = base.segmentation.width !== cand.segmentation.width || base.segmentation.height !== cand.segmentation.height;
    if (sizeDiffers) fail(`global mask size differs (${base.segmentation.width}x${base.segmentation.height} vs ${cand.segmentation.width}x${cand.segmentation.height})`);
    else if (cleanMasks) {
      const stats = maskStats(base.segmentation, cand.segmentation);
      section.global = { argmaxMatchRate: round6(stats.argmaxMatchRate), personIoU: round6(stats.personIoU) };
      if (stats.argmaxMatchRate < THRESHOLDS.argmaxMatchRate) fail(`global mask argmax match rate ${round6(stats.argmaxMatchRate)} is below ${THRESHOLDS.argmaxMatchRate}`);
      if (stats.personIoU < THRESHOLDS.personIoU) fail(`global mask person IoU ${round6(stats.personIoU)} is below ${THRESHOLDS.personIoU}`);
    }
  }
  const baseCrops = base.faceSegmentations ?? [], candCrops = cand.faceSegmentations ?? [];
  if (baseCrops.length !== candCrops.length) fail(`face segmentation crop count differs (${baseCrops.length} vs ${candCrops.length})`);
  if (new Set(candCrops.map((crop) => crop.faceIndex)).size !== candCrops.length) fail("candidate crops have a duplicate faceIndex");
  const baseByFace = new Map(baseCrops.map((crop) => [crop.faceIndex, crop]));
  for (const crop of candCrops) {
    const baseCrop = baseByFace.get(crop.faceIndex);
    if (!baseCrop) { fail(`candidate crop faceIndex ${crop.faceIndex} has no baseline counterpart`); continue; }
    if (countsEqual && base.faces && (crop.faceIndex >= base.faces.length || baseCrop.faceIndex >= base.faces.length)) {
      fail(`crop faceIndex ${crop.faceIndex} points past the face count`);
      continue;
    }
    const sizeDiffers = baseCrop.masks.width !== crop.masks.width || baseCrop.masks.height !== crop.masks.height;
    if (sizeDiffers) { fail(`crop ${crop.faceIndex} mask size differs`); continue; }
    if (!cleanMasks) continue;
    const stats = maskStats(baseCrop.masks, crop.masks);
    const rectMaxDiff = Math.max(...["left", "top", "width", "height"].map((key) => Math.abs(baseCrop.crop[key] - crop.crop[key])));
    section.crops.push({ faceIndex: crop.faceIndex, argmaxMatchRate: round6(stats.argmaxMatchRate), personIoU: round6(stats.personIoU), rectMaxDiff: round6(rectMaxDiff) });
    if (stats.argmaxMatchRate < THRESHOLDS.argmaxMatchRate) fail(`crop ${crop.faceIndex} argmax match rate ${round6(stats.argmaxMatchRate)} is below ${THRESHOLDS.argmaxMatchRate}`);
    if (stats.personIoU < THRESHOLDS.personIoU) fail(`crop ${crop.faceIndex} person IoU ${round6(stats.personIoU)} is below ${THRESHOLDS.personIoU}`);
  }
  return section;
}

/** Metadata section: the EXIF-applied original size and the input size, compared separately from the landmark criteria. */
function metadataSection(base, cand, fail) {
  const size = (value) => `${value.width}x${value.height}`;
  const compare = (name, baseValue, candValue) => {
    const ok = baseValue.width === candValue.width && baseValue.height === candValue.height;
    if (!ok) fail(`${name} size differs (${size(baseValue)} vs ${size(candValue)})${name === "original" ? ": check the EXIF orientation handling" : ""}`);
    return { baseline: baseValue, candidate: candValue, ok };
  };
  return { original: compare("original", base.original, cand.original), input: compare("input", base.input, cand.input) };
}

/** One baseline/candidate pair, synchronously; mapDifference (the TypeScript diagnostic) is added by compareDirectories. */
export function compareSample(id, baseBytes, candBytes) {
  return compareDecodedSample(id, decodeDetection(baseBytes, `baseline:${id}`), decodeDetection(candBytes, `candidate:${id}`), baseBytes, candBytes);
}

function compareDecodedSample(id, base, cand, baseBytes, candBytes) {
  const report = { id, ok: true, baselineSha256: sha256(baseBytes), candidateSha256: sha256(candBytes), kinds: { baseline: base.kinds, candidate: cand.kinds }, reasons: [] };
  const fail = (reason) => { report.reasons.push(reason); report.ok = false; };
  if (!sameList(base.kinds, cand.kinds)) fail(`requested kinds differ (${base.kinds.join("+")} vs ${cand.kinds.join("+")})`);
  const baseIssues = finiteIssues(base), candIssues = finiteIssues(cand);
  for (const issue of baseIssues.list) fail(`baseline ${issue}`);
  for (const issue of candIssues.list) fail(`candidate ${issue}`);
  const faceCountsEqual = (base.faces?.length ?? 0) === (cand.faces?.length ?? 0);
  const poseCountsEqual = (base.poses?.length ?? 0) === (cand.poses?.length ?? 0);
  report.faces = facesSection(base, cand, fail, faceCountsEqual, baseIssues.cleanFaces && candIssues.cleanFaces);
  report.poses = posesSection(base, cand, fail, poseCountsEqual, baseIssues.cleanPoses && candIssues.cleanPoses);
  report.segmentation = segmentationSection(base, cand, fail, faceCountsEqual, baseIssues.cleanMasks && candIssues.cleanMasks);
  report.metadata = metadataSection(base, cand, fail);
  return report;
}

const round3 = (value) => Number(value.toFixed(3));
const DIAGNOSTIC_BODY = { torso: 1, neckLength: 1, waistLength: 1, legs: 1, height: 1 };
const DIAGNOSTIC_FACE_VALUES = { mouthWidth: 50 };

/**
 * Recomputes the TypeScript warp on both detections with one fixed recipe (the body boundaries come from the baseline pose,
 * the face edit is the F2a-style mouthWidth dose) and measures how far the maps drift. A diagnostic only (plan 6.4), never a
 * pass criterion: a candidate whose landmarks sit just inside the 1% mean error still moves the map, and that movement is
 * what this number records.
 */
export async function mapDifference(base, cand) {
  const pose = base.poses?.[0] ?? null;
  const boundaries = pose ? bodyBoundaries(pose) : null;
  const body = { ...DEFAULT_BODY, ...DIAGNOSTIC_BODY, ...(boundaries ? { neck: round3(boundaries.neck), waist: round3(boundaries.waist), feet: round3(boundaries.feet) } : {}) };
  const face = normalizeFace({ ...DEFAULT_FACE, selected: 0, values: { ...DEFAULT_FACE.values, ...DIAGNOSTIC_FACE_VALUES }, right: {}, unlinked: [] });
  const baseWarp = composeWarp(body, face, base, [], {});
  const candWarp = composeWarp(body, face, cand, [], {});
  const result = { applied: true, baselineMap: baseWarp !== null, candidateMap: candWarp !== null, differentCells: 0, maxAbsDiff: 0 };
  if (!baseWarp || !candWarp) return result;
  if (baseWarp.data.length !== candWarp.data.length || baseWarp.width !== candWarp.width || baseWarp.height !== candWarp.height) {
    return { ...result, differentCells: null, maxAbsDiff: null, sizeDifference: true };
  }
  let differentCells = 0, maxAbsDiff = 0;
  for (let i = 0; i < baseWarp.data.length; i += 1) {
    const diff = Math.abs(baseWarp.data[i] - candWarp.data[i]);
    if (diff > 0) differentCells += 1;
    if (diff > maxAbsDiff) maxAbsDiff = diff;
  }
  return { ...result, differentCells, maxAbsDiff: round6(maxAbsDiff) };
}

/** Model hashes from the baseline manifest against the candidate manifest; not provided when the candidate dir has none. */
function modelComparison(manifest, candidateManifestPath) {
  let provided = false, candidateModels = [];
  try {
    candidateModels = JSON.parse(readFileSync(candidateManifestPath, "utf8")).header?.models ?? [];
    provided = true;
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  const items = (manifest.header?.models ?? []).map((model) => {
    const candidate = candidateModels.find((entry) => entry.path === model.path) ?? null;
    return { path: model.path, baselineSha256: model.sha256, candidateSha256: candidate?.sha256 ?? null, match: provided ? candidate !== null && candidate.sha256 === model.sha256 : null };
  });
  return { provided, manifestPath: provided ? candidateManifestPath : null, items };
}

/** Reads one side's .detect.bin, converting a missing file into a failed sample (the runner reports it, never skips). */
function readBin(dir, id) {
  try {
    return { bytes: readFileSync(`${dir}/${id}.detect.bin`) };
  } catch (error) {
    if (!missingFile(error)) throw error;
    return { error: "file is missing" };
  }
}

/**
 * The full report. Sample list from the manifest, extra candidate bins fail, model hashes per modelComparison, and the
 * TypeScript map diagnostic added per sample when enabled.
 */
export async function compareDirectories({ baselineDir = DETECT_DIR, candidateDir = null, manifestPath = DEFAULT_MANIFEST, candidateManifestPath = null, tsDiagnostic = true } = {}) {
  const report = { format: FORMAT, ok: true, thresholds: THRESHOLDS, baseline: baselineDir, candidate: candidateDir, tsDiagnostic, models: null, samples: [], reasons: [] };
  const fail = (reason) => { report.reasons.push(reason); report.ok = false; };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(`manifest ${manifestPath} is not readable (${error.message})`);
    return report;
  }
  const ids = (manifest.samples ?? []).map((sample) => sample.id);
  if (!ids.length) fail(`manifest ${manifestPath} lists no samples`);
  report.models = modelComparison(manifest, candidateManifestPath ?? `${candidateDir}/detect-manifest.json`);
  if (!report.models.provided) fail("candidate model manifest is missing");
  else if (!report.models.items.length || report.models.items.some((item) => item.match !== true)) fail("candidate model sha256 differs from the baseline manifest");
  let candidateIds;
  try {
    candidateIds = readdirSync(candidateDir).filter((name) => name.endsWith(".detect.bin")).map((name) => name.replace(/\.detect\.bin$/, ""));
  } catch (error) {
    fail(`candidate dir ${candidateDir} is not readable (${error.message})`);
    return report;
  }
  for (const id of (candidateIds ?? []).filter((value) => !ids.includes(value))) fail(`candidate has an extra .detect.bin that the manifest does not list: ${id}`);
  const decoded = new Map();
  for (const id of ids) {
    const baseBin = readBin(baselineDir, id), candBin = readBin(candidateDir, id);
    if (baseBin.error || candBin.error) {
      const reasons = [baseBin.error && `baseline ${baseBin.error}`, candBin.error && `candidate ${candBin.error}`].filter(Boolean);
      report.samples.push({ id, ok: false, reasons });
      fail(`${id}: ${reasons.join("; ")}`);
      continue;
    }
    try {
      const base = decodeDetection(baseBin.bytes, `baseline:${id}`), cand = decodeDetection(candBin.bytes, `candidate:${id}`);
      const sample = compareDecodedSample(id, base, cand, baseBin.bytes, candBin.bytes);
      decoded.set(id, { base, cand });
      report.samples.push(sample);
      if (!sample.ok) fail(`${id}: ${sample.reasons.join("; ")}`);
    } catch (error) {
      report.samples.push({ id, ok: false, reasons: [`decode failed: ${error.message}`] });
      fail(`${id}: decode failed (${error.message})`);
    }
  }
  if (tsDiagnostic) for (const sample of report.samples) {
    const pair = decoded.get(sample.id);
    sample.mapDifference = pair ? await mapDifference(pair.base, pair.cand) : null;
  }
  return report;
}

const argument = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const candidateArg = argument("--candidate");
  if (!candidateArg) {
    console.error("usage: scripts/isolated.sh node --import tsx scripts/retouch-golden/compareDetect.mjs --candidate <dir> [--baseline <dir>] [--manifest PATH] [--candidate-manifest PATH] [--report PATH] [--no-ts-diagnostic]");
    process.exit(2);
  }
  const report = await compareDirectories({
    candidateDir: resolve(candidateArg),
    baselineDir: argument("--baseline") ? resolve(argument("--baseline")) : undefined,
    manifestPath: argument("--manifest") ? resolve(argument("--manifest")) : undefined,
    candidateManifestPath: argument("--candidate-manifest") ? resolve(argument("--candidate-manifest")) : undefined,
    tsDiagnostic: !process.argv.includes("--no-ts-diagnostic"),
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (argument("--report")) writeFileSync(resolve(argument("--report")), json);
  process.stdout.write(json);
  process.exit(report.ok ? 0 : 1);
}
