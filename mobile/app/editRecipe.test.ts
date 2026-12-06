import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEditRecipe } from "../../shared/retouch/editRecipe";
import { addColorParams, colorParamsForSliders } from "../modules/render/color/colorParams";
import type { AutoColorResult } from "../modules/render/color/autoColor";
import { neutralEdit, setFaceLink, setFaceValue, type EditValues } from "./editModel";
import { AUTO_ALGORITHM, autoFromRecipe, fromEditRecipe, toEditRecipe, toRetouchRecipe, type RecipeContext } from "./editRecipe";

const hex = "b".repeat(64);
const base: RecipeContext = {
  source: { sha256: hex, width: 3024, height: 4032, workingLongEdge: 2048 },
  detection: { backend: "mediapipe", version: "sha256-" + hex, topology: "mediapipe-478", packetSha256: hex },
  selectedFace: 1,
  auto: null,
};

function manualEdit(): EditValues {
  let edit: EditValues = { ...neutralEdit, intensity: 70, body: { shoulder: 30, waistContourLeft: 20, waistContourRight: 20, thigh: -25 } };
  edit = setFaceValue(edit, 0, "faceSize", 25);
  edit = setFaceValue(edit, 1, "jaw", -40);
  edit = setFaceLink(edit, 1, "eyeSize", false);
  edit = setFaceValue(edit, 1, "eyeSize", -20, "left");
  edit = setFaceValue(edit, 1, "eyeSize", 15, "right");
  return { ...edit, color: { brightness: 10, contrast: -5, saturation: 0, temperature: 12 }, skin: { smooth: 40, texture: -30 } };
}

const fourSlider = (sliders: { brightness: number; contrast: number; saturation: number; temperature: number }): AutoColorResult =>
  ({ color: colorParamsForSliders(sliders), levelsRgb: null, sliders, diag: {} });

test("수동 편집은 레시피를 거쳐 JSON으로 저장했다 읽어도 그대로 돌아온다", () => {
  const edit = manualEdit();
  const recipe = toEditRecipe(edit, base);
  assert.deepEqual(fromEditRecipe(recipe).edit, edit);
  const stored = parseEditRecipe(JSON.parse(JSON.stringify(recipe)));
  assert.deepEqual(fromEditRecipe(stored), { edit, loss: [] });
  assert.deepEqual(fromEditRecipe(toEditRecipe(neutralEdit, base)).edit, neutralEdit);
});

test("원탭 자동은 저장 시점의 숫자로 굳고 복원하면 수동값과 후보 이름이 돌아온다", () => {
  const auto = fourSlider({ brightness: 8, contrast: 5, saturation: 3, temperature: -6 });
  const edit: EditValues = { ...manualEdit(), auto: "fourSlider" };
  const recipe = toEditRecipe(edit, { ...base, auto });
  assert.equal(recipe.color.brightness, 18);
  assert.equal(recipe.color.temperature, 6);
  assert.deepEqual(recipe.auto?.filled.brightness, 8);
  assert.equal(recipe.auto?.candidate, "fourSlider");
  assert.deepEqual(fromEditRecipe(recipe).edit, edit);
});

test("combo의 소수 자동값과 levels도 굳고, 수동값은 소수 오차 없이 돌아온다", () => {
  const levelsRgb = { inBlack: 0.01, gamma: 1.05, inWhite: 0.99, outBlack: 0, outWhite: 1 };
  const auto: AutoColorResult = { color: { temperature: 3.15, tint: -1.4 }, levelsRgb, sliders: null, diag: {} };
  const edit: EditValues = { ...neutralEdit, auto: "combo", color: { brightness: 0, contrast: 0, saturation: 0, temperature: 10 } };
  const recipe = toEditRecipe(edit, { ...base, auto });
  assert.equal(recipe.color.tint, -1.4);
  assert.deepEqual(recipe.levels, levelsRgb);
  assert.deepEqual(recipe.auto?.levels, levelsRgb);
  assert.deepEqual(fromEditRecipe(recipe).edit, edit);
});

test("수동값과 자동값의 합이 범위를 넘으면 범위로 자르고, 자동 값을 못 쟀으면 저장을 거부한다", () => {
  const edit: EditValues = { ...neutralEdit, auto: "fourSlider", color: { brightness: 90, contrast: 0, saturation: 0, temperature: 0 } };
  const recipe = toEditRecipe(edit, { ...base, auto: fourSlider({ brightness: 26, contrast: 0, saturation: 0, temperature: 0 }) });
  assert.equal(recipe.color.brightness, 100);
  assert.throws(() => toEditRecipe(edit, base), /자동/);
});

test("앱 렌더가 쓰는 합과 레시피에 저장한 color가 같다(범위를 넘어도)", () => {
  const auto = fourSlider({ brightness: 26, contrast: 0, saturation: 0, temperature: 0 });
  const edit: EditValues = { ...neutralEdit, auto: "fourSlider", color: { brightness: 90, contrast: 0, saturation: 0, temperature: 0 } };
  const recipe = toEditRecipe(edit, { ...base, auto });
  assert.deepEqual(addColorParams(colorParamsForSliders(edit.color), auto.color), recipe.color);
});

test("굳힌 자동 결과로 재생하면 수동 슬라이더와 합쳐 레시피의 color가 그대로 나온다", () => {
  const auto = fourSlider({ brightness: 8, contrast: 5, saturation: 3, temperature: -6 });
  const recipe = toEditRecipe({ ...manualEdit(), auto: "fourSlider" }, { ...base, auto });
  const { edit } = fromEditRecipe(recipe);
  assert.deepEqual(addColorParams(colorParamsForSliders(edit.color), autoFromRecipe(recipe)?.color ?? null), recipe.color);
  assert.equal(autoFromRecipe(toEditRecipe(manualEdit(), base)), null);
});

test("굳힌 값을 모바일이 따르지 못하면 loss로 보고하지만 데스크톱 변환은 그 값을 그대로 쓴다", () => {
  const recipe = toEditRecipe(manualEdit(), base);
  const keysOf = (changed: typeof recipe) => fromEditRecipe(changed).loss.map(({ key }) => key);
  const levels = { inBlack: 0.02, gamma: 1.1, inWhite: 1, outBlack: 0, outWhite: 1 };
  assert.deepEqual(keysOf({ ...recipe, levels }), ["levels"]);
  assert.deepEqual(keysOf({ ...recipe, look: { id: "film", sha256: hex, strength: 50 } }), ["look"]);
  assert.deepEqual(keysOf({ ...recipe, versions: { ...recipe.versions, face: { ...recipe.versions.face, eyeSizeVersion: 99 } } }), ["versions.face"]);
  assert.deepEqual(toRetouchRecipe({ ...recipe, levels }, { boundaries: null }).levels.rgb, levels);
});

test("체형 값이 화면 최소(0)보다 낮은 레시피는 던진다", () => {
  const recipe = toEditRecipe(manualEdit(), base);
  assert.throws(() => fromEditRecipe({ ...recipe, body: { shoulder: -30 } }), /범위/);
  assert.deepEqual(fromEditRecipe({ ...recipe, body: { chest: -30 } }).edit.body, { chest: -30 });
});

test("읽을 수 없는 얼굴·체형 키와 범위 밖 값은 조용히 넘기지 않고 던진다", () => {
  const recipe = toEditRecipe(manualEdit(), base);
  const withFace = (values: Record<string, number>) => ({ ...recipe, faces: { 0: { values, right: {}, unlinked: [] } } });
  assert.throws(() => fromEditRecipe(withFace({ noSuchKey: 5 })), /얼굴 조절 키/);
  assert.throws(() => fromEditRecipe(withFace({ eyeLevel: -5 })), /범위/);
  assert.throws(() => fromEditRecipe({ ...recipe, body: { neck: 10 } }), /체형 조절 키/);
  assert.throws(() => fromEditRecipe({ ...recipe, faces: { 0: { values: {}, right: {}, unlinked: ["faceSize"] } } }), /나눌 수 없는/);
});

test("앱이 되살리지 못하는 피부 키와 범위 밖 값은 loss로 보고하고 재생은 거부한다", () => {
  const recipe = toEditRecipe(manualEdit(), base);
  assert.deepEqual(fromEditRecipe(recipe).loss, []);
  const lossy = { ...recipe, skin: { smooth: 120, tone: 20, texture: -50, notAKey: 3 } };
  const { edit, loss } = fromEditRecipe(lossy);
  assert.deepEqual(loss.map(({ key }) => key).sort(), ["notAKey", "smooth", "tone"]);
  assert.deepEqual(edit.skin, { smooth: 120, texture: -50 });
  assert.throws(() => toRetouchRecipe(lossy, { boundaries: null }), /smooth/);
  const manualTint = { ...recipe, color: { ...recipe.color, tint: 7 } };
  assert.deepEqual(fromEditRecipe(manualTint).loss, [{ key: "tint", value: 7 }]);
});

test("예전 알고리즘으로 굳힌 자동값은 오경보 없이 되살리고 다시 저장해도 그 이름이 남는다", () => {
  const auto = fourSlider({ brightness: 8, contrast: 5, saturation: 3, temperature: -6 });
  const edit: EditValues = { ...manualEdit(), auto: "fourSlider" };
  const recipe = toEditRecipe(edit, { ...base, auto });
  const old = { ...recipe, auto: { ...recipe.auto!, algorithm: "autoColor.soft1" } };
  assert.deepEqual(fromEditRecipe(old).loss, []);
  const frozen = autoFromRecipe(old)!;
  assert.equal(toEditRecipe(fromEditRecipe(old).edit, { ...base, auto: frozen }).auto?.algorithm, "autoColor.soft1");
  // 이 앱이 새로 잰 결과는 지금 알고리즘 이름을 붙인다.
  assert.equal(toEditRecipe(edit, { ...base, auto }).auto?.algorithm, AUTO_ALGORITHM);
});
