import { SKIN_ROWS, skinKeyHelps, skinKeyLabels } from "../../ui/src/components/canvas-mode/retouch/skinRows";
import {
  PORTRAIT_BLEMISH_KEYS, PORTRAIT_EYE_KEYS, PORTRAIT_MAKEUP_KEYS, PORTRAIT_SKIN_KEYS,
} from "../../ui/src/components/canvas-mode/retouch/portraitVisibleKeys";
import type { SkinKey } from "../../ui/src/lib/retouch/skinRecipe";
import { faceKeyLabels } from "../../ui/src/components/canvas-mode/retouch/faceRows";
import { faceRange } from "../../ui/src/lib/retouch/faceKeys";
import { detailWord, textFor } from "./detailText";
import type { DetailKey } from "./detailTextTable";
import type { Field, FieldGroup } from "./EditorFields";
import { translate, type AppLocale } from "./i18nCore";

function neckSides(locale: AppLocale): Field[] {
  const names = faceKeyLabels(textFor(locale));
  return (["neckLeft", "neckRight"] as const).map((key) => ({
    key, faceKey: key, label: names[key], minimum: faceRange(key).min, maximum: faceRange(key).max,
  }));
}

/**
 * 체형 슬라이더 값은 엔진 범위 대비 퍼센트다. 정본 6.6절 상한 표(v1 잠정값)를 화면 범위에만 적용하고 엔진 수치는 바꾸지 않는다.
 * 표에 없는 방향은 데스크톱 범위를 그대로 쓴다. 허벅지·종아리는 데스크톱처럼 화면 값이 저장값의 부호를 뒤집으므로
 * 허벅지 상한 +0.75/-0.80은 화면 범위 -75..80이다.
 */
export function bodyGroups(locale: AppLocale): FieldGroup[] {
  const text = textFor(locale);
  const word = (key: DetailKey) => detailWord(locale, key);
  return [
    { id: "length", label: translate(locale, "editor.groupLength"), fields: [
      { key: "torso", label: word("waistTorso"), minimum: -90, maximum: 5, pose: "torso" },
      { key: "neckLength", label: word("waistNeckLength"), minimum: -100, maximum: 30, pose: "neckLength" },
      { key: "waistLength", label: word("waistWaistLength"), minimum: -45, maximum: 100, pose: "waistLength" },
      { key: "height", label: word("waistHeight"), minimum: 0, maximum: 100, pose: "height" },
      { key: "legs", label: text("canvas.retouch.bodyLegs"), minimum: 0, maximum: 100, pose: "legs" },
      { key: "headSize", label: text("canvas.retouch.fkHeadZoom"), minimum: -100, maximum: 100 },
    ] },
    { id: "upper", label: translate(locale, "editor.groupUpper"), fields: [
      { key: "shoulder", label: word("waistShoulder"), minimum: 0, maximum: 100, basic: true, pose: "shoulder" },
      { key: "trapezius", label: word("waistTrapezius"), minimum: 0, maximum: 50, basic: true, pose: "trapezius" },
      { key: "neckWidth", label: word("waistNeckWidth"), minimum: 0, maximum: 85, basic: true, pose: "neckWidth" },
      ...neckSides(locale),
      { key: "chest", label: word("waistChest"), minimum: -100, maximum: 100, pose: "chest" },
      { key: "arm", label: word("waistArm"), minimum: -80, maximum: 60, pose: "arm" },
      { key: "waistContour", label: word("waistWidth"), minimum: -100, maximum: 100 },
    ] },
    { id: "lower", label: translate(locale, "editor.groupLower"), fields: [
      { key: "bodyWidth", label: word("waistShape"), minimum: -85, maximum: 100, pose: "bodyWidth" },
      { key: "pelvis", label: word("waistPelvis"), minimum: 0, maximum: 10, pose: "pelvis" },
      { key: "thigh", label: `${word("waistLegThickness")} · ${word("waistThigh")}`, minimum: -75, maximum: 80, pose: "thigh" },
      { key: "shank", label: `${word("waistLegThickness")} · ${word("waistCalf")}`, minimum: -100, maximum: 100, pose: "shank" },
    ] },
  ];
}

const skinRanges = new Map(Object.values(SKIN_ROWS).flat().map((row) => [row.key, row]));

function skinField(locale: AppLocale, key: SkinKey): Field {
  const range = skinRanges.get(key);
  const text = textFor(locale);
  return {
    key, label: skinKeyLabels(text)[key], help: skinKeyHelps(text)[key],
    minimum: range?.min ?? 0, maximum: range?.max ?? 100,
  };
}

/** 데스크톱에 노출되는 피부 키와 범위를 그대로 쓴다. smooth(피부 매끈하게)는 모바일이 더 여는 키라 피부 묶음 맨 앞에 더한다. */
export function skinGroups(locale: AppLocale): FieldGroup[] {
  const text = textFor(locale);
  const fields = (keys: readonly SkinKey[]) => keys.map((key) => skinField(locale, key));
  return [
    { id: "blemish", label: translate(locale, "editor.groupBlemish"), fields: fields(PORTRAIT_BLEMISH_KEYS) },
    { id: "skin", label: text("canvas.retouch.sgSkin"), fields: fields(["smooth", ...PORTRAIT_SKIN_KEYS]) },
    { id: "eyes", label: text("canvas.retouch.sgEyes"), fields: fields(PORTRAIT_EYE_KEYS) },
    { id: "lips", label: text("canvas.retouch.akLipMakeup"), fields: fields(PORTRAIT_MAKEUP_KEYS) },
  ];
}
