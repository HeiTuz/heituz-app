import type { FaceKey } from "../../ui/src/lib/retouch/faceKeys";
import type { SkinStageKey } from "../modules/render/skin/skinRecipe";
import { setFaceValue, type EditValues } from "./editModel";

/**
 * 원탭 자동 인물 보정 "중". 사용자가 정한 값(2026-12-02)이며 체형은 건드리지 않는다.
 * 값은 슬라이더 값 그대로 edit에 쓰므로 레시피에도 같은 숫자로 남고, 더/덜은 기존 슬라이더로 한다.
 */
export const ONETAP_SKIN: Readonly<Partial<Record<SkinStageKey, number>>> = { smooth: 30, eyeBrightness: 25, whitesCleanse: 10 };
export const ONETAP_FACE: Readonly<Partial<Record<FaceKey, number>>> = { jaw: 10, eyeSize: 10 };

/**
 * 자동 색감(fourSlider)과 위 값을 한 번에 얹는다. 이미 있던 값은 이 키들에 한해 덮어쓴다(더하지 않는다).
 * 두 번 눌러도 같은 결과이고, 사용자가 눌러서 기대한 "중"이 직전 값과 무관하게 정해지기 때문이다.
 * 다른 키(수동 색감·룩·체형·다른 피부·얼굴 키, 전체 강도)는 그대로 둔다.
 * 피부는 렌더가 고른 얼굴에만 그리므로 얼굴 값도 고른 얼굴(selected)에만 쓴다. 얼굴이 없으면 자동 색감만 켠다.
 */
export function applyOneTap(edit: EditValues, faces: number, selected: number): { edit: EditValues; withFace: boolean } {
  const colored: EditValues = { ...edit, auto: "fourSlider" };
  if (faces < 1) return { edit: colored, withFace: false };
  const index = Math.min(Math.max(selected, 0), faces - 1);
  let next: EditValues = { ...colored, skin: { ...colored.skin, ...ONETAP_SKIN } };
  for (const [key, value] of Object.entries(ONETAP_FACE) as [FaceKey, number][]) next = setFaceValue(next, index, key, value);
  return { edit: next, withFace: true };
}
