import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEditRecipe } from "../../shared/retouch/editRecipe";
import { neutralEdit, setFaceLink, setFaceValue, type EditValues } from "./editModel";
import { fromEditRecipe, toEditRecipe, type RecipeContext } from "./editRecipe";
import { skinGroups } from "./bodySkinDetail";
import { ALL_LOCALES, translate } from "./i18nCore";
import { applyOneTap, ONETAP_FACE, ONETAP_SKIN } from "./onetapPortrait";

const SKIN = { smooth: 30, eyeBrightness: 25, whitesCleanse: 10 };
const FACE = { jaw: 10, eyeSize: 10 };
const ctx: RecipeContext = {
  source: { sha256: "d".repeat(64), width: 3024, height: 4032, workingLongEdge: 2048 },
  detection: null, selectedFace: 0,
  auto: { color: { saturation: 4, contrast: 6 }, levelsRgb: null, sliders: null, diag: {} },
};

test("원탭 중은 정해진 값을 그대로 쓰고 체형·수동 색감·룩은 건드리지 않는다", () => {
  assert.deepEqual(ONETAP_SKIN, SKIN);
  assert.deepEqual(ONETAP_FACE, FACE);
  const start: EditValues = { ...neutralEdit, color: { brightness: 7, contrast: 0, saturation: 0, temperature: -3 }, look: { id: "film", strength: 80 }, body: { chest: 20 } };
  const { edit, withFace } = applyOneTap(start, 1, 0);
  assert.equal(withFace, true);
  assert.equal(edit.auto, "fourSlider");
  assert.deepEqual(edit.skin, SKIN);
  assert.deepEqual(edit.face[0], FACE);
  assert.deepEqual([edit.color, edit.look, edit.body, edit.intensity], [start.color, start.look, start.body, start.intensity]);
});

test("이미 있던 값은 이 키들에 한해 덮어쓰고 두 번 눌러도 같다. 다른 키는 남는다", () => {
  const start: EditValues = {
    ...neutralEdit, auto: "levels", skin: { smooth: 80, texture: -40, shine: 15 },
    face: { 0: { jaw: -25, faceWidth: 12 } },
  };
  const once = applyOneTap(start, 1, 0).edit;
  assert.equal(once.auto, "fourSlider");
  assert.deepEqual(once.skin, { ...SKIN, texture: -40, shine: 15 });
  assert.deepEqual(once.face[0], { jaw: 10, faceWidth: 12, eyeSize: 10 });
  assert.deepEqual(applyOneTap(once, 1, 0).edit, once);
});

test("좌우를 나눈 턱선도 양쪽을 같은 값으로 맞춘다", () => {
  const split = setFaceValue(setFaceLink(neutralEdit, 0, "jaw", false), 0, "jaw", -30, "right");
  const { edit } = applyOneTap(split, 1, 0);
  assert.deepEqual(edit.face[0], FACE);
  assert.equal(edit.faceSides?.[0]?.right.jaw, 10);
});

test("얼굴이 없으면 자동 색감만 켜고 피부·얼굴 값은 만들지 않는다", () => {
  const { edit, withFace } = applyOneTap(neutralEdit, 0, 0);
  assert.equal(withFace, false);
  assert.deepEqual(edit, { ...neutralEdit, auto: "fourSlider" });
});

test("얼굴 값은 고른 얼굴에만 쓰고, 범위를 벗어난 번호는 마지막 얼굴로 맞춘다", () => {
  assert.deepEqual(Object.keys(applyOneTap(neutralEdit, 3, 1).edit.face), ["1"]);
  assert.deepEqual(Object.keys(applyOneTap(neutralEdit, 2, 9).edit.face), ["1"]);
  assert.deepEqual(Object.keys(applyOneTap(neutralEdit, 2, -1).edit.face), ["0"]);
});

test("결과는 레시피에 값으로 남고 읽으면 같은 편집이 돌아온다", () => {
  const { edit } = applyOneTap(neutralEdit, 1, 0);
  const recipe = parseEditRecipe(JSON.parse(JSON.stringify(toEditRecipe(edit, ctx))));
  assert.equal(recipe.auto?.candidate, "fourSlider");
  assert.deepEqual(recipe.skin, SKIN);
  assert.deepEqual(recipe.faces["0"]?.values, FACE);
  assert.deepEqual(recipe.body, {});
  const back = fromEditRecipe(recipe);
  assert.deepEqual(back.loss, []);
  assert.deepEqual(back.edit.skin, SKIN);
  assert.deepEqual(back.edit.face, { 0: FACE });
  assert.equal(back.edit.auto, "fourSlider");
});

test("원탭이 쓰는 피부 키는 모두 화면 슬라이더 범위 안이고 피부 항목에 노출된다", () => {
  const fields = new Map(skinGroups("ko").flatMap(({ fields: rows }) => rows.map((row) => [row.key, row])));
  for (const [key, value] of Object.entries(SKIN)) {
    const field = fields.get(key);
    assert.ok(field, key);
    assert.ok(value >= (field.minimum ?? 0) && value <= (field.maximum ?? 100), key);
  }
});

test("원탭 문구는 5개 언어에 모두 있고 서로 다르다", () => {
  for (const key of ["editor.onetap", "editor.onetapDone", "editor.onetapNoFace"] as const) {
    const texts = ALL_LOCALES.map((locale) => translate(locale, key));
    assert.ok(texts.every((text) => text.trim() !== ""), key);
    assert.equal(new Set(texts).size, ALL_LOCALES.length, key);
  }
});
