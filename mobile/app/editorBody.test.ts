import assert from "node:assert/strict";
import { test } from "node:test";
import { neutralEdit, readPortraitInfo } from "./editModel";
import { withValue } from "./EditorFields";
import { bodyGroups } from "./bodySkinDetail";
import { panelBlockedReason, fieldBlockedReason } from "./editorAvailability";
import { translate } from "./i18nCore";

const t = (key: Parameters<typeof translate>[1]) => translate("ko", key);

// 어깨·엉덩이·발목을 가진 실제 검출 패킷과 같은 바이너리 배치.
function portrait(faces: number, poses: number, ankleX = 0.5, ankleY = 0.88) {
  const offset = 48 + faces * 478 * 16;
  const view = new DataView(new ArrayBuffer(offset + poses * 33 * 24));
  view.setUint32(0, 0x48545244);
  view.setUint32(4, 1, true);
  view.setUint32(28, faces, true);
  view.setUint32(32, poses, true);
  for (let index = 0; index < poses * 33; index++) {
    const joint = index % 33;
    view.setFloat64(offset + index * 24, joint >= 27 ? ankleX : 0.5, true);
    view.setFloat64(offset + index * 24 + 8, joint >= 27 ? ankleY : joint >= 23 ? 0.58 : 0.26, true);
    view.setFloat64(offset + index * 24 + 16, 0.99, true);
  }
  return readPortraitInfo(view.buffer);
}

test("발목 신뢰도가 높아도 발목이 사진 밖이면 전신 경계를 만들지 않는다", () => {
  assert.ok(portrait(1, 1).boundaries);
  assert.equal(portrait(1, 1, 0.5, 1.15).boundaries, null);
  assert.equal(portrait(1, 1, -0.1).boundaries, null);
});

test("조절을 시작한 값으로 손을 떼면 얼굴·체형·피부의 빈 조정 기록이 생기지 않는다", () => {
  for (const [panel, key] of [["face", "faceSize"], ["body", "shoulder"], ["skin", "smooth"]] as const) {
    assert.notEqual(withValue(neutralEdit, panel, 0, key, 25), neutralEdit);
    assert.equal(withValue(neutralEdit, panel, 0, key, 0), neutralEdit);
  }
});

test("검출 중 색감만 열리고, 얼굴과 포즈가 정확히 하나씩 있을 때 체형을 연다", () => {
  assert.equal(panelBlockedReason("color", undefined, true, t), "");
  for (const panel of ["face", "skin", "body"] as const) {
    assert.match(panelBlockedReason(panel, undefined, true, t), /찾는 중/);
  }
  for (const [faces, poses] of [[0, 0], [1, 0], [2, 1], [1, 2]]) {
    assert.match(panelBlockedReason("body", portrait(faces, poses), false, t), /한 사람/);
  }
  assert.equal(panelBlockedReason("body", portrait(1, 1), false, t), "");
});

test("실제 체형 목록에서 상반신에는 세 항목만 열리고 전신에는 보이는 부위를 모두 쓴다", () => {
  const fields = bodyGroups("ko").flatMap((group) => group.fields);
  const available = (info: ReturnType<typeof portrait>) =>
    fields.filter((field) => !fieldBlockedReason(field, "body", info, t)).map((field) => field.key);
  assert.deepEqual(available(portrait(1, 1, 0.5, 1.15)), ["shoulder", "trapezius", "neckWidth"]);
  assert.equal(available({ ...portrait(1, 1), hasMask: true }).length, fields.length);
  assert.ok(!available(portrait(1, 1)).includes("waistContour"));
});
