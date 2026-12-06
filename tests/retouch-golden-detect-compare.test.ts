import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { encodeDetection } from "../scripts/retouch-golden/detectBin.mjs";
import { compareDirectories, mapDifference, THRESHOLDS } from "../scripts/retouch-golden/compareDetect.mjs";
import { faceWidth } from "../scripts/retouch-golden/detectMetrics.mjs";

const MASK_SIZE = 256;
const MODEL_SHA = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";
const argClass = (i: number) => i % 6;

// Synthetic detections with the real layout: 478 face landmarks (234 and 454 are the face-width ends), 33 pose points,
// 6-class 256 masks where every pixel's argmax is argClass(i). shiftX moves every landmark, so a face width of 0.2 makes
// the relative mean landmark error 5 x shiftX.
function mask(argFn: (i: number) => number = argClass) {
  const classes = Array.from({ length: 6 }, (_, c) => {
    const data = new Float32Array(MASK_SIZE * MASK_SIZE);
    for (let i = 0; i < data.length; i += 1) data[i] = argFn(i) === c ? 0.8 : 0.2;
    return data;
  });
  return { width: MASK_SIZE, height: MASK_SIZE, classes };
}

function face(shiftX = 0, nan = false) {
  const points = Array.from({ length: 478 }, (_, i) => ({ x: (i % 23) / 23 + shiftX, y: (i % 29) / 29, z: 0 }));
  points[234] = { x: 0.3 + shiftX, y: 0.4, z: 0 };
  points[454] = { x: 0.5 + shiftX, y: 0.4, z: 0 };
  if (nan) points[10] = { x: NaN, y: 0.1, z: 0 };
  return points;
}

function pose(shiftX = 0, visibility = true) {
  return Array.from({ length: 33 }, (_, i) => ({
    x: (i % 7) / 7 + shiftX, y: (i % 11) / 11, z: 0,
    ...(visibility && i % 3 === 0 ? { visibility: 0.9 } : {}),
  }));
}

/** A face with the same 478-landmark layout but the face-width ends (234, 454) placed explicitly. */
function faceWithEnds(left: number, right: number) {
  const points = face(0);
  points[234] = { x: left, y: 0.4, z: 0 };
  points[454] = { x: right, y: 0.4, z: 0 };
  return points;
}

function crop(faceIndex: number, argFn: (i: number) => number = argClass) {
  return { faceIndex, crop: { left: 0.2, top: 0.2, width: 0.5, height: 0.5 }, masks: mask(argFn) };
}

function result(overrides: Record<string, unknown> = {}) {
  return {
    imageId: "s", original: { width: 1000, height: 1000 }, input: { width: 1000, height: 1000 },
    kinds: ["face", "pose", "segmentation"], faces: [face()], poses: [pose()],
    segmentation: mask(), faceSegmentations: [crop(0)],
    ...overrides,
  };
}

function writeDir(dir: string, ids: string[], make: (id: string) => Record<string, unknown>) {
  mkdirSync(dir, { recursive: true });
  writeManifest(join(dir, "detect-manifest.json"), ids);
  for (const id of ids) writeFileSync(join(dir, `${id}.detect.bin`), encodeDetection(make(id)));
}

function writeManifest(path: string, ids: string[], modelSha = MODEL_SHA) {
  writeFileSync(path, JSON.stringify({
    format: "imggen2.retouchGolden.detect.v1",
    header: { models: [{ path: "models/face_landmarker.task", sha256: modelSha }] },
    samples: ids.map((id) => ({ id })),
  }));
}

function maskWithNaN() {
  const broken = mask();
  broken.classes[0][5] = NaN;
  return broken;
}

test("identical reference dirs pass every strict check and report the metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    const ids = ["s1", "s2"];
    writeDir(join(dir, "base"), ids, () => result());
    writeDir(join(dir, "cand"), ids, () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ids);
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, true, JSON.stringify(report.samples, null, 2));
    for (const sample of report.samples) {
      assert.equal(sample.faces.orderOk, true);
      assert.equal(sample.faces.maxMeanErrorRelFaceWidth, 0);
      assert.deepEqual(sample.segmentation.global, { argmaxMatchRate: 1, personIoU: 1 });
      assert.deepEqual(sample.segmentation.crops, [{ faceIndex: 0, argmaxMatchRate: 1, personIoU: 1, rectMaxDiff: 0 }]);
      assert.deepEqual(sample.metadata.original, { baseline: { width: 1000, height: 1000 }, candidate: { width: 1000, height: 1000 }, ok: true });
      assert.deepEqual(sample.metadata.input, { baseline: { width: 1000, height: 1000 }, candidate: { width: 1000, height: 1000 }, ok: true });
    }
    assert.equal(report.models.provided, true);
    assert.equal(report.models.items[0].match, true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the landmark criterion is 1% of the face width, inclusive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const inside = join(dir, "inside");
    writeDir(inside, ["s1"], () => result({ faces: [face(0.001)] }));
    const okReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: inside, manifestPath, tsDiagnostic: false });
    assert.equal(okReport.ok, true, JSON.stringify(okReport.samples, null, 2));
    assert.equal(okReport.samples[0].faces.maxMeanErrorRelFaceWidth, 0.005);
    const outside = join(dir, "outside");
    writeDir(outside, ["s1"], () => result({ faces: [face(0.003)] }));
    const failReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: outside, manifestPath, tsDiagnostic: false });
    assert.equal(failReport.ok, false);
    assert.equal(failReport.samples[0].faces.maxMeanErrorRelFaceWidth, 0.015);
    assert.ok(failReport.samples[0].reasons.join(" ").includes("mean landmark error"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("face and pose counts and the left-to-right face order are strict", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result({ faces: [face(0), face(0.1)], faceSegmentations: [] }));
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const extraFace = join(dir, "extra-face");
    writeDir(extraFace, ["s1"], () => result({ faces: [face(0), face(0.1), face(0.2)], faceSegmentations: [] }));
    const countReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: extraFace, manifestPath, tsDiagnostic: false });
    assert.equal(countReport.ok, false);
    assert.ok(countReport.samples[0].reasons.join(" ").includes("face count differs (2 vs 3)"));
    const swapped = join(dir, "swapped");
    writeDir(swapped, ["s1"], () => result({ faces: [face(0.1), face(0)], faceSegmentations: [] }));
    const orderReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: swapped, manifestPath, tsDiagnostic: false });
    assert.equal(orderReport.ok, false);
    assert.equal(orderReport.samples[0].faces.orderOk, false);
    assert.ok(orderReport.samples[0].reasons.join(" ").includes("not sorted left to right"));
    const noPose = join(dir, "no-pose");
    writeDir(noPose, ["s1"], () => result({ poses: [] }));
    const poseReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: noPose, manifestPath, tsDiagnostic: false });
    assert.equal(poseReport.ok, false);
    assert.ok(poseReport.samples[0].reasons.join(" ").includes("pose count differs (1 vs 0)"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a NaN landmark or mask value fails and its mask section stays empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const withNaN = join(dir, "nan");
    writeDir(withNaN, ["s1"], () => result({ faces: [face(0, true)] }));
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: withNaN, manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.ok(report.samples[0].reasons.join(" ").includes("candidate face 0 landmark 10 is not finite"));
    const nanMask = join(dir, "nan-mask");
    writeDir(nanMask, ["s1"], () => result({ segmentation: maskWithNaN() }));
    const maskReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: nanMask, manifestPath, tsDiagnostic: false });
    assert.equal(maskReport.ok, false);
    assert.ok(maskReport.samples[0].reasons.join(" ").includes("candidate segmentation class 0 has a non-finite value at 5"));
    assert.equal(maskReport.samples[0].segmentation.global, null);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a missing candidate file fails the sample and never skips it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1", "s2"], () => result());
    writeDir(join(dir, "cand"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1", "s2"]);
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.deepEqual(report.samples[1].reasons, ["candidate file is missing"]);
    assert.ok(report.reasons.join(" ").includes("s2"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("an extra candidate bin that the manifest does not list fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    writeDir(join(dir, "cand"), ["s1", "s9"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.ok(report.reasons.join(" ").includes("extra .detect.bin"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a crop faceIndex swap and a duplicate faceIndex fail", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result({ faces: [face(0), face(0.1)], faceSegmentations: [crop(0), crop(1, (i) => (i + 3) % 6)] }));
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const swapped = join(dir, "swapped");
    writeDir(swapped, ["s1"], () => result({ faces: [face(0), face(0.1)], faceSegmentations: [crop(1), crop(0, (i) => (i + 3) % 6)] }));
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: swapped, manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.ok(report.samples[0].reasons.join(" ").includes("crop 0 argmax match rate"));
    assert.ok(report.samples[0].reasons.join(" ").includes("crop 0 person IoU"));
    const duplicated = join(dir, "duplicated");
    writeDir(duplicated, ["s1"], () => result({ faces: [face(0), face(0.1)], faceSegmentations: [crop(0), crop(0, (i) => (i + 3) % 6)] }));
    const duplicateReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: duplicated, manifestPath, tsDiagnostic: false });
    assert.equal(duplicateReport.ok, false);
    assert.ok(duplicateReport.samples[0].reasons.join(" ").includes("duplicate faceIndex"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("argmax and person IoU thresholds gate global masks and crops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const onePixel = mask();
    onePixel.classes[5][1] = 0.9; // pixel 1 argmaxes hair (1) in the base mask; here it becomes "others"
    writeDir(join(dir, "one-pixel"), ["s1"], () => result({ segmentation: onePixel }));
    const onePixelReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "one-pixel"), manifestPath, tsDiagnostic: false });
    assert.equal(onePixelReport.ok, true, JSON.stringify(onePixelReport.samples, null, 2));
    assert.ok(onePixelReport.samples[0].segmentation.global.argmaxMatchRate >= THRESHOLDS.argmaxMatchRate);
    assert.ok(onePixelReport.samples[0].segmentation.global.personIoU >= THRESHOLDS.personIoU);
    writeDir(join(dir, "shifted"), ["s1"], () => result({ segmentation: mask((i) => (i + 3) % 6), faceSegmentations: [] }));
    const shiftedReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "shifted"), manifestPath, tsDiagnostic: false });
    assert.equal(shiftedReport.ok, false);
    assert.ok(shiftedReport.samples[0].reasons.join(" ").includes("global mask argmax match rate"));
    assert.ok(shiftedReport.samples[0].reasons.join(" ").includes("global mask person IoU"));
    assert.equal(shiftedReport.samples[0].segmentation.global.personIoU, 0.333328);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("EXIF original and input sizes are separate metadata and a difference fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const rotated = join(dir, "rotated");
    writeDir(rotated, ["s1"], () => result({ original: { width: 1152, height: 864 } }));
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: rotated, manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.equal(report.samples[0].metadata.original.ok, false);
    assert.equal(report.samples[0].metadata.input.ok, true);
    assert.ok(report.samples[0].reasons.join(" ").includes("original size differs (1000x1000 vs 1152x864): check the EXIF orientation handling"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("포즈 좌표는 얼굴 폭 기준으로 판정하고 가시도 차이는 기록한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const shifted = join(dir, "shifted");
    writeDir(shifted, ["s1"], () => result({ poses: [pose(0.05)] }));
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: shifted, manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.match(report.samples[0].reasons.join(" "), /pose mean landmark error/);
    assert.equal(report.samples[0].poses.meanError, 0.05);
    assert.equal(report.samples[0].poses.meanErrorRelFaceWidth, 0.25);
    const noVisibility = join(dir, "no-visibility");
    writeDir(noVisibility, ["s1"], () => result({ poses: [pose(0, false)] }));
    const visibilityReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: noVisibility, manifestPath, tsDiagnostic: false });
    assert.equal(visibilityReport.ok, true);
    assert.equal(visibilityReport.samples[0].poses.visibilityPresenceMismatch, 11);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("포즈가 있는데 기준 얼굴 폭이 없으면 판정 불가로 실패한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result({ faces: [], faceSegmentations: [] }));
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "base"), manifestPath, tsDiagnostic: false });
    assert.equal(report.ok, false);
    assert.match(report.samples[0].reasons.join(" "), /pose landmark error is indeterminate: 1 poses exist but no positive baseline face width \(0 faces\)/);
    assert.equal(report.samples[0].poses.referenceFaceWidth, null);
    assert.equal(report.samples[0].poses.referenceBasis, null);
    assert.equal(report.samples[0].poses.meanErrorRelFaceWidth, null);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("두 얼굴에서는 가장 작은 얼굴 폭으로 포즈를 상한 검사한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    // The first (left-to-right) face is the wider one: a pose error that passes on it must still fail on the smallest width.
    const twoFaces = () => [faceWithEnds(0.0, 0.5), faceWithEnds(0.6, 0.8)];
    writeDir(join(dir, "base"), ["s1"], () => result({ faces: twoFaces(), faceSegmentations: [] }));
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const wrongPass = join(dir, "wrong-pass");
    writeDir(wrongPass, ["s1"], () => result({ faces: twoFaces(), faceSegmentations: [], poses: [pose(0.004)] }));
    const failReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: wrongPass, manifestPath, tsDiagnostic: false });
    assert.equal(failReport.ok, false);
    assert.match(failReport.samples[0].reasons.join(" "), /pose mean landmark error 0.02 of the face width/);
    assert.equal(failReport.samples[0].poses.referenceFaceWidth, 0.2);
    assert.match(failReport.samples[0].poses.referenceBasis, /smallest of 2 positive face widths/);
    const inside = join(dir, "inside");
    writeDir(inside, ["s1"], () => result({ faces: twoFaces(), faceSegmentations: [], poses: [pose(0.001)] }));
    const okReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: inside, manifestPath, tsDiagnostic: false });
    assert.equal(okReport.ok, true, JSON.stringify(okReport.samples, null, 2));
    assert.equal(okReport.samples[0].poses.referenceFaceWidth, 0.2);
    assert.match(okReport.samples[0].poses.referenceBasis, /smallest of 2 positive face widths/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("포즈 기준은 얼굴 폭의 1% 경계 전후에서 갈린다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const width = faceWidth(face());
    const inside = join(dir, "inside");
    writeDir(inside, ["s1"], () => result({ poses: [pose(width * THRESHOLDS.landmarkMeanError * 0.999)] }));
    const okReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: inside, manifestPath, tsDiagnostic: false });
    assert.equal(okReport.ok, true, JSON.stringify(okReport.samples, null, 2));
    assert.equal(okReport.samples[0].poses.referenceBasis, "the only positive face width");
    const outside = join(dir, "outside");
    writeDir(outside, ["s1"], () => result({ poses: [pose(width * THRESHOLDS.landmarkMeanError * 1.001)] }));
    const failReport = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: outside, manifestPath, tsDiagnostic: false });
    assert.equal(failReport.ok, false);
    assert.match(failReport.samples[0].reasons.join(" "), /pose mean landmark error/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("missing and mismatched candidate model hashes both fail", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    writeDir(join(dir, "cand"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    rmSync(join(dir, "cand", "detect-manifest.json"), { maxRetries: 3, retryDelay: 50 });
    const without = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(without.ok, false);
    assert.ok(without.reasons.includes("candidate model manifest is missing"));
    writeFileSync(join(dir, "cand", "detect-manifest.json"), JSON.stringify({ header: { models: [{ path: "models/face_landmarker.task", sha256: "wrong" }] } }));
    const mismatch = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.models.provided, true);
    assert.equal(mismatch.models.items[0].match, false);
    assert.ok(mismatch.reasons.join(" ").includes("model sha256"));
    writeManifest(join(dir, "cand", "detect-manifest.json"), [], MODEL_SHA);
    const matching = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: join(dir, "cand"), manifestPath, tsDiagnostic: false });
    assert.equal(matching.ok, true);
    assert.equal(matching.models.items[0].match, true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the TypeScript map diagnostic is recorded and never gates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const shifted = join(dir, "shifted");
    writeDir(shifted, ["s1"], () => result({ faces: [face(0.001)] }));
    const report = await compareDirectories({ baselineDir: join(dir, "base"), candidateDir: shifted, manifestPath, tsDiagnostic: true });
    assert.equal(report.ok, true, JSON.stringify(report.samples, null, 2));
    const diagnostic = report.samples[0].mapDifference;
    assert.equal(diagnostic.applied, true);
    assert.equal(diagnostic.differentCells > 0, true);
    assert.ok(diagnostic.maxAbsDiff > 0);
    const same = result();
    const identical = await mapDifference(same, result());
    assert.equal(identical.differentCells, 0);
    assert.equal(identical.maxAbsDiff, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const scriptPath = fileURLToPath(new URL("../scripts/retouch-golden/compareDetect.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function runCli(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", scriptPath, ...args], { cwd: repoRoot, encoding: "utf8" });
}

test("the CLI compares the reference against itself and preserves the JSON output", () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-cli-"));
  try {
    const ids = ["s1", "s2"];
    writeDir(join(dir, "ref"), ids, () => result());
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ids);
    const first = join(dir, "r1.json"), second = join(dir, "r2.json");
    const args = ["--candidate", join(dir, "ref"), "--baseline", join(dir, "ref"), "--manifest", manifestPath, "--no-ts-diagnostic"];
    const run1 = runCli([...args, "--report", first]);
    assert.equal(run1.status, 0, run1.stderr);
    assert.equal(JSON.parse(readFileSync(first, "utf8")).ok, true);
    const run2 = runCli([...args, "--report", second]);
    assert.equal(run2.status, 0);
    assert.deepEqual(readFileSync(second), readFileSync(first));
    assert.equal(run2.stdout, `${readFileSync(first, "utf8")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the CLI exits 1 on a difference and 2 on a usage error", () => {
  const dir = mkdtempSync(join(tmpdir(), "detect-compare-cli-"));
  try {
    writeDir(join(dir, "base"), ["s1"], () => result());
    writeDir(join(dir, "cand"), ["s1"], () => result({ original: { width: 1152, height: 864 } }));
    const manifestPath = join(dir, "manifest.json");
    writeManifest(manifestPath, ["s1"]);
    const failing = runCli(["--candidate", join(dir, "cand"), "--baseline", join(dir, "base"), "--manifest", manifestPath, "--no-ts-diagnostic"]);
    assert.equal(failing.status, 1);
    assert.equal(JSON.parse(failing.stdout).ok, false);
    assert.ok(JSON.parse(failing.stdout).samples[0].metadata.original.ok === false);
    const usage = runCli([]);
    assert.equal(usage.status, 2);
    assert.ok(usage.stderr.includes("usage:"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
