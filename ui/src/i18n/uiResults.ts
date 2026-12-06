import type { Locale } from "./locale";

/**
 * The words of the result and library screens (plan v2 B4) that the shared dictionaries do not hold: the toast that says which workflow a
 * result joined, the credit model offer under a result, the two-result comparison, the "edited versions" chip and filter, and the bulk row of
 * the library's selection mode. The names of the result actions themselves are the dictionary's `result.action.*` (read through
 * `useResultActions`) and are not repeated here. One table per language, checked against the Korean one by the type. Not called `t`: the
 * dictionary contract reads `t(...)` calls as JSON keys.
 */
const ko = {
  appendedNamed: "‘{name}’ 워크플로에 추가했어요",
  appended: "열려 있는 워크플로에 추가했어요",
  otherModel: "다른 모델로 다시 만들기 · 약 {n} 크레딧",
  otherModelFrom: "다른 모델로 다시 만들기 · 약 {n} 크레딧부터",
  otherModelHint: "이 결과의 설정을 만들기 화면에 옮기고 모델만 바꿔요. 아직 아무것도 만들지 않아요.",
  compareTitle: "두 결과 비교",
  compareFirst: "첫 번째 결과",
  compareSecond: "두 번째 결과",
  compareMissing: "이 결과는 미리 볼 수 없어요",
  editedChip: "편집본 {n}",
  editedFilterAria: "편집본 필터",
  editedFilterLabel: "편집본",
  editedFilterOnly: "편집본만",
  editedEmpty: "아직 저장한 편집본이 없어요.",
  bulkFavorite: "즐겨찾기",
  emptyBody: "만들기에서 이미지를 만들면 여기에 모여요.",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  appendedNamed: "Added to the workflow “{name}”",
  appended: "Added to the open workflow",
  otherModel: "Make again with another model · about {n} credits",
  otherModelFrom: "Make again with another model · from about {n} credits",
  otherModelHint: "Moves this result's settings to the create screen and switches only the model. Nothing is made yet.",
  compareTitle: "Compare two results",
  compareFirst: "First result",
  compareSecond: "Second result",
  compareMissing: "This result has no preview",
  editedChip: "{n} edited",
  editedFilterAria: "Edited versions filter",
  editedFilterLabel: "Edited",
  editedFilterOnly: "Edited versions only",
  editedEmpty: "No edited versions saved yet.",
  bulkFavorite: "Favorite",
  emptyBody: "Images you make on the create screen are kept here.",
};

const zhHans: Table = {
  appendedNamed: "已添加到工作流“{name}”",
  appended: "已添加到当前打开的工作流",
  otherModel: "换个模型重新生成 · 约 {n} 点数",
  otherModelFrom: "换个模型重新生成 · 约 {n} 点数起",
  otherModelHint: "把这个结果的设置带到生成页并只切换模型，此时不会生成任何内容。",
  compareTitle: "对比两个结果",
  compareFirst: "第一个结果",
  compareSecond: "第二个结果",
  compareMissing: "这个结果没有预览",
  editedChip: "{n} 个编辑版",
  editedFilterAria: "编辑版筛选",
  editedFilterLabel: "编辑版",
  editedFilterOnly: "仅编辑版",
  editedEmpty: "还没有保存过编辑版。",
  bulkFavorite: "收藏",
  emptyBody: "在生成页生成的图片会收在这里。",
};

const zhHant: Table = {
  appendedNamed: "已加入工作流程「{name}」",
  appended: "已加入目前開啟的工作流程",
  otherModel: "換個模型重新生成 · 約 {n} 點數",
  otherModelFrom: "換個模型重新生成 · 約 {n} 點數起",
  otherModelHint: "把這個結果的設定帶到生成頁並只切換模型，此時不會生成任何內容。",
  compareTitle: "比較兩個結果",
  compareFirst: "第一個結果",
  compareSecond: "第二個結果",
  compareMissing: "這個結果沒有預覽",
  editedChip: "{n} 個編輯版",
  editedFilterAria: "編輯版篩選",
  editedFilterLabel: "編輯版",
  editedFilterOnly: "僅編輯版",
  editedEmpty: "還沒有儲存過編輯版。",
  bulkFavorite: "收藏",
  emptyBody: "在生成頁生成的圖片會收在這裡。",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type ResultsKey = keyof typeof ko;

export function resultsText(locale: Locale, key: ResultsKey, vars?: Record<string, string | number>): string {
  const text = tables[locale][key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
