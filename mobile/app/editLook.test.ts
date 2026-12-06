import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEditRecipe } from "../../shared/retouch/editRecipe";
import { defaultLookSelection, LOOK_IDS, lookSha256 } from "../modules/render/color/lookCatalog";
import { activeLook, hasEdits, neutralEdit, withLook, type EditValues } from "./editModel";
import { LOOK_STRENGTH_KEY, localizedColorFields, resetFields, valueOf, withValue } from "./EditorFields";
import { ALL_LOCALES, translate } from "./i18nCore";
import { fromEditRecipe, toEditRecipe, toRetouchRecipe, type RecipeContext } from "./editRecipe";

const hex = "d".repeat(64);
const ctx: RecipeContext = {
  source: { sha256: hex, width: 3024, height: 4032, workingLongEdge: 2048 },
  detection: null, selectedFace: 0, auto: null,
};

test("룩은 편집으로 센다. 강도 0은 고른 채로 두되 그리지 않는다", () => {
  assert.equal(hasEdits(neutralEdit), false);
  const film: EditValues = { ...neutralEdit, look: defaultLookSelection("film") };
  assert.equal(hasEdits(film), true);
  assert.deepEqual(activeLook(film), { id: "film", strength: 100 });
  const zero: EditValues = { ...neutralEdit, look: { id: "film", strength: 0 } };
  assert.equal(hasEdits(zero), true);
  assert.equal(activeLook(zero), null);
  assert.equal(activeLook(neutralEdit), null);
});

test("룩 10개는 어떤 강도로 저장했다 읽어도 id와 강도가 그대로 돌아오고 해시가 레시피에 적힌다", () => {
  for (const id of LOOK_IDS) {
    for (const strength of [0, 37, defaultLookSelection(id).strength, 100]) {
      const edit: EditValues = { ...neutralEdit, look: { id, strength }, color: { brightness: 5, contrast: 0, saturation: 0, temperature: -3 } };
      const recipe = toEditRecipe(edit, ctx);
      assert.deepEqual(recipe.look, { id, sha256: lookSha256(id), strength });
      const stored = parseEditRecipe(JSON.parse(JSON.stringify(recipe)));
      assert.deepEqual(fromEditRecipe(stored), { edit, loss: [] });
    }
  }
  assert.equal(toEditRecipe(neutralEdit, ctx).look, null);
  assert.equal("look" in fromEditRecipe(toEditRecipe(neutralEdit, ctx)).edit, false);
});

test("앱이 모르는 룩이나 해시가 다른 룩은 edit에 넣지 않고 재생 간극으로 보고한다", () => {
  const recipe = toEditRecipe({ ...neutralEdit, look: { id: "film", strength: 80 } }, ctx);
  const other = { ...recipe, look: { id: "film", sha256: "e".repeat(64), strength: 80 } };
  assert.deepEqual(fromEditRecipe(other), { edit: neutralEdit, loss: [{ key: "look", value: "film", replay: true }] });
  const desktop = { ...recipe, look: { id: "FT000000001", sha256: lookSha256("film"), strength: 80 } };
  assert.equal(fromEditRecipe(desktop).edit.look, undefined);
  assert.deepEqual(fromEditRecipe(desktop).loss.map(({ key }) => key), ["look"]);
});

test("데스크톱 레시피로 옮기는 변환이 없는 룩은 조용히 빼지 않고 던진다", () => {
  const recipe = toEditRecipe({ ...neutralEdit, look: defaultLookSelection("golden") }, ctx);
  assert.throws(() => toRetouchRecipe(recipe, { boundaries: null }), /look/);
  assert.doesNotThrow(() => toRetouchRecipe(toEditRecipe(neutralEdit, ctx), { boundaries: null }));
});

test("룩 강도 슬라이더는 고른 룩의 강도만 바꾸고, 룩이 없으면 아무것도 바꾸지 않는다", () => {
  const film = withLook(neutralEdit, defaultLookSelection("film"));
  assert.equal(valueOf(film, "color", 0, LOOK_STRENGTH_KEY), 100);
  assert.deepEqual(withValue(film, "color", 0, LOOK_STRENGTH_KEY, 42).look, { id: "film", strength: 42 });
  assert.equal(withValue(neutralEdit, "color", 0, LOOK_STRENGTH_KEY, 42), neutralEdit);
  assert.equal(valueOf(neutralEdit, "color", 0, LOOK_STRENGTH_KEY), 0);
});

test("룩 없음은 키를 지운 정규형이고, 색감 항목 되돌리기가 룩만 지운다", () => {
  const edit: EditValues = { ...withLook(neutralEdit, defaultLookSelection("peach")), color: { brightness: 7, contrast: 0, saturation: 0, temperature: 0 } };
  assert.equal("look" in withLook(edit, null), false);
  const reset = resetFields(edit, "color", 0, ["look"]);
  assert.equal("look" in reset, false);
  assert.equal(reset.color.brightness, 7);
  assert.equal(resetFields(edit, "color", 0, ["brightness"]).look?.id, "peach");
});

test("색감 탭 항목에 룩이 있고, 룩 이름과 UI 문구가 다섯 언어 모두 있다", () => {
  assert.ok(localizedColorFields((key) => translate("ko", key)).some(({ key }) => key === "look"));
  for (const locale of ALL_LOCALES) {
    for (const id of LOOK_IDS) assert.ok(translate(locale, `look.${id}`).trim().length > 0, `${locale} ${id}`);
    assert.equal(new Set(LOOK_IDS.map((id) => translate(locale, `look.${id}`))).size, 10, `${locale} 이름이 서로 다르다`);
  }
  assert.equal(translate("ko", "look.clear"), "맑음");
  assert.equal(translate("en", "look.golden"), "Golden");
});

test("룩을 없음으로 돌렸다가 다시 고르면 저장본과 키 순서까지 같아 바뀐 것 없음으로 읽힌다", () => {
  const saved: EditValues = { ...neutralEdit, look: defaultLookSelection("film"), color: { brightness: 5, contrast: 0, saturation: 0, temperature: 0 } };
  const stored = fromEditRecipe(parseEditRecipe(JSON.parse(JSON.stringify(toEditRecipe(saved, ctx))))).edit;
  const again = withLook(withLook(stored, null), defaultLookSelection("film"));
  assert.equal(JSON.stringify(again), JSON.stringify(stored));
});
