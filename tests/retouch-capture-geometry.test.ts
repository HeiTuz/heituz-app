import assert from "node:assert/strict";
import { it } from "node:test";
import { captureCanonical, captureLandmarks } from "../scripts/retouch/captureLandmarks.ts";
import { evaluateCaptureGeometry, type CaptureFrame, type CaptureCut } from "../ui/src/lib/capture/geometry.ts";

function read(frame: CaptureFrame, cut: CaptureCut = "front", previous?: CaptureFrame) {
  return evaluateCaptureGeometry(frame, cut, captureCanonical, previous);
}

for (const [cut, yaw, offset, width] of [
  ["front", 0, 0, .470588], ["left", -35, .612516, .389474], ["right", 35, -.612516, .389474],
] as const) {
  it(cut + " 직립·거울 표본의 방향과 이동이 같다", () => {
    for (const mirrored of [true,false]) {
      const result = read(captureLandmarks({ yaw, mirrored }), cut, captureLandmarks({yaw, mirrored: !mirrored}));
      assert.deepEqual(result.reasons, []);
      assert.equal(result.ok, true);
      assert.ok(result.metrics);
      assert.ok(Math.abs(result.metrics.noseOffset-offset) < 1e-6);
      assert.ok(Math.abs(result.metrics.widthRatio-width) < 1e-6);
      assert.ok(Math.abs(result.metrics.movement!) < 1e-12);
    }
  });
}

it("복합 회전에서 roll과 pitch를 도 단위로 복원한다", () => {
  for (const sign of [1,-1]) {
    const frame = captureLandmarks({ yaw: -35, roll: sign*8, pitch: sign*10 });
    const result = read(frame,"left");
    assert.ok(result.metrics);
    assert.ok(Math.abs(result.metrics.roll-sign*8) < 1e-6);
    assert.ok(Math.abs(result.metrics.pitch-sign*10) < 1e-6);
    assert.deepEqual(result.reasons, []);
    assert.deepEqual(read(captureLandmarks({yaw:-35,roll:sign*8.01,pitch:sign*10.01}),"left").reasons, ["roll","pitch"]);
  }
});

it("회전 방향, 정면·측면 범위, 과도한 회전을 구분한다", () => {
  assert.deepEqual(read(captureLandmarks({yaw:-35}), "right").reasons, ["wrong_direction"]);
  assert.deepEqual(read(captureLandmarks({yaw:15})).reasons, ["yaw_range"]);
  assert.deepEqual(read(captureLandmarks({yaw:-25}), "left").reasons, ["yaw_range"]);
  assert.deepEqual(read(captureLandmarks({yaw:-55}), "left").reasons, ["yaw_range","face_width"]);
  assert.deepEqual(read(captureLandmarks({yaw:-60}), "left").reasons, ["profile","face_width"]);
});

it("얼굴 폭 경계값과 프레임 이동 경계를 포함한다", () => {
  for (const width of [.3499,.35,.60,.6001]) {
    assert.deepEqual(read(captureLandmarks({depth:16/width})).reasons, width < .35 || width > .6 ? ["face_width"] : []);
  }
  for (const movement of [.03,.0301]) {
    const result = read(captureLandmarks(), "front", captureLandmarks({shiftX:movement*16/34}));
    assert.deepEqual(result.reasons, movement > .03 ? ["movement"] : []);
    assert.ok(Math.abs(result.metrics!.movement! - movement) < 1e-8);
  }
});

it("한쪽 눈 감김, 얼굴 개수, 점 누락, 자세 복원 실패를 구분한다", () => {
  const frame = captureLandmarks();
  const face = frame.faces[0];
  const closed = face.map((p,i) => [160,158,153,144].includes(i) ? {...p,y:face[33].y} : p);
  assert.deepEqual(read({...frame,faces:[closed]}).reasons, ["eyes_closed"]);
  for (const faces of [[],[face,face]]) assert.deepEqual(read({...frame,faces}).reasons, ["face_count"]);
  assert.deepEqual(read({...frame,faces:[face.slice(0,400)]}).reasons, ["invalid_geometry"]);
  assert.deepEqual(evaluateCaptureGeometry(frame,"front",captureCanonical.map(([x,y]) => [x,y,0])).reasons, ["pose_fit"]);
});

it("한쪽 눈의 폭이 0이면 다른 눈이 정상이어도 측정할 수 없다", () => {
  const frame = captureLandmarks();
  const face = frame.faces[0].map((point, id) => id === 133 ? frame.faces[0][33] : point);
  assert.deepEqual(read({ ...frame, faces: [face] }).reasons, ["invalid_geometry"]);
});
