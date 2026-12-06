import type { AutoColorCandidate } from "../modules/render/color/autoColor";
import type { ColorSliderValues } from "../modules/render/color/colorParams";
import type { LookSelection } from "../modules/render/color/lookCatalog";
import type { SkinStageKey } from "../modules/render/skin/skinRecipe";
import defaults from "../engine-harness/warpProbeRecipe.json";
import {
  PAIRED_FACE_KEYS, resetFaceKeys, withFaceLink, withFaceValue,
  type FaceAdjustment, type FaceKey, type FaceValues,
} from "../../ui/src/lib/retouch/faceKeys";

export type Values = Record<string, number>;
export type FaceSide = "left" | "right" | "both";
/** 얼굴 하나의 좌우 분리 상태. 왼쪽 값은 edit.face(flat)에 두고 오른쪽 값만 여기에 둔다. 둘 다 인물 기준이다. */
export type FaceSides = { unlinked: FaceKey[]; right: Values };
export type Boundaries = Pick<typeof defaults.body, "neck" | "waist" | "feet">;
export type EditValues = {
  color: ColorSliderValues;
  auto: AutoColorCandidate | null;
  /** 고른 룩과 강도(0..100). 룩이 없으면 키를 두지 않는다(neutralEdit와 같은 정규형). */
  look?: LookSelection;
  face: Record<number, Values>;
  /** 얼굴 index별 좌우 분리. 없으면 모든 키가 연결 상태다. */
  faceSides?: Record<number, FaceSides>;
  body: Values;
  skin: Partial<Record<SkinStageKey, number>>;
  intensity: number;
};

export const neutralEdit: EditValues = {
  color: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
  auto: null,
  face: {},
  body: {},
  skin: {},
  intensity: 100,
};

function changed(values: object) {
  return Object.values(values).some((value) => value !== 0);
}

/** 룩을 바꾼다. null이면 키를 지운다(없음은 키가 없는 정규형). */
export function withLook(edit: EditValues, look: LookSelection | null): EditValues {
  // fromEditRecipe와 같은 자리(auto 바로 뒤)에 둔다.
  const { color, auto, face, faceSides, body, skin, intensity } = edit;
  return {
    color, auto, ...(look ? { look } : {}), face, ...(faceSides ? { faceSides } : {}), body, skin, intensity,
  };
}

/** 그림에 영향을 주는 룩. 강도 0은 고른 채로 두되 그리지 않는다. */
export function activeLook(edit: EditValues): LookSelection | null {
  return edit.look && edit.look.strength > 0 ? edit.look : null;
}

/**
 * 저장 때 실제로 그려지는 값. 검출이 끝났는데 얼굴이 없거나(faces null·0) 검출이 실패했으면 인물 값은 그려지지 않으니
 * 레시피에도 남기지 않는다. 검출을 기다리는 중(waiting)에는 아무것도 지우지 않는다. 그 구간의 저장은 화면이 막는다.
 */
export function renderedEdit(edit: EditValues, waiting: boolean, faces: number | null): EditValues {
  if (waiting || (faces ?? 0) > 0) return edit;
  const { color, auto, look, intensity } = edit;
  return { color, auto, ...(look ? { look } : {}), face: {}, body: {}, skin: {}, intensity };
}

const nonZero = (values: object) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== 0));
const sortedKeys = (_key: string, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : value;

/** 비교용 정규형. 값이 없는 얼굴 항목·0인 값·빈 faceSides는 없는 것으로 본다. */
function canonical(edit: EditValues) {
  const faces = Object.entries(edit.face).map(([index, values]) => [index, nonZero(values)] as const)
    .filter(([, values]) => Object.keys(values).length > 0);
  const sides = Object.entries(edit.faceSides ?? {})
    .filter(([, value]) => value.unlinked.length > 0 || Object.keys(value.right).length > 0);
  return {
    ...edit, face: Object.fromEntries(faces), body: nonZero(edit.body), skin: nonZero(edit.skin),
    faceSides: sides.length > 0 ? Object.fromEntries(sides) : undefined,
  };
}

/** 두 편집 값이 같은지. 키 순서나 빈 항목 같은 모양 차이는 무시한다(바뀐 것 없음·되돌리기 판정에 쓴다). */
export function sameEdit(a: EditValues, b: EditValues): boolean {
  return JSON.stringify(canonical(a), sortedKeys) === JSON.stringify(canonical(b), sortedKeys);
}

/**
 * 바꾼 게 있는지. 다시 연 보정본은 되살린 값(baseline)과 다를 때, 새 편집은 중립값과 다를 때다.
 * 저장 버튼과 나가기 확인이 같은 판정을 쓴다.
 */
export function editedSince(edit: EditValues, baseline: EditValues | null): boolean {
  return baseline ? !sameEdit(edit, baseline) : hasEdits(edit);
}

export function hasEdits(edit: EditValues) {
  return Boolean(edit.auto || edit.look || changed(edit.color) || changed(edit.body) ||
    changed(edit.skin) || faceChanged(edit) ||
    Object.values(edit.faceSides ?? {}).some((sides) => sides.unlinked.length > 0));
}

function faceChanged(edit: EditValues) {
  return Object.values(edit.face).some(changed) ||
    Object.values(edit.faceSides ?? {}).some((sides) => changed(sides.right));
}

function scaled(values: Values, amount: number): Values {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value * amount]));
}

export function warpRecipe(edit: EditValues, selected: number, boundaries: Boundaries | null) {
  const strength = edit.intensity / 100;
  const face = (index: number) => ({
    ...withScaledSides({
      ...defaults.face,
      selected: index,
      values: { ...defaults.face.values, ...scaled(edit.face[index] ?? {}, strength) },
    } as FaceAdjustment, edit.faceSides?.[index], strength),
  });
  const editedFaces = new Set([...Object.keys(edit.face), ...Object.keys(edit.faceSides ?? {})].map(Number));
  const otherFaces = Object.fromEntries([...editedFaces]
    .filter((index) => index !== selected).map((index) => [index, face(index)]));
  const body = { ...defaults.body, legs: 0, ...boundaries, ...scaled(edit.body, edit.intensity / 10_000) };
  return { body, face: face(selected), otherFaces };
}

export function hasShapeEdit(edit: EditValues) {
  return edit.intensity > 0 && (changed(edit.body) || faceChanged(edit));
}

/** 분리된 키는 데스크톱 withFaceLink/withFaceValue로 오른쪽 값을 얹는다. 연결 상태면 face를 그대로 돌려준다. */
function withScaledSides(face: FaceAdjustment, sides: FaceSides | undefined, strength: number) {
  let next = face;
  for (const key of sides?.unlinked ?? []) {
    next = withFaceLink(next, key, false);
    const right = sides?.right[key];
    if (right !== undefined) next = withFaceValue(next, key, right * strength, "right");
  }
  return next;
}

function adjustmentOf(edit: EditValues, index: number): FaceAdjustment {
  const sides = edit.faceSides?.[index];
  return {
    ...defaults.face,
    selected: index,
    values: { ...defaults.face.values, ...edit.face[index] } as FaceValues,
    unlinked: sides?.unlinked ?? [],
    right: sides?.right ?? {},
  } as FaceAdjustment;
}

function withAdjustment(edit: EditValues, index: number, face: FaceAdjustment): EditValues {
  const flat = Object.fromEntries(Object.entries(face.values).filter(([, value]) => value !== 0));
  const faces = { ...edit.face };
  if (Object.keys(flat).length > 0) faces[index] = flat; else delete faces[index];
  const faceSides = { ...edit.faceSides };
  if (face.unlinked.length > 0) faceSides[index] = { unlinked: face.unlinked, right: face.right as Values };
  else delete faceSides[index];
  // 빈 값은 키를 두지 않는다(neutralEdit와 같은 정규형). 바꿨다가 되돌린 편집이 처음과 같은 모양이 된다.
  const next: EditValues = { ...edit, face: faces, faceSides };
  if (Object.keys(faceSides).length === 0) delete next.faceSides;
  return next;
}

/** 좌우를 나눌 수 있는 키인지(데스크톱 PAIRED_FACE_KEYS). */
export function isPairedFaceKey(key: string) {
  return PAIRED_FACE_KEYS.has(key as FaceKey);
}

export function isFaceLinked(edit: EditValues, index: number, key: FaceKey) {
  return !(edit.faceSides?.[index]?.unlinked.includes(key));
}

/** 슬라이더에 보일 값. 연결 상태나 짝이 없는 키는 side와 무관하게 같은 값이다. */
export function faceSideValue(edit: EditValues, index: number, key: FaceKey, side: "left" | "right" = "left") {
  const face = adjustmentOf(edit, index);
  return side === "right" && face.unlinked.includes(key) ? face.right[key] ?? face.values[key] : face.values[key];
}

/** 값을 바꾼다. side "both"는 연결 상태면 한 값, 분리 상태면 양쪽을 같은 값으로 맞춘다. */
export function setFaceValue(edit: EditValues, index: number, key: FaceKey, value: number, side: FaceSide = "both") {
  return withAdjustment(edit, index, withFaceValue(adjustmentOf(edit, index), key, value, side));
}

/** 좌우 연결을 켜고 끈다. 끄면 오른쪽이 현재 값으로 시작하고, 켜면 오른쪽 값을 버린다. */
export function setFaceLink(edit: EditValues, index: number, key: FaceKey, linked: boolean) {
  return withAdjustment(edit, index, withFaceLink(adjustmentOf(edit, index), key, linked));
}

/** 지정한 키를 0으로 돌리고 좌우 분리도 푼다. */
export function resetFace(edit: EditValues, index: number, keys: readonly FaceKey[]) {
  return withAdjustment(edit, index, resetFaceKeys(adjustmentOf(edit, index), keys));
}

export function readPortraitInfo(packet: ArrayBuffer) {
  const data = new DataView(packet);
  if (data.byteLength < 48 || data.getUint32(0) !== 0x48545244 || data.getUint32(4, true) !== 1) {
    throw new Error("얼굴을 찾은 정보를 읽지 못했어요.");
  }
  const faces = data.getUint32(28, true);
  const poses = data.getUint32(32, true);
  const poseOffset = 48 + faces * 478 * 16;
  if (data.byteLength < poseOffset + poses * 33 * 24) throw new Error("몸을 찾은 정보가 부족해요.");
  const point = (index: number) => ({
    x: data.getFloat64(poseOffset + index * 24, true),
    y: data.getFloat64(poseOffset + index * 24 + 8, true),
    z: 0,
    visibility: data.getFloat64(poseOffset + index * 24 + 16, true),
  });
  const joints = poses === 1 && faces === 1 ? [11, 12, 23, 24, 27, 28].map(point) : [];
  return {
    faces, poses, boundaries: bounds(joints),
    ...(poses === 1 ? { pose: Array.from({ length: 33 }, (_, index) => point(index)) } : {}),
    ...(data.getUint32(36, true) > 0 && data.getUint32(40, true) > 0 ? { hasMask: true } : {}),
  };
}

function bounds(joints: Array<{ x: number; y: number; visibility: number }>): Boundaries | null {
  if (joints.length !== 6 || !joints.every(({ x, y, visibility }) =>
    visibility >= 0.6 && x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  const [shoulder, hip, ankle] = [0, 2, 4].map((index) => (joints[index].y + joints[index + 1].y) / 2);
  const neck = Math.max(0.04, shoulder - (hip - shoulder) * 0.12);
  const waist = hip - (hip - shoulder) * 0.1;
  const feet = Math.min(0.98, ankle + (ankle - hip) * 0.07);
  return neck + 0.06 < waist && waist + 0.06 < feet ? { neck, waist, feet } : null;
}
