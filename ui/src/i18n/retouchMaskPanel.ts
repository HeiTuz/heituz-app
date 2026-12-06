import type { Locale } from "./index";

const labels = {
  ko: { people: "사람", background: "배경", custom: "커스텀", individual: "개별 인물", person: (index: number) => `인물 ${index}`, category: "마스크 분류", basic: "기본", create: "마스크 만들기", selected: "선택된 마스크", pets: "반려동물은 준비 중입니다", groups: ["레벨", "곡선", "HSL", "컬러 그레이딩", "선택적 색상"] },
  en: { people: "People", background: "Background", custom: "Custom", individual: "Individual people", person: (index: number) => `Person ${index}`, category: "Mask category", basic: "Basic", create: "Create mask", selected: "Selected mask", pets: "Pet masks are coming soon", groups: ["Levels", "Curves", "HSL", "Color grading", "Selective color"] },
  "zh-Hans": { people: "人物", background: "背景", custom: "自定义", individual: "单个人物", person: (index: number) => `人物 ${index}`, category: "蒙版分类", basic: "基本", create: "创建蒙版", selected: "所选蒙版", pets: "宠物蒙版即将推出", groups: ["色阶", "曲线", "HSL", "色彩分级", "可选颜色"] },
  "zh-Hant": { people: "人物", background: "背景", custom: "自訂", individual: "個別人物", person: (index: number) => `人物 ${index}`, category: "遮罩分類", basic: "基本", create: "建立遮罩", selected: "所選遮罩", pets: "寵物遮罩即將推出", groups: ["色階", "曲線", "HSL", "色彩分級", "可選顏色"] },
} as const;

export const maskPanelLabels = (locale: Locale) => labels[locale];
