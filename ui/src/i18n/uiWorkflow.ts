import type { Locale } from "./locale";
import type { NodeWords } from "../lib/nodeDisplayName";

/**
 * The words of the workflow screen (plan v2 B7a): what a node is called, the run bar's labels and the reasons a run cannot start, the
 * expected size of the run over the canvas, the "node added" line, the sidebar's workflow tab and the output review's target.
 * One table per language, checked against the Korean one by the type. Not called `t`: the dictionary contract reads `t(...)` calls as JSON keys.
 */
const ko = {
  kindImage: "이미지",
  kindText: "텍스트",
  kindMpw: "프롬프트 다듬기",
  kindElement: "참조",
  kindImageSave: "이미지 저장",
  kindTextSave: "텍스트 저장",
  kindVideo: "영상",
  kindLayers: "레이어 분해",
  kindSegment: "영역 분해",
  kindPick: "결과 고르기",
  kindOther: "노드",
  nodeName: "{kind} #{n}",
  nodeNameHint: "{name} · {hint}",
  nodeAdded: "노드를 추가했어요",
  runReuseLabel: "이전 결과",
  runSelected: "선택한 노드 {n}개 실행",
  runWhyNoSelection: "고른 노드가 없어요. 노드를 고르거나 실행 대상을 바꿔 주세요.",
  runWhyUnrunnable: "고른 노드 중에 이 실행으로 만들 수 있는 노드가 없어요.",
  runWhyTooMany: "한 번에 최대 8개까지 실행해요. 지금은 {n}개예요.",
  runWhyDirty: "바뀐 것만 실행은 노드를 하나만 골라야 해요.",
  estimateLine: "이번 실행 예상: {parts}",
  estimateLineFor: "이번 실행 예상({target}): {parts}",
  estimateOwn: "내 계정 {n}장",
  estimateCredits: "크레딧 {n}",
  estimateCreditsFrom: "크레딧 {n}부터",
  workflowGroupOpen: "불러오기",
  workflowGroupSave: "저장",
  workflowSaveAsTemplate: "템플릿으로 저장",
  reviewTarget: "검토 대상: {name}",
  reviewTargetChanged: "검토 대상이 바뀌었어요: {name}",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  kindImage: "Image",
  kindText: "Text",
  kindMpw: "Prompt refining",
  kindElement: "Reference",
  kindImageSave: "Save images",
  kindTextSave: "Save text",
  kindVideo: "Video",
  kindLayers: "Layer split",
  kindSegment: "Region split",
  kindPick: "Pick a result",
  kindOther: "Node",
  nodeName: "{kind} #{n}",
  nodeNameHint: "{name} · {hint}",
  nodeAdded: "Node added",
  runReuseLabel: "Earlier results",
  runSelected: "Run {n} selected nodes",
  runWhyNoSelection: "No node is chosen. Choose a node or change the run target.",
  runWhyUnrunnable: "None of the chosen nodes can be made by this run.",
  runWhyTooMany: "A run takes 8 nodes at most. It is {n} now.",
  runWhyDirty: "Running only what changed takes one node at a time.",
  estimateLine: "Expected for this run: {parts}",
  estimateLineFor: "Expected for this run ({target}): {parts}",
  estimateOwn: "your account {n} images",
  estimateCredits: "{n} credits",
  estimateCreditsFrom: "from {n} credits",
  workflowGroupOpen: "Open",
  workflowGroupSave: "Save",
  workflowSaveAsTemplate: "Save as template",
  reviewTarget: "Reviewing: {name}",
  reviewTargetChanged: "The node under review changed: {name}",
};

const zhHans: Table = {
  kindImage: "图像",
  kindText: "文本",
  kindMpw: "提示词优化",
  kindElement: "参考",
  kindImageSave: "保存图像",
  kindTextSave: "保存文本",
  kindVideo: "视频",
  kindLayers: "图层拆分",
  kindSegment: "区域拆分",
  kindPick: "选择结果",
  kindOther: "节点",
  nodeName: "{kind} #{n}",
  nodeNameHint: "{name} · {hint}",
  nodeAdded: "已添加节点",
  runReuseLabel: "之前的结果",
  runSelected: "运行所选的 {n} 个节点",
  runWhyNoSelection: "没有选中节点。请选择节点，或更改运行对象。",
  runWhyUnrunnable: "所选节点中没有可由这次运行生成的节点。",
  runWhyTooMany: "一次最多运行 8 个节点，现在是 {n} 个。",
  runWhyDirty: "只运行有改动的内容时，一次只能选一个节点。",
  estimateLine: "本次运行预计：{parts}",
  estimateLineFor: "本次运行预计（{target}）：{parts}",
  estimateOwn: "我的账户 {n} 张",
  estimateCredits: "{n} 点数",
  estimateCreditsFrom: "{n} 点数起",
  workflowGroupOpen: "打开",
  workflowGroupSave: "保存",
  workflowSaveAsTemplate: "保存为模板",
  reviewTarget: "审阅对象：{name}",
  reviewTargetChanged: "审阅对象已更改：{name}",
};

const zhHant: Table = {
  kindImage: "圖像",
  kindText: "文字",
  kindMpw: "提示詞優化",
  kindElement: "參考",
  kindImageSave: "儲存圖像",
  kindTextSave: "儲存文字",
  kindVideo: "影片",
  kindLayers: "圖層拆分",
  kindSegment: "區域拆分",
  kindPick: "選擇結果",
  kindOther: "節點",
  nodeName: "{kind} #{n}",
  nodeNameHint: "{name} · {hint}",
  nodeAdded: "已新增節點",
  runReuseLabel: "先前的結果",
  runSelected: "執行所選的 {n} 個節點",
  runWhyNoSelection: "沒有選取節點。請選擇節點，或更改執行對象。",
  runWhyUnrunnable: "所選節點中沒有可由這次執行產生的節點。",
  runWhyTooMany: "一次最多執行 8 個節點，現在是 {n} 個。",
  runWhyDirty: "只執行有變動的內容時，一次只能選一個節點。",
  estimateLine: "本次執行預計：{parts}",
  estimateLineFor: "本次執行預計（{target}）：{parts}",
  estimateOwn: "我的帳戶 {n} 張",
  estimateCredits: "{n} 點數",
  estimateCreditsFrom: "{n} 點數起",
  workflowGroupOpen: "開啟",
  workflowGroupSave: "儲存",
  workflowSaveAsTemplate: "儲存為範本",
  reviewTarget: "審閱對象：{name}",
  reviewTargetChanged: "審閱對象已變更：{name}",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type WorkflowKey = keyof typeof ko;

/** The text for `key` in `locale`, with `{name}`-style placeholders filled from `vars`. */
export function workflowText(locale: Locale, key: WorkflowKey, vars?: Record<string, string | number>): string {
  // A locale the table does not know (a stored value from another version) reads Korean, the source language.
  const text = (tables[locale] ?? ko)[key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}

/** The words `nodeDisplayName` needs, in a language. */
export function nodeWordsOf(locale: Locale): NodeWords {
  return {
    kinds: {
      image: workflowText(locale, "kindImage"), text: workflowText(locale, "kindText"), mpw: workflowText(locale, "kindMpw"),
      element: workflowText(locale, "kindElement"), imageSave: workflowText(locale, "kindImageSave"), textSave: workflowText(locale, "kindTextSave"),
      video: workflowText(locale, "kindVideo"), layers: workflowText(locale, "kindLayers"), segment: workflowText(locale, "kindSegment"),
      pick: workflowText(locale, "kindPick"), other: workflowText(locale, "kindOther"),
    },
    name: (kind, n) => workflowText(locale, "nodeName", { kind, n }),
    hinted: (name, hint) => workflowText(locale, "nodeNameHint", { name, hint }),
  };
}
