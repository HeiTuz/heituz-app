import type { Locale } from "./locale";

/**
 * The words the retouch panel gained in P3-H: the original-compare button now also pins, and the face tools say why a face cannot
 * be adjusted. Kept out of the shared dictionaries (the JSON files are closed to this lane); one table per language, checked
 * against the Korean one by the type. Reasons are looked up by their code in a table here, never built from a variable key.
 */
const ko = {
  originalName: "원본 보기",
  originalHint: "누르고 있는 동안 원본을 보고, 한 번 누르면 계속 켜 둡니다 (\\)",
  applyOriginalShown: "원본을 보는 동안은 적용할 수 없어요. 원본 보기를 다시 눌러 끄세요.",
  // Why the face tools cannot work at all (faceUnavailableReason).
  reasonNotDetected: "아직 얼굴을 검출하지 못했어요.",
  reasonNoFace: "사진에서 얼굴을 찾지 못했어요.",
  reasonNoSegmentation: "인물 영역을 읽지 못해 얼굴 보정을 쓸 수 없어요.",
  reasonNoneAdjustable: "찾은 얼굴이 모두 너무 작거나 옆을 보고 있어 얼굴 보정을 쓸 수 없어요.",
  retryDetect: "다시 검출",
  // Why one face cannot be adjusted (faceAdjustable): a short word beside its chip and a sentence under the chips.
  chipSmall: "너무 작음",
  chipProfile: "옆모습",
  chipOutOfRange: "인식 어려움",
  faceSmall: "선택한 얼굴이 사진에서 너무 작아 얼굴 보정이 거의 보이지 않아요. 다른 얼굴을 고르거나 얼굴이 더 크게 나온 사진에서 써 보세요.",
  faceProfile: "선택한 얼굴이 많이 옆을 보고 있어 얼굴 보정을 쓸 수 없어요. 다른 얼굴을 골라 주세요.",
  faceOutOfRange: "선택한 얼굴의 위치를 제대로 읽지 못해 얼굴 보정을 쓸 수 없어요. 다른 얼굴을 골라 주세요.",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  originalName: "Show original",
  originalHint: "Hold to look at the original; click once to keep it on (\\)",
  applyOriginalShown: "Apply is off while the original is shown. Press Show original again to turn it off.",
  reasonNotDetected: "Faces have not been detected yet.",
  reasonNoFace: "No face was found in this photo.",
  reasonNoSegmentation: "The person could not be outlined, so face retouching is unavailable.",
  reasonNoneAdjustable: "Every face found is too small or turned away, so face retouching is unavailable.",
  retryDetect: "Detect again",
  chipSmall: "too small",
  chipProfile: "profile",
  chipOutOfRange: "unreadable",
  faceSmall: "The selected face is too small in the photo for face retouching to show. Pick another face, or use a photo where the face is larger.",
  faceProfile: "The selected face is turned too far to the side for face retouching. Pick another face.",
  faceOutOfRange: "The selected face could not be read well enough for face retouching. Pick another face.",
};

const zhHans: Table = {
  originalName: "查看原图",
  originalHint: "按住时查看原图，点按一下则保持开启 (\\)",
  applyOriginalShown: "查看原图时无法应用。再点一次“查看原图”即可关闭。",
  reasonNotDetected: "尚未检测到人脸。",
  reasonNoFace: "照片中没有找到人脸。",
  reasonNoSegmentation: "无法识别人物轮廓，因此无法使用人脸修饰。",
  reasonNoneAdjustable: "找到的人脸都太小或朝向侧面，因此无法使用人脸修饰。",
  retryDetect: "重新检测",
  chipSmall: "太小",
  chipProfile: "侧脸",
  chipOutOfRange: "难以识别",
  faceSmall: "所选人脸在照片中太小，人脸修饰几乎看不出效果。请选择其他人脸，或使用人脸更大的照片。",
  faceProfile: "所选人脸转向侧面过多，无法使用人脸修饰。请选择其他人脸。",
  faceOutOfRange: "无法准确识别所选人脸的位置，因此无法使用人脸修饰。请选择其他人脸。",
};

const zhHant: Table = {
  originalName: "檢視原圖",
  originalHint: "按住時檢視原圖，點一下則保持開啟 (\\)",
  applyOriginalShown: "檢視原圖時無法套用。再點一下「檢視原圖」即可關閉。",
  reasonNotDetected: "尚未偵測到人臉。",
  reasonNoFace: "照片中找不到人臉。",
  reasonNoSegmentation: "無法辨識人物輪廓，因此無法使用人臉修飾。",
  reasonNoneAdjustable: "找到的人臉都太小或朝向側面，因此無法使用人臉修飾。",
  retryDetect: "重新偵測",
  chipSmall: "太小",
  chipProfile: "側臉",
  chipOutOfRange: "難以辨識",
  faceSmall: "所選人臉在照片中太小，人臉修飾幾乎看不出效果。請選擇其他人臉，或使用人臉較大的照片。",
  faceProfile: "所選人臉轉向側面過多，無法使用人臉修飾。請選擇其他人臉。",
  faceOutOfRange: "無法準確辨識所選人臉的位置，因此無法使用人臉修飾。請選擇其他人臉。",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type RetouchFaceKey = keyof typeof ko;

/** The text for `key` in `locale`, with `{name}`-style placeholders filled from `vars`. Not called `t`: the dictionary contract reads `t(...)` calls as JSON keys. */
export function retouchFaceText(locale: Locale, key: RetouchFaceKey, vars?: Record<string, string | number>): string {
  const text = tables[locale][key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
