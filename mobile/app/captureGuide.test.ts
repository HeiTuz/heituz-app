import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTO_HOLD_MS, CAPTURE_GUIDE, FRONT_PHOTO_TURN_GUIDE, SINGLE_PHOTO_GUIDE, frameCanPass, frontPhotoGuide,
  frontPhotoIssues, guideForReasons, initialCaptureClock, primaryGuide, singlePhotoGuide, singlePhotoIssues, stepCapture,
} from "./captureGuide.ts";

test("안내는 얼굴 없음이 어두움보다 먼저고 통과가 0.5초면 자동 촬영은 한 번이다", () => {
  assert.equal(primaryGuide(["dark", "missing"]), CAPTURE_GUIDE.missing);
  assert.equal(primaryGuide([]), null);
  assert.equal(guideForReasons(["too-dark", "face_count"]), "한 사람만 나오게 해 주세요.");
  assert.equal(frameCanPass(["invalid-frame"]), false);
  assert.equal(frameCanPass(["invalid_geometry"]), false);
  assert.equal(frameCanPass([]), true);
  const started = stepCapture({ ...initialCaptureClock(), lastNow: 0 }, 499, true, true, 0);
  assert.equal(started.auto, false);
  const fired = stepCapture(started.clock, 500, true, true, 0);
  assert.equal(fired.auto, true);
  assert.equal(AUTO_HOLD_MS, 500);
  const again = stepCapture(fired.clock, 1_000, true, true, 0);
  assert.equal(again.auto, false);
  assert.equal(stepCapture(fired.clock, 1_000, true, true, 1).clock.heldMs, 0);
});

test("숨김 복귀와 실패 전환은 연속 시간을 리셋하고 실패 30초에는 수동 안내가 나온다", () => {
  const held = stepCapture({ ...initialCaptureClock(), heldMs: 400, lastNow: 1_000 }, 1_400, true, true, 0);
  const paused = stepCapture(held.clock, 5_000, true, false, 0);
  assert.equal(paused.clock.heldMs, 0);
  assert.equal(paused.clock.lastNow, null);
  assert.equal(stepCapture(paused.clock, 5_500, true, true, 0).clock.heldMs, 0);
  assert.equal(stepCapture(held.clock, 1_600, false, true, 0).clock.heldMs, 0);
  const hint = stepCapture({ ...initialCaptureClock(), lastNow: 0 }, 30_000, false, true, 0);
  assert.equal(hint.manualHint, true);
  assert.equal(hint.auto, false);
  assert.deepEqual(frontPhotoIssues({ faces: 1, widthRatio: 0.4, noseOffset: 0 }), []);
  assert.deepEqual(frontPhotoIssues({ faces: 2, widthRatio: 0.2, noseOffset: 0.4 }), ["many", "far", "turn"]);
  assert.equal(frontPhotoGuide({ faces: 1, widthRatio: 0.45, noseOffset: 0.25 }), FRONT_PHOTO_TURN_GUIDE);
  assert.equal(frontPhotoGuide({ faces: 1, widthRatio: 0.45, noseOffset: 0.05 }), null);
  assert.equal(frontPhotoGuide({ faces: 2, widthRatio: 0.45, noseOffset: 0.25 }), CAPTURE_GUIDE.many);
});

test("복합 실패는 판정 입력 순서와 관계없이 정본 우선순위의 안내 하나만 낸다", () => {
  const cases = [
    ["missing", "face_count"], ["face_count", "face_width"], ["near", "too-dark"],
    ["too-dark", "blurred"], ["too-bright", "eyes_closed"], ["movement", "roll"],
    ["eyes_closed", "pitch"], ["roll", "wrong_direction"],
  ] as const;
  for (const [first, other] of cases) {
    assert.equal(guideForReasons([other, first]), guideForReasons([first]));
    assert.notEqual(guideForReasons([first]), guideForReasons([other]));
  }
});

test("사진첩 1장 등록 검사는 일반 인물 사진 비율(0.12~0.85)과 완화된 정면 각도를 허용하고 극단값만 막는다", () => {
  assert.deepEqual(singlePhotoIssues({ faces: 1, widthRatio: 0.2, noseOffset: 0.25 }), []);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: 0.2, noseOffset: 0.25 }), null);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: 0.72, noseOffset: -0.45 }), null);
  assert.equal(singlePhotoGuide({ faces: 0, widthRatio: 0.3, noseOffset: 0 }), SINGLE_PHOTO_GUIDE.missing);
  assert.equal(singlePhotoGuide({ faces: 2, widthRatio: 0.3, noseOffset: 0 }), SINGLE_PHOTO_GUIDE.many);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: 0.08, noseOffset: 0 }), SINGLE_PHOTO_GUIDE.far);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: 0.9, noseOffset: 0 }), SINGLE_PHOTO_GUIDE.near);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: 0.35, noseOffset: 0.75 }), SINGLE_PHOTO_GUIDE.turn);
  assert.equal(singlePhotoGuide({ faces: 1, widthRatio: Number.NaN, noseOffset: 0 }), SINGLE_PHOTO_GUIDE.missing);
});
