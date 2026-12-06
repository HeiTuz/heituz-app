// C2 독립 기준: 같은 의도를 (a) 모바일 EditValues -> toEditRecipe -> toRetouchRecipe 와
// (b) 데스크톱 함수(packRender.mjs 방식: DEFAULT_RECIPE, normalizeBody, withFaceValue, selectFace)로 따로 만든 레시피로 만들어
// 필드별로 비교한다. 두 쪽이 같은 매핑 함수를 거치지 않으므로 매핑 오류가 양쪽에 같이 들어가 ΔE 0이 되는 일을 막는다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp";
import { DEFAULT_FACE, blankFace, withFaceLink, withFaceValue } from "../ui/src/lib/retouch/faceKeys";
import { DEFAULT_RECIPE, normalizeBody, selectFace, withColor, withLevels, type RetouchRecipe } from "../ui/src/lib/retouch/recipe";
import { DEFAULT_SKIN } from "../ui/src/lib/retouch/skinRecipe";
import defaults from "../mobile/engine-harness/warpProbeRecipe.json";
import { neutralEdit, type EditValues } from "../mobile/app/editModel";
import { toEditRecipe, toRetouchRecipe } from "../mobile/app/editRecipe";

const hex = "c".repeat(64);
const ctx = {
  source: { sha256: hex, width: 2048, height: 2731, workingLongEdge: 2048 },
  detection: null, selectedFace: 1, auto: null,
};
const boundaries = { neck: 0.18, waist: 0.47, feet: 0.93 };
const levels = { inBlack: 0.02, gamma: 1.1, inWhite: 0.97, outBlack: 0, outWhite: 1 };

/** 같은 의도. 모바일 쪽은 UI 값(-100..100)과 강도, 데스크톱 쪽은 엔진 값으로 따로 적는다. */
function mobileEdit(intensity: number): EditValues {
  return {
    ...neutralEdit,
    intensity,
    color: { brightness: 10, contrast: -5, saturation: 0, temperature: 12 },
    face: { 0: { faceSize: 25, eyeSize: -20 }, 1: { jaw: -40, chinLength: 30, noseWidth: -10, faceWidth: 20, lipMShape: -60, eyeBalance: 70 } },
    faceSides: { 0: { unlinked: ["eyeSize"], right: { eyeSize: 15 } } },
    // 허벅지는 화면 값이 저장값의 부호를 뒤집는다. 여기는 저장값을 적는다.
    body: { shoulder: 30, thigh: -25, bodyWidth: -40, waistContourLeft: 20, waistContourRight: 20, height: 15, headSize: -30, legs: 40 },
    skin: { smooth: 40, texture: -30, sharpness: 10 },
  };
}

function desktopRecipe(intensity: number): RetouchRecipe {
  const k = intensity / 100;
  let recipe: RetouchRecipe = { ...DEFAULT_RECIPE, face: blankFace(0) };
  recipe = { ...recipe, face: withFaceValue(recipe.face, "faceSize", 25 * k) };
  recipe = { ...recipe, face: withFaceValue(recipe.face, "eyeSize", -20 * k) };
  recipe = { ...recipe, face: withFaceLink(recipe.face, "eyeSize", false) };
  recipe = { ...recipe, face: withFaceValue(recipe.face, "eyeSize", 15 * k, "right") };
  recipe = selectFace(recipe, 1);
  for (const [key, value] of [["jaw", -40], ["chinLength", 30], ["noseWidth", -10], ["faceWidth", 20], ["lipMShape", -60], ["eyeBalance", 70]] as const) {
    recipe = { ...recipe, face: withFaceValue(recipe.face, key, value * k) };
  }
  const engine = (ui: number) => (ui / 100) * k;
  const body = normalizeBody({
    ...DEFAULT_BODY, ...boundaries, shoulder: engine(30), thigh: engine(-25), bodyWidth: engine(-40),
    waistContourLeft: engine(20), waistContourRight: engine(20), height: engine(15), headSize: engine(-30), legs: engine(40),
  });
  recipe = withColor(withLevels({ ...recipe, body }, "rgb", levels), { brightness: 10, contrast: -5, temperature: 12 });
  return { ...recipe, skin: { ...DEFAULT_SKIN, selected: 1, smooth: 40 * k, texture: -30 * k, sharpness: 10 * k } };
}

/** 숫자는 1e-9 허용으로, 나머지는 정확히 비교해 다른 경로를 모두 모은다. */
function diff(a: unknown, b: unknown, path = ""): string[] {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 ? [] : [`${path}: ${a} != ${b}`];
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((key) => diff((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`));
  }
  return a === b ? [] : [`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`];
}

function mobileRecipe(intensity: number): RetouchRecipe {
  const recipe = toEditRecipe({ ...mobileEdit(intensity) }, ctx);
  const patch = toRetouchRecipe({ ...recipe, levels }, { boundaries });
  return { ...DEFAULT_RECIPE, ...patch, skin: { ...DEFAULT_SKIN, ...patch.skin } };
}

for (const intensity of [50, 100]) {
  test(`강도 ${intensity}: toRetouchRecipe 출력이 데스크톱 함수로 만든 레시피와 필드별로 같다`, () => {
    assert.deepEqual(diff(mobileRecipe(intensity), desktopRecipe(intensity)), []);
  });
}

test("warpProbeRecipe.json의 버전 키는 데스크톱 DEFAULT_FACE·DEFAULT_BODY와 같다", () => {
  const versionKeys = (group: object) => Object.entries(group).filter(([key]) => key.endsWith("Version"));
  assert.deepEqual(Object.fromEntries(versionKeys(defaults.face)), Object.fromEntries(versionKeys(DEFAULT_FACE)));
  assert.deepEqual(Object.fromEntries(versionKeys(defaults.body)), Object.fromEntries(versionKeys(DEFAULT_BODY)));
});

test("json 기본 체형과 데스크톱 DEFAULT_BODY의 값 차이는 legs 하나뿐이고 어댑터가 0으로 되돌린다", () => {
  const body = DEFAULT_BODY as unknown as Record<string, unknown>;
  const different = Object.entries(defaults.body).filter(([key, value]) => body[key] !== value).map(([key]) => key);
  assert.deepEqual(different, ["legs"]);
  const patch = toRetouchRecipe(toEditRecipe(neutralEdit, ctx), { boundaries: null });
  assert.equal(patch.body.legs, DEFAULT_BODY.legs);
});

test("경계를 못 찾은 사진은 데스크톱 기본 경계(neck·waist·feet)로 그린다", () => {
  const patch = toRetouchRecipe(toEditRecipe(neutralEdit, ctx), { boundaries: null });
  assert.deepEqual([patch.body.neck, patch.body.waist, patch.body.feet], [DEFAULT_BODY.neck, DEFAULT_BODY.waist, DEFAULT_BODY.feet]);
});

test("비교기는 한 키의 차이도 경로와 함께 잡는다", () => {
  const desktop = desktopRecipe(100);
  const nudged = { ...desktop, body: { ...desktop.body, shoulder: desktop.body.shoulder! + 0.01 } };
  assert.deepEqual(diff(mobileRecipe(100), nudged), [`.body.shoulder: ${mobileRecipe(100).body.shoulder} != ${nudged.body.shoulder}`]);
});
