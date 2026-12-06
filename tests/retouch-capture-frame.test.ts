import assert from "node:assert/strict";
import { it } from "node:test";
import { captureCanonical, captureLandmarks } from "../scripts/retouch/captureLandmarks.ts";
import { assessCapture, type CaptureSource } from "../ui/src/lib/capture/assessment.ts";
import type { PixelBox } from "../ui/src/lib/capture/frame.ts";

const good = { meanLuma: 0.5, laplacianVariance: 150 };
const source: CaptureSource = { width: 960, height: 720, rotation: 90, mirrored: true, measure: () => good };
const frame = captureLandmarks({ mirrored: true });
const read = (input = frame, pixels = source) => assessCapture(input, "front", captureCanonical, pixels);

it("거울·90도 회전 직립 좌표의 얼굴을 센서 반열린 ROI로 한 번 측정한다", () => {
  // 앵커가 아닌 두 점으로 직립 상자를 [90.5, 610.5] × [202, 703]에 고정한다.
  const face = [...frame.faces[0]];
  face[0] = { x: 90.5 / 720, y: 202 / 960, z: 0 };
  face[3] = { x: 610.5 / 720, y: 703 / 960, z: 0 };
  const calls: PixelBox[] = [];
  const result = read({ ...frame, faces: [face] }, { ...source, measure(roi) { calls.push(roi); return good; } });
  assert.deepEqual(calls, [{ left: 202, right: 703, top: 90, bottom: 611 }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.pixels, good);
});

it("직전 프레임 이동과 어두움·흐림을 함께 보고한다", () => {
  const result = assessCapture(frame, "front", captureCanonical,
    { ...source, measure: () => ({ meanLuma: 0, laplacianVariance: 0 }) }, captureLandmarks({ shiftX: 0.1 }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, ["movement", "too-dark", "blurred"]);
});

it("얼굴 개수, 센서 메타데이터, 범위 밖·작은 상자가 부적합하면 측정을 건너뛴다", () => {
  let calls = 0;
  const spy = { ...source, measure() { calls++; return good; } };
  for (const faces of [[], [frame.faces[0], frame.faces[0]]]) {
    assert.deepEqual(read({ ...frame, faces }, spy).reasons, ["face_count"]);
  }
  for (const patch of [{ width: 959 }, { rotation: 0 as const }, { mirrored: false }]) {
    assert.deepEqual(read(frame, { ...spy, ...patch }).reasons, ["invalid-frame"]);
  }
  for (const face of [frame.faces[0].map((p,i) => i === 0 ? { ...p, x: -0.001 } : p),
    frame.faces[0].map(p => ({ ...p, x: 0.5, y: 0.5 }))]) {
    assert.ok(read({ ...frame, faces: [face] }, spy).reasons.includes("invalid-frame"));
  }
  assert.equal(calls, 0);
});

it("화소 측정 실패와 비정상 수치는 촬영을 막는다", () => {
  for (const measure of [() => null, () => { throw new Error("measurement failed"); },
    () => ({ ...good, meanLuma: NaN }), () => ({ ...good, laplacianVariance: -1 })]) {
    const result = read(frame, { ...source, measure });
    assert.equal(result.ok, false);
    assert.deepEqual(result.reasons, ["invalid-frame"]);
  }
});
