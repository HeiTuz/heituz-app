/**
 * EditValues(앱 편집 상태) <-> EditRecipe(shared 레시피) 어댑터와 데스크톱 RetouchRecipe 변환.
 *
 * 왕복 계약: fromEditRecipe(toEditRecipe(e, ctx)).edit 는 e와 같다. 단 아래 두 가지는 "굳힌 형태" 기준이다.
 * - auto: 레시피의 color는 수동값 + 자동값을 합친 최종 숫자다(auto.filled에 자동 몫을 따로 적는다).
 *   복원은 color - filled 를 수동값으로 돌려주고 edit.auto는 후보 이름으로 되살린다. 다시 탭하면 앱이 새로 재므로
 *   그때의 자동 숫자는 저장본과 다를 수 있다. 같은 사진을 다시 만드는 재생은 이 숫자(toRetouchRecipe, autoFromRecipe)만 쓴다.
 * - 합이 범위(±100, exposure ±4)를 넘으면 합을 범위로 자른다. 앱 렌더도 같은 함수(addColorParams)로 자르므로 화면과 같다.
 *   이때만 수동값을 정확히 되돌릴 수 없다.
 * 빈 faceSides는 생략한다(neutralEdit와 같은 정규형).
 * look: 앱이 가진 룩(id와 표 sha256이 모두 같은 것)은 edit.look으로 되살린다. 모르는 id나 다른 해시는 ReplayGap으로 보고하고 edit에 넣지 않는다.
 */
import {
  EDIT_PIPELINE_V1, EDIT_RECIPE_V1, parseEditRecipe, type EditRecipe,
} from "../../shared/retouch/editRecipe";
import { FACE_KEYS, PAIRED_FACE_KEYS, faceRange, type FaceKey } from "../../ui/src/lib/retouch/faceKeys";
import type { BodyAdjustment } from "../../ui/src/lib/retouch/bodyWarp";
import type { RetouchRecipe } from "../../ui/src/lib/retouch/recipe";
import type { SkinAdjustment } from "../../ui/src/lib/retouch/skinRecipe";
import defaults from "../engine-harness/warpProbeRecipe.json";
import { addColorParams, clampColorParam, colorParamsForSliders } from "../modules/render/color/colorParams";
import { isKnownLook, lookSha256 } from "../modules/render/color/lookCatalog";
import type { AutoColorResult } from "../modules/render/color/autoColor";
import {
  SKIN_RECIPE_KEYS, SKIN_STAGE_KEYS, normalizeSkinStage, skinStageFromRecipe,
  type SkinStageAdjustment, type SkinUnsupportedKey,
} from "../modules/render/skin/skinRecipe";
import { warpRecipe, type Boundaries, type EditValues, type FaceSides, type Values } from "./editModel";

/**
 * photoEngine.measure()가 softenAutoResult까지 거친 자동 결과의 알고리즘 이름. 원시 수식이나 감쇠 수식을 바꾸면 올린다.
 * soft2: fourSlider가 사진의 키를 지킨다(밝기는 올리기만, 대비는 대칭 반폭, 채도는 대비·밝기 뒤 유채색 화소 기준. levels·combo 감마도 올리기만).
 */
export const AUTO_ALGORITHM = "autoColor.soft2";

export type RecipeContext = {
  source: EditRecipe["source"];
  detection: EditRecipe["detection"];
  selectedFace: number;
  /** 저장 시점에 잰 자동 결과(photoEngine.measure와 같은 값). edit.auto가 있으면 필요하다. */
  auto: AutoColorResult | null;
};

/**
 * 모바일 재생이 레시피의 굳힌 값을 그대로 따르지 못하는 곳(levels·앱이 모르는 look·버전 키). 자동 알고리즘 이름은 굳힌 숫자로 그대로 재생하므로 넣지 않는다.
 * 데스크톱은 이 값들을 그대로 쓰므로 toRetouchRecipe는 막지 않는다. 앱과 프로브가 "같은 사진"이라 주장하기 전에 확인할 목록이다.
 */
export type ReplayGap = { readonly key: string; readonly value: string; readonly replay: true };

/** 앱이 되살리지 못하는 값. 피부는 skinStageFromRecipe의 보고를 그대로 쓴다. */
export type RecipeLoss = SkinUnsupportedKey | ReplayGap;

/** 데스크톱 RetouchRecipe 가운데 레시피가 정하는 부분. 나머지는 호출자가 DEFAULT_RECIPE로 채운다(skin은 키 단위로 얹는다). */
export type RetouchRecipePatch =
  Pick<RetouchRecipe, "color" | "levels" | "body" | "face" | "otherFaces" | "selectedFace"> &
  { skin: Pick<SkinAdjustment, "selected" | "scope"> & SkinStageAdjustment };

const COLOR_KEYS = ["brightness", "contrast", "saturation", "temperature", "tint", "exposure"] as const;
const IDENTITY_LEVELS = { inBlack: 0, gamma: 1, inWhite: 1, outBlack: 0, outWhite: 1 };
const BODY_KEYS: ReadonlySet<string> = new Set([
  ...Object.entries(defaults.body)
    .filter(([key, value]) => typeof value === "number" && !key.endsWith("Version") && !["neck", "waist", "feet"].includes(key))
    .map(([key]) => key),
  "headSize",
]);

// 화면 슬라이더 최소가 0이고 데스크톱 normalizeBody도 0 아래를 0으로 자르는 체형 키(bodySkinDetail.ts, recipe.ts).
const NON_NEGATIVE_BODY: ReadonlySet<string> = new Set(["height", "legs", "shoulder", "trapezius", "neckWidth", "pelvis"]);
type Numbers = Readonly<Record<string, number | undefined>>;

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const sameNumbers = (a: Numbers, b: Numbers) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => a[key] === b[key]);
const definedOnly = (values: object) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
const versionsOf = (group: object) =>
  Object.fromEntries(Object.entries(group).filter(([key, value]) => key.endsWith("Version") && typeof value === "number"));

/** 수동 슬라이더 + 자동 몫을 저장 시점의 숫자로 굳힌다. 앱 렌더(photoEngine)와 같은 addColorParams라 화면과 저장본이 같다. */
const frozenColor = (edit: EditValues, auto: AutoColorResult | null) =>
  addColorParams(colorParamsForSliders(edit.color), auto?.color ?? null);

/**
 * autoFromRecipe가 만든 굳힌 결과의 원래 알고리즘 이름. 다시 저장할 때 그 숫자에 지금 이름(AUTO_ALGORITHM)을 붙이면
 * 옛 숫자에 새 이름이 찍히니, 같은 객체가 돌아오면 원래 이름을 쓴다(photoEngine.seedAuto·measure가 같은 객체를 돌려준다).
 */
const frozenAlgorithm = new WeakMap<AutoColorResult, string>();

function autoRecord(candidate: NonNullable<EditValues["auto"]>, auto: AutoColorResult) {
  const filled = Object.fromEntries(COLOR_KEYS.flatMap((key) => {
    const value = auto.color[key];
    return value === undefined ? [] : [[key, clampColorParam(key, value)]];
  }));
  return { candidate, algorithm: frozenAlgorithm.get(auto) ?? AUTO_ALGORITHM, filled, levels: auto.levelsRgb };
}

function facesOf(edit: EditValues): EditRecipe["faces"] {
  const indices = new Set([...Object.keys(edit.face), ...Object.keys(edit.faceSides ?? {})]);
  return Object.fromEntries([...indices].map((name) => {
    const sides = edit.faceSides?.[Number(name)];
    return [name, { values: { ...edit.face[Number(name)] }, right: { ...sides?.right }, unlinked: [...(sides?.unlinked ?? [])] }];
  }));
}

export function toEditRecipe(edit: EditValues, ctx: RecipeContext): EditRecipe {
  if (edit.auto && !ctx.auto) throw new Error("자동 보정 값을 먼저 재야 저장할 수 있어요.");
  const auto = edit.auto ? ctx.auto : null;
  return parseEditRecipe({
    schema: EDIT_RECIPE_V1,
    pipeline: EDIT_PIPELINE_V1,
    colorSpace: "srgb",
    source: ctx.source,
    detection: ctx.detection,
    versions: { face: versionsOf(defaults.face), body: versionsOf(defaults.body) },
    intensity: edit.intensity,
    color: frozenColor(edit, auto),
    levels: auto?.levelsRgb ?? null,
    auto: edit.auto && auto ? autoRecord(edit.auto, auto) : null,
    look: edit.look ? { id: edit.look.id, sha256: lookSha256(edit.look.id), strength: edit.look.strength } : null,
    selectedFace: ctx.selectedFace,
    faces: facesOf(edit),
    body: { ...edit.body },
    skin: definedOnly(edit.skin),
  });
}

function checkFaceKey(key: string, value: number): asserts key is FaceKey {
  if (!(FACE_KEYS as readonly string[]).includes(key)) throw new Error(`알 수 없는 얼굴 조절 키 ${key}`);
  const { min, max } = faceRange(key as FaceKey);
  if (value < min || value > max) throw new Error(`얼굴 조절 값이 범위를 벗어났어요 ${key}`);
}

function readFace(name: string, face: EditRecipe["faces"][string]) {
  for (const [key, value] of [...Object.entries(face.values), ...Object.entries(face.right)]) checkFaceKey(key, value);
  for (const key of face.unlinked) {
    if (!PAIRED_FACE_KEYS.has(key as FaceKey)) throw new Error(`좌우를 나눌 수 없는 키 ${key} (얼굴 ${name})`);
  }
  const sides: FaceSides = { unlinked: face.unlinked as FaceKey[], right: { ...face.right } };
  return { values: { ...face.values } as Values, sides: sides.unlinked.length > 0 || Object.keys(sides.right).length > 0 ? sides : null };
}

function readBody(body: Values) {
  for (const [key, value] of Object.entries(body)) {
    if (!BODY_KEYS.has(key)) throw new Error(`알 수 없는 체형 조절 키 ${key}`);
    if (NON_NEGATIVE_BODY.has(key) && value < 0) throw new Error(`체형 조절 값이 범위를 벗어났어요 ${key}`);
  }
  return { ...body };
}

function readSkin(skin: Values): { skin: EditValues["skin"]; loss: RecipeLoss[] } {
  const { stage, unsupported } = skinStageFromRecipe(skin);
  const known = new Set<string>(SKIN_RECIPE_KEYS);
  const unknown = Object.entries(skin).filter(([key, value]) => !known.has(key) && value !== 0).map(([key, value]) => ({ key, value }));
  const clamped = SKIN_STAGE_KEYS.filter((key) => key in skin && stage[key] !== skin[key]).map((key) => ({ key, value: skin[key] }));
  const kept = SKIN_STAGE_KEYS.filter((key) => key in skin).map((key) => [key, skin[key]]);
  return { skin: Object.fromEntries(kept), loss: [...unsupported, ...unknown, ...clamped] };
}

function replayGaps(recipe: EditRecipe): ReplayGap[] {
  const gap = (key: string, value: string): ReplayGap => ({ key, value, replay: true });
  const gaps: ReplayGap[] = [];
  const frozen = recipe.auto?.levels ?? null;
  const sameLevels = recipe.levels === null || frozen === null ? recipe.levels === frozen : sameNumbers(recipe.levels, frozen);
  if (!sameLevels) gaps.push(gap("levels", "자동 보정이 굳힌 levels와 달라요"));
  if (recipe.look && !isKnownLook(recipe.look)) gaps.push(gap("look", recipe.look.id));
  for (const part of ["face", "body"] as const) {
    if (!sameNumbers(recipe.versions[part], versionsOf(defaults[part]))) gaps.push(gap(`versions.${part}`, JSON.stringify(recipe.versions[part])));
  }
  return gaps;
}

/** 레시피에 굳힌 자동 결과. renderPhoto의 frozenAuto로 넘기면 기기에서 다시 재지 않고 같은 숫자로 그린다. */
export function autoFromRecipe(recipe: EditRecipe): AutoColorResult | null {
  if (!recipe.auto) return null;
  const result: AutoColorResult = { color: { ...recipe.auto.filled }, levelsRgb: recipe.auto.levels, sliders: null, diag: {} };
  frozenAlgorithm.set(result, recipe.auto.algorithm);
  return result;
}

/**
 * 레시피를 앱 편집 상태로 되돌린다. 키·범위가 틀린 얼굴·체형 값은 던지고, 피부와 수동 tint·exposure,
 * 앱이 따르지 못하는 굳힌 값(ReplayGap)은 loss로 보고한다.
 */
export function fromEditRecipe(recipe: EditRecipe): { edit: EditValues; loss: RecipeLoss[] } {
  const filled = recipe.auto?.filled ?? {};
  const manual = (key: (typeof COLOR_KEYS)[number]) => round6(recipe.color[key] - (filled[key] ?? 0));
  const loss: RecipeLoss[] = (["tint", "exposure"] as const)
    .filter((key) => manual(key) !== 0).map((key) => ({ key, value: manual(key) }));
  const face: EditValues["face"] = {};
  const faceSides: Record<number, FaceSides> = {};
  for (const [name, entry] of Object.entries(recipe.faces)) {
    const read = readFace(name, entry);
    face[Number(name)] = read.values;
    if (read.sides) faceSides[Number(name)] = read.sides;
  }
  const skin = readSkin(recipe.skin);
  const edit: EditValues = {
    color: { brightness: manual("brightness"), contrast: manual("contrast"), saturation: manual("saturation"), temperature: manual("temperature") },
    auto: recipe.auto?.candidate ?? null,
    ...(recipe.look && isKnownLook(recipe.look) ? { look: { id: recipe.look.id, strength: recipe.look.strength } } : {}),
    face,
    ...(Object.keys(faceSides).length > 0 ? { faceSides } : {}),
    body: readBody(recipe.body),
    skin: skin.skin,
    intensity: recipe.intensity,
  };
  return { edit, loss: [...loss, ...skin.loss, ...replayGaps(recipe)] };
}

const scaleValues = (values: object, amount: number) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, (value as number) * amount]));

/**
 * 레시피를 데스크톱 RetouchRecipe 형태로 만든다. 얼굴·체형은 앱이 Rust로 보내는 warpRecipe를 그대로 쓰고,
 * 피부는 photoEngine.skinAdjustment와 같이 강도를 곱한 뒤 7키로 자른다. 색과 levels는 굳힌 숫자를 그대로 쓴다(강도 미적용).
 * 데스크톱이 그릴 수 없는 loss(피부·수동 tint·exposure)가 있으면 조용히 버리지 않고 던진다. ReplayGap은 데스크톱이 굳힌 값을 그대로 쓰므로 던지지 않는다.
 */
export function toRetouchRecipe(recipe: EditRecipe, detection: { boundaries: Boundaries | null }): RetouchRecipePatch {
  const { edit, loss } = fromEditRecipe(recipe);
  // 앱이 아는 룩은 데스크톱 filter 표로 옮기는 변환이 아직 없어 그리지 못한다. 조용히 빼면 룩 없는 그림을 같은 사진이라 주장하게 된다.
  const blocking = [...loss.filter((entry) => !("replay" in entry)), ...(edit.look ? [{ key: "look" }] : [])];
  if (blocking.length > 0) throw new Error(`레시피를 그대로 그릴 수 없어요: ${blocking.map(({ key }) => key).join(", ")}`);
  const warp = warpRecipe(edit, recipe.selectedFace, detection.boundaries);
  const versions = recipe.versions.face;
  return {
    color: { ...recipe.color },
    levels: { rgb: { ...(recipe.levels ?? IDENTITY_LEVELS) }, r: IDENTITY_LEVELS, g: IDENTITY_LEVELS, b: IDENTITY_LEVELS },
    body: { ...warp.body, ...recipe.versions.body } as BodyAdjustment,
    face: { ...warp.face, ...versions } as RetouchRecipe["face"],
    otherFaces: Object.fromEntries(Object.entries(warp.otherFaces).map(([index, face]) => [index, { ...face, ...versions }])) as RetouchRecipe["otherFaces"],
    selectedFace: recipe.selectedFace,
    skin: { selected: recipe.selectedFace, scope: "face", ...normalizeSkinStage(scaleValues(edit.skin, recipe.intensity / 100)) },
  };
}
