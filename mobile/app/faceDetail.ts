import {
  directionHelp, faceGroupLabels, faceKeyLabels, FACE_KEY_DIRECTION, type Translate,
} from "../../ui/src/components/canvas-mode/retouch/faceRows";
import {
  PORTRAIT_FACE_SUBTABS, type PortraitFaceSubTabId,
} from "../../ui/src/components/canvas-mode/retouch/portraitVisibleKeys";
import { faceRange, type FaceKey } from "../../ui/src/lib/retouch/faceKeys";
import { detailWord, textFor } from "./detailText";
import type { Field, FieldGroup } from "./EditorFields";
import type { AppLocale, TranslationKey } from "./i18nCore";

/** 톤만 바꾸는 키라 변형이 없고, 이식한 모바일 렌더도 아직 그리지 않는다. 항목은 보이되 슬라이더를 끄고 이유를 보인다. */
const engineRefusedFace: Record<string, TranslationKey> = {
  faceHighlight: "editor.faceHighlightRefused",
};

export function photoSideLabels(locale: AppLocale) {
  /** 인물의 오른쪽 얼굴이 사진 왼쪽에 보인다. 데스크톱 행과 같은 대응이다. */
  return { right: detailWord(locale, "photoLeft"), left: detailWord(locale, "photoRight") };
}

function faceTabLabels(text: Translate): Record<PortraitFaceSubTabId, string> {
  const groups = faceGroupLabels(text);
  return {
    shape: groups.shape, ratio: text("canvas.retouch.fgRatio"), brows: groups.brows,
    eyes: groups.eyes, nose: groups.nose, mouth: groups.mouth, portrait: groups.portrait,
  };
}

/**
 * 데스크톱 패널이 아직 숨기는 키 중 모바일이 여는 것(D24: M자 입술·눈 크기 균형). 데스크톱 FACE_GROUPS 안의 순서대로 `after` 뒤에 끼운다.
 * eyeBalance는 데스크톱 대칭 묶음 소속이지만 키가 하나라 눈 묶음 끝에 둔다.
 */
export const MOBILE_FACE_ADDITIONS: Partial<Record<PortraitFaceSubTabId, { after: FaceKey; key: FaceKey }>> = {
  eyes: { after: "eyePosition", key: "eyeBalance" },
  mouth: { after: "mouthShift", key: "lipMShape" },
};

export function mobileFaceKeys(tab: { id: PortraitFaceSubTabId; keys: readonly FaceKey[] }): FaceKey[] {
  const extra = MOBILE_FACE_ADDITIONS[tab.id];
  return extra ? tab.keys.flatMap((key) => key === extra.after ? [key, extra.key] : [key]) : [...tab.keys];
}

/** 데스크톱 PORTRAIT_FACE_SUBTABS의 일곱 묶음과 46 항목을 순서 그대로 옮기고 모바일 추가 키 둘을 끼운다. */
export function faceGroups(locale: AppLocale): FieldGroup[] {
  const text = textFor(locale);
  const labels = faceKeyLabels(text);
  const tabLabels = faceTabLabels(text);
  return PORTRAIT_FACE_SUBTABS.map((tab) => ({
    id: tab.id,
    label: tabLabels[tab.id],
    fields: mobileFaceKeys(tab).map((key): Field => ({
      key, label: labels[key], help: directionHelp(FACE_KEY_DIRECTION[key], text),
      minimum: faceRange(key).min, maximum: faceRange(key).max, refused: engineRefusedFace[key],
    })),
  }));
}
