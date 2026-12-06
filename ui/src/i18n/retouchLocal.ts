import type { Locale } from "./index";
import type { LocalMaskKind } from "../lib/retouch/localMask";
import type { LOCAL_EFFECT_KEYS } from "../lib/retouch/localRecipe";
import type { SemanticTarget } from "../lib/retouch/semanticMask";

export interface LocalLabels {
  tab: string;
  hint: string;
  add: string;
  list: string;
  empty: string;
  kind: Record<LocalMaskKind, string>;
  addKind: Record<LocalMaskKind, string>;
  semantic: Record<SemanticTarget, string>;
  addSemantic: Record<SemanticTarget, string>;
  semanticScope: Record<SemanticTarget, string>;
  semanticNoPerson: string;
  semanticBackgroundAll: string;
  semanticNoneFull: string;
  semanticNoneEmpty: string;
  semanticUncertain: string;
  semanticLoading: string;
  semanticMissing: string;
  semanticFailed: string;
  select: string;
  remove: string;
  moveUp: string;
  moveDown: string;
  strength: string;
  feather: string;
  invert: string;
  brushHint: string;
  size: string;
  hardness: string;
  opacity: string;
  paint: string;
  erase: string;
  eraseHint: string;
  undo: string;
  effects: string;
  effect: Record<typeof LOCAL_EFFECT_KEYS[number], string>;
  handleFrom: string;
  handleTo: string;
  handleCenter: string;
  handleRadiusX: string;
  handleRadiusY: string;
}

const DICTIONARY: Record<Locale, LocalLabels> = {
  ko: {
    tab: "부분", hint: "마스크를 만들고 그 영역에만 색 조정을 적용합니다. 목록 순서대로 합성됩니다.",
    add: "마스크 추가", list: "부분 조정 목록", empty: "마스크가 없습니다. 위에서 추가하세요.",
    kind: { brush: "브러시", linear: "선형", radial: "방사형", semantic: "인식" },
    addKind: { brush: "브러시 추가", linear: "선형 추가", radial: "방사형 추가", semantic: "인식 마스크 추가" },
    semantic: { person: "인물(전체)", background: "배경" },
    addSemantic: { person: "인물(전체) 추가", background: "배경 추가" },
    semanticScope: { person: "이미지 속 모든 인물 영역입니다.", background: "배경 전체 영역입니다." },
    semanticNoPerson: "인물이 없는 이미지입니다. 인물 마스크는 빈 선택으로 적용되지 않습니다.",
    semanticBackgroundAll: "인물이 없어 배경 마스크가 이미지 전체를 덮습니다.",
    semanticNoneFull: "인물이 없어 반전된 마스크가 이미지 전체를 덮습니다.",
    semanticNoneEmpty: "인물이 없고 반전되어 선택 영역이 비어 있습니다. 이 조정은 적용되지 않습니다.",
    semanticUncertain: "인물 여부 근거가 불확실해 확률을 그대로 유지합니다.",
    semanticLoading: "인식 결과를 준비하는 중입니다...",
    semanticMissing: "인식 데이터가 없어 마스크가 비어 있습니다. 이 조정은 적용되지 않습니다.",
    semanticFailed: "인식에 실패해 마스크가 비어 있습니다. 이 조정은 적용되지 않습니다.",
    select: "선택", remove: "삭제", moveUp: "위로", moveDown: "아래로",
    strength: "강도", feather: "페더", invert: "반전",
    brushHint: "이미지 위를 드래그해 칠합니다.", size: "크기", hardness: "경도", opacity: "불투명도", paint: "칠하기", erase: "지우기", eraseHint: "지우개로 기존 칠한 영역을 줄입니다. Option 드래그도 지웁니다.", undo: "스트로크 취소",
    effects: "색 조정",
    effect: { exposure: "노출", contrast: "대비", brightness: "밝기", saturation: "채도", temperature: "색온도", tint: "색조" },
    handleFrom: "시작점", handleTo: "끝점", handleCenter: "중심", handleRadiusX: "가로 반경", handleRadiusY: "세로 반경",
  },
  en: {
    tab: "Local", hint: "Build a mask and apply color changes only inside it. Masks combine in list order.",
    add: "Add mask", list: "Local adjustments", empty: "No masks yet. Add one above.",
    kind: { brush: "Brush", linear: "Linear", radial: "Radial", semantic: "Semantic" },
    addKind: { brush: "Add brush", linear: "Add linear", radial: "Add radial", semantic: "Add semantic mask" },
    semantic: { person: "People (all)", background: "Background" },
    addSemantic: { person: "Add people (all)", background: "Add background" },
    semanticScope: { person: "Covers every person in the image.", background: "Covers the whole background." },
    semanticNoPerson: "No person in this image: the people mask stays an empty selection and does not apply.",
    semanticBackgroundAll: "No person found: the background mask covers the whole image.",
    semanticNoneFull: "No person found: the inverted mask covers the whole image.",
    semanticNoneEmpty: "No person, and inverted: the selection is empty and this adjustment does not apply.",
    semanticUncertain: "Person evidence is inconclusive, so raw probabilities are kept.",
    semanticLoading: "Preparing the segmentation...",
    semanticMissing: "No segmentation data: the mask is empty and this adjustment will not apply.",
    semanticFailed: "Segmentation failed: the mask is empty and this adjustment will not apply.",
    select: "Select", remove: "Delete", moveUp: "Move up", moveDown: "Move down",
    strength: "Strength", feather: "Feather", invert: "Invert",
    brushHint: "Drag over the image to paint.", size: "Size", hardness: "Hardness", opacity: "Opacity", paint: "Paint", erase: "Erase", eraseHint: "Erase reduces painted coverage. Option-drag also erases.", undo: "Undo stroke",
    effects: "Color adjustments",
    effect: { exposure: "Exposure", contrast: "Contrast", brightness: "Brightness", saturation: "Saturation", temperature: "Temperature", tint: "Tint" },
    handleFrom: "Start", handleTo: "End", handleCenter: "Center", handleRadiusX: "Horizontal radius", handleRadiusY: "Vertical radius",
  },
  "zh-Hans": {
    tab: "局部", hint: "创建蒙版，只在其区域内应用色彩调整。按列表顺序合成。",
    add: "添加蒙版", list: "局部调整列表", empty: "还没有蒙版，请在上方添加。",
    kind: { brush: "画笔", linear: "线性", radial: "径向", semantic: "识别" },
    addKind: { brush: "添加画笔", linear: "添加线性", radial: "添加径向", semantic: "添加识别蒙版" },
    semantic: { person: "人物（全部）", background: "背景" },
    addSemantic: { person: "添加人物（全部）", background: "添加背景" },
    semanticScope: { person: "覆盖图中所有人物。", background: "覆盖整个背景。" },
    semanticNoPerson: "图中没有人物：人物蒙版保持空选，不会应用。",
    semanticBackgroundAll: "未发现人物：背景蒙版覆盖整张图像。",
    semanticNoneFull: "未发现人物：反相后的蒙版覆盖整张图像。",
    semanticNoneEmpty: "没有人物且已反相：选区为空，此项调整不会应用。",
    semanticUncertain: "人物依据不确定，保持原始概率。",
    semanticLoading: "正在准备识别结果...",
    semanticMissing: "没有识别数据，蒙版为空，此项调整不会应用。",
    semanticFailed: "识别失败，蒙版为空，此项调整不会应用。",
    select: "选择", remove: "删除", moveUp: "上移", moveDown: "下移",
    strength: "强度", feather: "羽化", invert: "反转",
    brushHint: "在图像上拖动进行涂抹。", size: "大小", hardness: "硬度", opacity: "不透明度", paint: "涂抹", erase: "擦除", eraseHint: "擦除会降低已涂抹的覆盖范围。Option 拖动也可擦除。", undo: "撤销笔触",
    effects: "色彩调整",
    effect: { exposure: "曝光", contrast: "对比度", brightness: "亮度", saturation: "饱和度", temperature: "色温", tint: "色调" },
    handleFrom: "起点", handleTo: "终点", handleCenter: "中心", handleRadiusX: "水平半径", handleRadiusY: "垂直半径",
  },
  "zh-Hant": {
    tab: "局部", hint: "建立遮罩，只在其範圍內套用色彩調整。依清單順序合成。",
    add: "新增遮罩", list: "局部調整清單", empty: "尚無遮罩，請在上方新增。",
    kind: { brush: "筆刷", linear: "線性", radial: "徑向", semantic: "識別" },
    addKind: { brush: "新增筆刷", linear: "新增線性", radial: "新增徑向", semantic: "新增識別遮罩" },
    semantic: { person: "人物（全部）", background: "背景" },
    addSemantic: { person: "新增人物（全部）", background: "新增背景" },
    semanticScope: { person: "涵蓋圖中所有人物。", background: "涵蓋整個背景。" },
    semanticNoPerson: "圖中沒有人物：人物遮罩保持空選，不會套用。",
    semanticBackgroundAll: "未發現人物：背景遮罩涵蓋整張影像。",
    semanticNoneFull: "未發現人物：反相後的遮罩涵蓋整張影像。",
    semanticNoneEmpty: "沒有人物且已反相：選區為空，此項調整不會套用。",
    semanticUncertain: "人物依據不確定，保留原始機率。",
    semanticLoading: "正在準備識別結果...",
    semanticMissing: "沒有識別資料，遮罩為空，此項調整不會套用。",
    semanticFailed: "識別失敗，遮罩為空，此項調整不會套用。",
    select: "選取", remove: "刪除", moveUp: "上移", moveDown: "下移",
    strength: "強度", feather: "羽化", invert: "反轉",
    brushHint: "在影像上拖曳進行塗抹。", size: "大小", hardness: "硬度", opacity: "不透明度", paint: "塗抹", erase: "擦除", eraseHint: "擦除會降低已塗抹的覆蓋範圍。Option 拖曳也可擦除。", undo: "復原筆觸",
    effects: "色彩調整",
    effect: { exposure: "曝光", contrast: "對比", brightness: "亮度", saturation: "飽和度", temperature: "色溫", tint: "色調" },
    handleFrom: "起點", handleTo: "終點", handleCenter: "中心", handleRadiusX: "水平半徑", handleRadiusY: "垂直半徑",
  },
};

export function localLabels(locale: Locale): LocalLabels {
  return DICTIONARY[locale] ?? DICTIONARY.ko;
}
