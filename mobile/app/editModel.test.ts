import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultLookSelection } from "../modules/render/color/lookCatalog";
import { LOOK_STRENGTH_KEY, localizedColorFields, localizedIntensityField, localizedLookStrengthField, withValue } from "./EditorFields";
import { editedSince, neutralEdit, renderedEdit, resetFace, sameEdit, setFaceLink, setFaceValue, withLook, type EditValues } from "./editModel";

const shaped: EditValues = {
  ...neutralEdit,
  color: { brightness: 10, contrast: 0, saturation: 0, temperature: 0 },
  auto: "combo",
  look: { id: "film", strength: 60 },
  face: { 0: { eyeSize: 30 } },
  faceSides: { 0: { unlinked: ["eyeSize"], right: { eyeSize: 10 } } },
  body: { shoulder: 20 },
  skin: { smooth: 25 },
  intensity: 80,
};

test("검출을 기다리는 중에는 얼굴 수와 상관없이 값을 지우지 않는다", () => {
  assert.equal(renderedEdit(shaped, true, null), shaped);
  assert.equal(renderedEdit(shaped, true, 0), shaped);
});

test("검출이 끝났는데 결과가 없거나 얼굴이 0명이면 인물 값만 비우고 색감은 남긴다", () => {
  for (const faces of [null, 0]) {
    const drawn = renderedEdit(shaped, false, faces);
    assert.deepEqual(drawn.face, {});
    assert.deepEqual(drawn.body, {});
    assert.deepEqual(drawn.skin, {});
    assert.equal("faceSides" in drawn, false);
    assert.deepEqual(drawn.color, shaped.color);
    assert.equal(drawn.auto, "combo");
    assert.deepEqual(drawn.look, shaped.look);
    assert.equal(drawn.intensity, 80);
  }
});

test("얼굴이 하나라도 찾아졌으면 값을 그대로 둔다", () => {
  assert.equal(renderedEdit(shaped, false, 1), shaped);
  assert.equal(renderedEdit(shaped, false, 3), shaped);
});

test("얼굴 값을 바꿨다가 원래대로 돌리면 처음과 같고 빈 항목이 남지 않는다", () => {
  const changed = setFaceValue(neutralEdit, 0, "faceSize", 25);
  assert.equal(sameEdit(changed, neutralEdit), false);
  const back = setFaceValue(changed, 0, "faceSize", 0);
  assert.deepEqual(back.face, {});
  assert.equal("faceSides" in back, false);
  assert.equal(sameEdit(back, neutralEdit), true);
  const reset = resetFace(setFaceLink(changed, 0, "faceSize", false), 0, ["faceSize"]);
  assert.equal(sameEdit(reset, neutralEdit), true);
});

test("키 순서와 빈 항목 모양이 달라도 같은 값이면 같다", () => {
  const a: EditValues = { ...neutralEdit, face: { 0: { eyeSize: 5, noseSize: 7 } }, skin: { smooth: 0 } };
  const b: EditValues = { ...neutralEdit, face: { 0: { noseSize: 7, eyeSize: 5 }, 1: {} }, faceSides: {} };
  assert.equal(sameEdit(a, b), true);
  assert.equal(sameEdit(a, { ...b, face: { 0: { noseSize: 7, eyeSize: 6 } } }), false);
  assert.equal(sameEdit(withLook(neutralEdit, { id: "film", strength: 50 }), neutralEdit), false);
});

test("숫자를 눌러 초기화하면 전체 강도는 100으로, 룩 강도는 그 룩의 기본 강도로 돌아간다", () => {
  const t = (key: string) => key;
  const intensity = localizedIntensityField(t as never);
  assert.equal(intensity.neutral, 100);
  assert.equal(withValue({ ...neutralEdit, intensity: 40 }, "color", 0, "intensity", intensity.neutral ?? 0).intensity, 100);
  const look = { id: "film", strength: 20 } as const;
  const field = localizedLookStrengthField(t as never, look);
  assert.equal(field.neutral, defaultLookSelection("film").strength);
  const reset = withValue(withLook(neutralEdit, look), "color", 0, LOOK_STRENGTH_KEY, field.neutral ?? 0);
  assert.equal(reset.look?.strength, defaultLookSelection("film").strength);
  // 색 슬라이더는 neutral이 없어 0으로 돌아간다.
  assert.equal(localizedColorFields(t as never).every((color) => color.neutral === undefined), true);
});

test("새 편집은 중립값과 같으면 바꾼 게 없고, 전체 강도만 움직인 것도 바꾼 게 아니다", () => {
  assert.equal(editedSince(neutralEdit, null), false);
  assert.equal(editedSince({ ...neutralEdit, intensity: 40 }, null), false);
  assert.equal(editedSince(withValue(neutralEdit, "color", 0, "brightness", 5), null), true);
});

test("다시 연 보정본은 되살린 값과 같으면 바꾼 게 없고, 얼굴 값을 바꿨다 돌려도 같다", () => {
  assert.equal(editedSince(shaped, shaped), false);
  assert.equal(editedSince(neutralEdit, shaped), true);
  const touched = setFaceValue(shaped, 1, "faceSize", 9);
  assert.equal(editedSince(touched, shaped), true);
  assert.equal(editedSince(setFaceValue(touched, 1, "faceSize", 0), shaped), false);
  assert.equal(editedSince({ ...shaped, intensity: 70 }, shaped), true);
});
