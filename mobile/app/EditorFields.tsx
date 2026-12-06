import type { AutoColorCandidate } from "../modules/render/color";
import type { BodySliderKey } from "../../ui/src/lib/retouch/bodyAvailability";
import type { FaceKey } from "../../ui/src/lib/retouch/faceKeys";
import { bodyGroups, skinGroups } from "./bodySkinDetail";
import { defaultLookSelection, type LookSelection } from "../modules/render/color/lookCatalog";
import { faceSideValue, neutralEdit, resetFace, setFaceValue, withLook, type EditValues, type FaceSide } from "./editModel";
import { faceGroups } from "./faceDetail";
import { translate, type AppLocale, type TranslationKey, type TranslationParams } from "./i18nCore";
import type { IconName } from "./icons";

export type Panel = "color" | "face" | "skin" | "body";
export const LOOK_STRENGTH_KEY = "lookStrength";
export type Translator = (key: TranslationKey, params?: TranslationParams) => string;
const defaultT: Translator = (key, params) => translate("ko", key, params);

export type Field = {
  key: string; label: string; icon?: IconName; minimum?: number; maximum?: number;
  /** 체형 항목 중 전신 경계 없이도 쓸 수 있는 것 */
  basic?: boolean;
  /** 체형 항목이 쓸 수 있으려면 보여야 하는 관절을 가르는 데스크톱 키 */
  pose?: BodySliderKey;
  /** 데스크톱 방향 안내 문구 */
  help?: string;
  /** 모바일 렌더가 그리지 않아 조절할 수 없을 때 보일 이유의 문구 키 */
  refused?: TranslationKey;
  faceKey?: FaceKey;
  /** 슬라이더 숫자를 눌러 초기화할 때 돌아갈 값. 없으면 0이다(전체 강도는 100, 룩 강도는 룩의 기본 강도). */
  neutral?: number;
};
export type FieldGroup = { id: string; label: string; fields: Field[] };

export function localizedIntensityField(t: Translator): Field {
  return { key: "intensity", label: t("editor.overall"), icon: "sliders-horizontal", minimum: 0, neutral: neutralEdit.intensity };
}

export function localizedColorFields(t: Translator): Field[] {
  return [
    { key: "brightness", label: t("editor.brightness"), icon: "sun" },
    { key: "contrast", label: t("editor.contrast"), icon: "circle-half" },
    { key: "saturation", label: t("editor.saturation"), icon: "drop" },
    { key: "temperature", label: t("editor.temperature"), icon: "thermometer" },
    { key: "auto", label: t("editor.auto"), icon: "sparkles" },
    { key: "look", label: t("editor.look"), icon: "film-strip" },
  ];
}

/** 룩 강도 슬라이더. 항목 칩은 아니고, 고른 룩이 있을 때만 룩 줄 아래에 보인다. */
export function localizedLookStrengthField(t: Translator, look?: LookSelection): Field {
  return {
    key: LOOK_STRENGTH_KEY, label: t("editor.lookStrength"), icon: "film-strip", minimum: 0, maximum: 100,
    ...(look ? { neutral: defaultLookSelection(look.id).strength } : {}),
  };
}

export function localizedColorGroup(t: Translator): FieldGroup {
  return { id: "color", label: t("editor.color"), fields: localizedColorFields(t) };
}

export function localizedAutoOptions(t: Translator): readonly { id: AutoColorCandidate; label: string; icon: IconName }[] {
  return [
    { id: "levels", label: t("editor.autoLevels"), icon: "circle-half" },
    { id: "grayworld", label: t("editor.autoGrayworld"), icon: "thermometer" },
    { id: "combo", label: t("editor.autoCombo"), icon: "scales" },
    { id: "fourSlider", label: t("editor.autoFourSlider"), icon: "squares-four" },
  ];
}

const GUIDE_KEYS: Record<Panel, TranslationKey> = {
  color: "editor.guideColor",
  face: "editor.guideFace",
  skin: "editor.guideSkin",
  body: "editor.guideBody",
};

export function localizedGuide(panel: Panel, t: Translator): string {
  return t(GUIDE_KEYS[panel]);
}

export const autoField: Field = { key: "auto", label: defaultT("editor.auto"), icon: "sparkles" };
export const intensityField: Field = localizedIntensityField(defaultT);

const colorGroup: FieldGroup = localizedColorGroup(defaultT);

const portraitCache = new Map<AppLocale, Pick<Record<Panel, FieldGroup[]>, "face" | "skin" | "body">>();

/** 인물 탭 묶음은 로케일마다 한 번만 만든다. 편집 화면이 다시 그려질 때마다 얼굴 46개 항목을 새로 만들지 않기 위해서다. */
function portraitGroups(locale: AppLocale) {
  let groups = portraitCache.get(locale);
  if (!groups) {
    groups = { face: faceGroups(locale), skin: skinGroups(locale), body: bodyGroups(locale) };
    portraitCache.set(locale, groups);
  }
  return groups;
}

/** 항목 키·범위만 보는 곳(드래그 벤치, 체형 안의 얼굴 키 판정)이 쓰는 한국어 기본판. 화면 문구에는 localizedGroupsByPanel을 쓴다. */
export const groupsByPanel: Record<Panel, FieldGroup[]> = { color: [colorGroup], ...portraitGroups("ko") };

export function localizedGroupsByPanel(t: Translator, locale: AppLocale): Record<Panel, FieldGroup[]> {
  return { ...portraitGroups(locale), color: [localizedColorGroup(t)] };
}

export const candidates: readonly { id: AutoColorCandidate; label: string; icon: IconName }[] = localizedAutoOptions(defaultT);

export const guides: Record<Panel, string> = {
  color: localizedGuide("color", defaultT),
  face: localizedGuide("face", defaultT),
  skin: localizedGuide("skin", defaultT),
  body: localizedGuide("body", defaultT),
};

/** 데스크톱처럼 허벅지·종아리는 화면 값이 저장값의 부호를 뒤집는다. */
const flippedBodyKeys: ReadonlySet<string> = new Set(["thigh", "shank"]);

/** 허리 폭은 왼쪽·오른쪽 윤곽 두 값을 같이 움직인다. */
function bodyNames(key: string): string[] {
  return key === "waistContour" ? ["waistContourLeft", "waistContourRight"] : [key];
}

function flip(key: string, value: number): number {
  return flippedBodyKeys.has(key) && value !== 0 ? -value : value;
}

/** 얼굴 항목의 side는 인물 기준 왼쪽·오른쪽이다. 연결 상태에서는 어느 쪽이든 같은 값이다. */
export function valueOf(edit: EditValues, panel: Panel, face: number, key: string, side: "left" | "right" = "left"): number {
  if (key === "intensity") return edit.intensity;
  if (key === LOOK_STRENGTH_KEY) return edit.look?.strength ?? 0;
  if (panel === "face" || isBodyFaceKey(panel, key)) return faceSideValue(edit, face, key as FaceKey, side);
  const values: object = panel === "color" ? edit.color : panel === "body" ? edit.body : edit.skin;
  const [name] = bodyNames(key);
  const entry = Object.entries(values).find(([candidate]) => candidate === name);
  return typeof entry?.[1] === "number" ? flip(key, entry[1]) : 0;
}

export function withValue(
  edit: EditValues, panel: Panel, face: number, key: string, value: number, side: FaceSide = "both",
): EditValues {
  const current = valueOf(edit, panel, face, key, side === "right" ? "right" : "left");
  if (value === current && (side !== "both" || value === valueOf(edit, panel, face, key, "right"))) return edit;
  if (key === "intensity") return { ...edit, intensity: value };
  if (key === LOOK_STRENGTH_KEY) return edit.look ? { ...edit, look: { ...edit.look, strength: value } } : edit;
  if (panel === "face" || isBodyFaceKey(panel, key)) return setFaceValue(edit, face, key as FaceKey, value, side);
  if (panel === "color") return { ...edit, color: { ...edit.color, [key]: value } };
  if (panel === "body") {
    const stored = flip(key, value);
    return { ...edit, body: { ...edit.body, ...Object.fromEntries(bodyNames(key).map((name) => [name, stored])) } };
  }
  return { ...edit, skin: { ...edit.skin, [key]: value } };
}

/** 항목 하나나 묶음의 값을 0으로 돌린다. 얼굴은 좌우 분리도 함께 푼다. 전체 강도는 건드리지 않는다. */
export function resetFields(edit: EditValues, panel: Panel, face: number, keys: readonly string[]): EditValues {
  const names = keys.filter((key) => key !== "intensity").flatMap(bodyNames);
  if (panel === "face") return resetFace(edit, face, names as FaceKey[]);
  if (panel === "color") {
    const zeros = Object.fromEntries(names.map((name) => [name, 0]));
    const zeroed = { ...edit, color: { ...edit.color, ...zeros }, auto: names.includes("auto") ? null : edit.auto };
    return names.includes("look") ? withLook(zeroed, null) : zeroed;
  }
  const kept = (values: object) => Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));
  if (panel === "body") {
    const withFace = resetFace(edit, face, keys.filter((key) => isBodyFaceKey(panel, key)) as FaceKey[]);
    return { ...withFace, body: kept(edit.body) };
  }
  return { ...edit, skin: kept(edit.skin) };
}

function isBodyFaceKey(panel: Panel, key: string) {
  return panel === "body" && groupsByPanel.body.some((group) => group.fields.some((row) => row.faceKey === key));
}
