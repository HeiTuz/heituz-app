import type { Locale } from "./locale";

/**
 * The words of the edit-session screens (P3-B): the card that follows an applied retouch and the action row of a sequence cell. Kept out
 * of the shared dictionaries, which other lanes are rewriting; one table per language, checked against the Korean one by the type.
 * The action names themselves ("save", "show in library", "vary", "edit") are the dictionary's `result.action.*`, not repeated here.
 */
const ko = {
  followTitle: "보정본을 저장했어요",
  followAria: "저장한 보정본으로 이어서 하기",
  makeFromThis: "이 사진으로 만들기",
  cellActionsAria: "{index}번째 이미지 동작",
  cellMore: "더보기",
  // B8: the editor's way into the canvas tool, the name of the editor's and the canvas's tool rows, the Beta notice.
  canvasTool: "캔버스 도구",
  editToolsAria: "편집 도구",
  canvasBarAria: "캔버스 보기 도구",
  betaTitle: "Beta",
  betaBody: "얼굴 다듬기와 피부 보정은 아직 다듬는 중이라 결과가 사진마다 다를 수 있어요.",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  followTitle: "Retouched version saved",
  followAria: "Next steps for the saved version",
  makeFromThis: "Make from this photo",
  cellActionsAria: "Actions for image {index}",
  cellMore: "More",
  canvasTool: "Canvas tools",
  editToolsAria: "Editing tools",
  canvasBarAria: "Canvas view tools",
  betaTitle: "Beta",
  betaBody: "Face reshaping and skin retouch are still being refined, so results can differ from photo to photo.",
};

const zhHans: Table = {
  followTitle: "已保存修饰版本",
  followAria: "对已保存版本的后续操作",
  makeFromThis: "用这张照片生成",
  cellActionsAria: "第 {index} 张图片的操作",
  cellMore: "更多",
  canvasTool: "画布工具",
  editToolsAria: "编辑工具",
  canvasBarAria: "画布视图工具",
  betaTitle: "Beta",
  betaBody: "脸部调整和皮肤修饰仍在完善中，不同照片的效果可能有所不同。",
};

const zhHant: Table = {
  followTitle: "已儲存修飾版本",
  followAria: "對已儲存版本的後續操作",
  makeFromThis: "用這張照片生成",
  cellActionsAria: "第 {index} 張圖片的操作",
  cellMore: "更多",
  canvasTool: "畫布工具",
  editToolsAria: "編輯工具",
  canvasBarAria: "畫布檢視工具",
  betaTitle: "Beta",
  betaBody: "臉部調整與皮膚修飾仍在完善中，不同照片的效果可能有所不同。",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type EditSessionKey = keyof typeof ko;

/** The text for `key` in `locale`, with `{name}`-style placeholders filled from `vars`. Not called `t`: the dictionary contract reads `t(...)` calls as JSON keys. */
export function editSessionText(locale: Locale, key: EditSessionKey, vars?: Record<string, string | number>): string {
  const text = tables[locale][key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
