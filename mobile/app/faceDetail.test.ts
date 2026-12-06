import assert from "node:assert/strict";
import { test } from "node:test";
import { faceKeyLabels } from "../../ui/src/components/canvas-mode/retouch/faceRows";
import { PORTRAIT_FACE_SUBTABS, PORTRAIT_BLEMISH_KEYS, PORTRAIT_SKIN_KEYS, PORTRAIT_EYE_KEYS, PORTRAIT_MAKEUP_KEYS } from "../../ui/src/components/canvas-mode/retouch/portraitVisibleKeys";
import { faceRange } from "../../ui/src/lib/retouch/faceKeys";
import { bodyGroups, skinGroups } from "./bodySkinDetail";
import { textFor } from "./detailText";
import { faceGroups, mobileFaceKeys } from "./faceDetail";

test("얼굴의 묶음·순서·한글 이름·슬라이더 범위가 데스크톱과 같고 모바일 추가 키 둘만 더 있다", () => {
  const labels = faceKeyLabels(textFor("ko"));
  const expected = PORTRAIT_FACE_SUBTABS.map((group) => ({
    id: group.id,
    fields: mobileFaceKeys(group).map((key) => ({ key, label: labels[key], minimum: faceRange(key).min, maximum: faceRange(key).max })),
  }));
  const actual = faceGroups("ko").map(({ id, fields }) => ({
    id,
    fields: fields.map(({ key, label, minimum, maximum }) => ({ key, label, minimum, maximum })),
  }));
  assert.deepEqual(actual, expected);
});

test("피부는 데스크톱에서 보이는 키를 따르고 smooth만 피부 묶음 맨 앞에 더 연다", () => {
  assert.deepEqual(skinGroups("ko").flatMap(({ fields }) => fields.map(({ key }) => key)),
    [...PORTRAIT_BLEMISH_KEYS, "smooth", ...PORTRAIT_SKIN_KEYS, ...PORTRAIT_EYE_KEYS, ...PORTRAIT_MAKEUP_KEYS]);
});

test("체형 상한을 화면에서 지키고 허벅지의 화면 부호를 반대로 둔다", () => {
  const fields = new Map(bodyGroups("ko").flatMap((group) => group.fields.map((field) => [field.key, field])));
  for (const [key, min, max] of [
    ["torso", -90, 5], ["neckLength", -100, 30], ["waistLength", -45, 100],
    ["trapezius", 0, 50], ["neckWidth", 0, 85], ["arm", -80, 60],
    ["bodyWidth", -85, 100], ["pelvis", 0, 10], ["thigh", -75, 80],
  ] as const) assert.deepEqual([fields.get(key)?.minimum, fields.get(key)?.maximum], [min, max], key);
});

test("모바일이 더 여는 얼굴 키는 M자 입술과 눈 크기 균형 둘뿐이고 데스크톱 범위를 따른다", () => {
  const desktop = new Set<string>(PORTRAIT_FACE_SUBTABS.flatMap((group) => group.keys));
  const added = faceGroups("ko").flatMap(({ fields }) => fields).filter(({ key }) => !desktop.has(key));
  assert.deepEqual(added.map(({ key, minimum, maximum }) => [key, minimum, maximum]), [["eyeBalance", 0, 100], ["lipMShape", -100, 100]]);
  const keysOf = (id: string) => faceGroups("ko").find((group) => group.id === id)?.fields.map(({ key }) => key);
  assert.deepEqual(keysOf("mouth"), ["mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "lipMShape", "mouthTilt"]);
  assert.equal(keysOf("eyes")?.at(-1), "eyeBalance");
});

test("피부 smooth는 데스크톱 범위(0..100)로 열리고 기본 설정에서도 보인다", () => {
  const fields = skinGroups("ko").find((group) => group.id === "skin")?.fields;
  assert.deepEqual(fields?.slice(0, 2).map(({ key, minimum, maximum }) => [key, minimum, maximum]), [["smooth", 0, 100], ["texture", -100, 100]]);
});
