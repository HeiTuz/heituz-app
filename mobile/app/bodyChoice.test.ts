import assert from "node:assert/strict";
import { test } from "node:test";
import { ENROLLMENT_BODY_TYPES, enrollmentBodySex } from "../../shared/cloud/enrollment";
import {
  BODIES, LEGACY_BODY_IDS, bodyHintKey, bodyLabelKey, bodyName, bodySexOf,
  keepBodyForSex, syncBodyPickerSex, toggleBodyChoice,
} from "./faceModel";
import { ALL_LOCALES, translate } from "./i18nCore";

test("화면 체형 목록은 서버 키와 같고 성별마다 8개이며 중복이 없다", () => {
  const values = BODIES.map((body) => body.value);
  assert.deepEqual([...values].sort(), [...ENROLLMENT_BODY_TYPES].sort());
  assert.equal(new Set(values).size, values.length);
  for (const sex of ["f", "m"] as const) assert.equal(values.filter((value) => enrollmentBodySex(value) === sex).length, 8);
  for (const value of values) assert.equal(bodySexOf(value), enrollmentBodySex(value));
});

test("모든 언어가 새 체형 16종의 이름과 설명을 갖고 옛 키는 서버 키와 겹치지 않는다", () => {
  for (const locale of ALL_LOCALES) {
    for (const { value } of BODIES) {
      assert.notEqual(translate(locale, bodyLabelKey(value)), bodyLabelKey(value), `${locale} ${value} 이름`);
      assert.notEqual(translate(locale, bodyHintKey(value)), bodyHintKey(value), `${locale} ${value} 설명`);
    }
    assert.notEqual(translate(locale, "body.legacy"), "body.legacy");
  }
  for (const legacy of LEGACY_BODY_IDS) assert.equal((ENROLLMENT_BODY_TYPES as ReadonlyArray<string>).includes(legacy), false);
});

test("성별을 바꾸면 다른 성별의 체형만 지운다", () => {
  assert.equal(keepBodyForSex("f_slim", "f"), "f_slim");
  assert.equal(keepBodyForSex("f_slim", "m"), null);
  assert.equal(keepBodyForSex("m_heavy", "f"), null);
  assert.equal(keepBodyForSex(null, "m"), null);
});

test("이름은 새 체형이면 성별과 함께, 옛 값이면 예전 체형으로 보인다", () => {
  const t = (key: Parameters<typeof translate>[1]) => translate("ko", key);
  assert.equal(bodyName(t, "f_average"), "여성 · 보통");
  assert.equal(bodyName(t, "m_average"), "남성 · 보통");
  assert.equal(bodyName(t, "medium"), "예전 체형");
  assert.equal(bodyName(t, "average"), "예전 체형");
  assert.equal(bodyLabelKey("glamorous"), "body.legacy");
});

test("체형 선택 토글과 외부 값 변경에 따른 성별 탭 동기화가 일관된다", () => {
  assert.equal(toggleBodyChoice(null, "m_athletic"), "m_athletic");
  assert.equal(toggleBodyChoice("m_athletic", "m_athletic"), null);
  assert.equal(toggleBodyChoice("m_athletic", "m_slim"), "m_slim");

  // 저장소에서 남성 체형이 뒤늦게 읽히거나 외부에서 다른 성별 체형으로 바뀌면 해당 성별 탭으로 맞춘다.
  assert.equal(syncBodyPickerSex("f", null, "m_athletic", false), "m");
  assert.equal(syncBodyPickerSex("f", "f_slim", "m_muscular", false), "m");
  assert.equal(syncBodyPickerSex("m", "m_athletic", "f_slim", false), "f");

  // 외부에서 null로 초기화되면 기본 여성 탭으로 돌아가지만, 사용자가 탭 전환·해제로 비운 경우엔 현재 탭을 유지한다.
  assert.equal(syncBodyPickerSex("m", "m_athletic", null, false), "f");
  assert.equal(syncBodyPickerSex("m", "f_slim", null, true), "m");
  assert.equal(syncBodyPickerSex("m", "m_athletic", null, true), "m");
  assert.equal(syncBodyPickerSex("m", null, null, false), "m");
});
