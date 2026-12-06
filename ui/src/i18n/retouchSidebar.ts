import type { Locale } from "./index";

export interface SidebarLabels {
  color: string;
  locals: string;
  portrait: string;
  railAria: string;
}

const LABELS: Record<Locale, SidebarLabels> = {
  ko: {
    color: "전체 색감",
    locals: "마스킹",
    portrait: "인물 보정",
    railAria: "보정 패널 선택",
  },
  en: {
    color: "Global color",
    locals: "Masking",
    portrait: "Portrait",
    railAria: "Select retouch panel",
  },
  "zh-Hans": {
    color: "整体色调",
    locals: "蒙版",
    portrait: "人像",
    railAria: "选择修图面板",
  },
  "zh-Hant": {
    color: "整體色調",
    locals: "遮罩",
    portrait: "人像",
    railAria: "選擇修圖面板",
  },
};

export function sidebarLabels(locale: Locale): SidebarLabels {
  return LABELS[locale] ?? LABELS.ko;
}

const GLOBAL = {
  ko: { groups: ["프로파일", "필터", "기본", "레벨", "곡선", "HSL", "컬러 그레이딩", "선택적 색상", "디테일", "그레인", "렌즈 교정", "변형 보정", "색상 보정"] },
  en: { groups: ["Profile", "Filters", "Basic", "Levels", "Curves", "HSL", "Color grading", "Selective color", "Detail", "Grain", "Lens correction", "Transform", "Calibration"] },
  "zh-Hans": { groups: ["配置文件", "滤镜", "基本", "色阶", "曲线", "HSL", "色彩分级", "可选颜色", "细节", "颗粒", "镜头校正", "变形校正", "颜色校正"] },
  "zh-Hant": { groups: ["描述檔", "濾鏡", "基本", "色階", "曲線", "HSL", "色彩分級", "可選顏色", "細節", "顆粒", "鏡頭校正", "變形校正", "顏色校正"] },
} as const;

export const globalPanelLabels = (locale: Locale) => GLOBAL[locale];
