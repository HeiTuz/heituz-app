// scripts/isolated.sh node --import tsx scripts/retouch-golden/compareCapture.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bufferBox, pixelReasons } from "../../ui/src/lib/capture/frame.ts";
import { evaluateCaptureGeometry } from "../../ui/src/lib/capture/geometry.ts";
import { captureCanonical, captureLandmarks } from "../retouch/captureLandmarks.ts";
import { assessCapture } from "../../ui/src/lib/capture/assessment.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const samples = JSON.parse(readFileSync(new URL("../../tests/fixtures/retouch-golden/capture-manifest.json", import.meta.url), "utf8"));

function measure(probe, plane, width, height, stride, roi) {
  const args = [width, height, stride, roi.left, roi.top, roi.right, roi.bottom].map(String);
  const raw = execFileSync(probe, args, { input: plane.subarray(0, (height - 1) * stride + width), encoding: "utf8" });
  const [meanLuma, laplacianVariance] = raw.trim().split(/\s+/).map(Number);
  return { meanLuma, laplacianVariance };
}

function checkPixels(probe, sample) {
  const { width, height, stride, bufferRoi, displayRoi, rotation, mirrored, pattern, expected } = sample;
  const [left, top, right, bottom] = bufferRoi;
  const [x0, y0, x1, y1] = displayRoi;
  const roi = bufferBox({ left: x0, top: y0, right: x1, bottom: y1 }, width, height, rotation, mirrored);
  assert.deepEqual(roi, { left, top, right, bottom }, sample.id);
  const plane = Buffer.alloc(stride * height, 251); // ROI 바깥과 행 패딩은 밝게 채운다.
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    let value = pattern.base;
    if (pattern.alternate !== undefined && (x - left + y - top) % 2 === 1) value = pattern.alternate;
    if (pattern.impulse && x === left + 2 && y === top + 2) value = pattern.impulse;
    plane[y * stride + x] = value;
  }
  const { meanLuma, laplacianVariance } = measure(probe, plane, width, height, stride, roi);
  assert.ok(Math.abs(meanLuma * 255 - expected.meanY) < 1e-8, sample.id + " mean");
  assert.ok(Math.abs(laplacianVariance - expected.variance) < 1e-8, sample.id + " variance");
  assert.deepEqual(pixelReasons({ meanLuma, laplacianVariance }), expected.reasons, sample.id);
}

function checkGeometry({ id, pose, cut, expected, lidScale, priorShift }) {
  const frame = captureLandmarks(pose);
  if (lidScale !== undefined) {
    const face = frame.faces[0];
    for (const id of [160, 158, 153, 144]) face[id].y = face[33].y + (face[id].y - face[33].y) * lidScale;
  }
  const prior = priorShift === undefined ? undefined : captureLandmarks({ ...pose, shiftX: priorShift });
  const result = evaluateCaptureGeometry(frame, cut, captureCanonical, prior);
  assert.deepEqual(result.reasons, expected.reasons, id);
  assert.equal(result.ok, expected.reasons.length === 0, id);
  for (const key of ["roll", "pitch", "noseOffset", "widthRatio"]) {
    if (key in expected) assert.ok(Math.abs(result.metrics?.[key] - expected[key]) < 1e-6, id + " " + key);
  }
}

function checkCameraPath(probe, mirrored, dark) {
  const frame = { ...captureLandmarks({ yaw: -35, shiftX: .08, mirrored }), width: 72, height: 96 };
  const stride = 101;
  const plane = Buffer.alloc(stride * 72);
  // 직립 비반사 상자 [26, 38, 55, 57)를 원본 96×72 센서로 되돌린 범위.
  const expected = { left: 38, top: 17, right: 57, bottom: 46 };
  for (let y = expected.top; y < expected.bottom; y++) {
    for (let x = expected.left; x < expected.right; x++) plane[y * stride + x] = dark ? 20 : (x + y) % 2 ? 80 : 160;
  }
  const result = assessCapture(frame, "left", captureCanonical, {
    width: 96, height: 72, rotation: 90, mirrored,
    measure: roi => measure(probe, plane, 96, 72, stride, roi),
  });
  assert.deepEqual(result.roi, expected);
  assert.deepEqual(result.reasons, dark ? ["too-dark", "blurred"] : []);
  assert.equal(result.ok, !dark);
}

function run() {
  const scratch = mkdtempSync(join(tmpdir(), "capture-golden-"));
  try {
    const crate = join(root, "native/retouch-core");
    execFileSync("cargo", ["build", "--offline", "--lib", "--manifest-path", join(crate, "Cargo.toml")], { stdio: "inherit" });
    const probe = join(scratch, "capture-probe");
    execFileSync("cc", ["-std=c11", "-I" + join(crate, "include"), join(root, "scripts/retouch-golden/captureProbe.c"),
      join(crate, "target/debug/libretouch_core.a"), "-o", probe], { stdio: "inherit" });
    for (const sample of samples.pixels) checkPixels(probe, sample);
    for (const sample of samples.geometry) checkGeometry(sample);
    for (const mirrored of [false, true]) for (const dark of [false, true]) checkCameraPath(probe, mirrored, dark);
    console.log(`화소·좌표 ${samples.pixels.length}건, 촬영 기하 ${samples.geometry.length}건, 센서 통합 4건 일치`);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
run();
