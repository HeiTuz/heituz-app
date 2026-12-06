/** R8 grade tab labels: a typed four-locale dictionary, kept apart from the shared locale JSON. */
import type { Locale } from "./index";
import type {
  CalibrationPrimary,
  GradeZone,
  HslBand,
  SelectiveChannel,
  SelectiveMode,
} from "../lib/retouch/gradeRecipe";

export interface GradeLabels {
  sections: { hsl: string; grading: string; selective: string; calibration: string; toning: string };
  /** "{group}" is replaced with the section title. */
  reset: string;
  bands: Record<HslBand, string>;
  hsl: { hue: string; sat: string; lum: string; band: string; showRange: string; showRangeHint: string };
  zones: Record<GradeZone, string>;
  grading: { zone: string; hue: string; sat: string; luma: string; balance: string; blending: string };
  channels: Record<SelectiveChannel, string>;
  selective: { channel: string; mode: string; c: string; m: string; y: string; k: string };
  modes: Record<SelectiveMode, string>;
  primaries: Record<CalibrationPrimary, string>;
  calibration: { primary: string; hue: string; sat: string };
  toning: {
    split: string;
    highlightHue: string;
    highlightSat: string;
    shadowHue: string;
    shadowSat: string;
    balance: string;
    mono: string;
    amount: string;
    hue: string;
    sat: string;
    bleach: string;
  };
}

const ko: GradeLabels = {
  sections: { hsl: "HSL 색상", grading: "4-way 컬러 그레이딩", selective: "선택 색상(CMYK)", calibration: "캘리브레이션", toning: "토닝" },
  reset: "{group} 초기화",
  bands: { red: "빨강", orange: "주황", yellow: "노랑", green: "초록", aqua: "아쿠아", blue: "파랑", purple: "보라", magenta: "마젠타" },
  hsl: { hue: "색조", sat: "채도", lum: "명도", band: "색상 밴드", showRange: "범위 보기", showRangeHint: "선택한 밴드가 영향을 주는 픽셀을 이미지 위에 표시합니다." },
  zones: { global: "전체", shadows: "섀도우", midtones: "미드톤", highlights: "하이라이트" },
  grading: { zone: "톤 영역", hue: "색조", sat: "채도", luma: "밝기", balance: "밸런스", blending: "블렌딩" },
  channels: { red: "레드", cyan: "시안", green: "그린", magenta: "마젠타", yellow: "옐로", white: "화이트", blue: "블루", black: "블랙", neutrals: "뉴트럴" },
  selective: { channel: "색상 채널", mode: "방식", c: "시안", m: "마젠타", y: "옐로", k: "블랙" },
  modes: { relative: "상대", absolute: "절대" },
  primaries: { red: "레드 원색", green: "그린 원색", blue: "블루 원색" },
  calibration: { primary: "원색", hue: "색조", sat: "채도" },
  toning: {
    split: "스플릿 토닝", highlightHue: "하이라이트 색조", highlightSat: "하이라이트 채도", shadowHue: "섀도우 색조", shadowSat: "섀도우 채도",
    balance: "밸런스", mono: "모노크롬", amount: "양", hue: "색조", sat: "채도", bleach: "블리치 바이패스",
  },
};

const en: GradeLabels = {
  sections: { hsl: "HSL", grading: "4-way color grading", selective: "Selective color (CMYK)", calibration: "Calibration", toning: "Toning" },
  reset: "Reset {group}",
  bands: { red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", aqua: "Aqua", blue: "Blue", purple: "Purple", magenta: "Magenta" },
  hsl: { hue: "Hue", sat: "Saturation", lum: "Luminance", band: "Color band", showRange: "Show range", showRangeHint: "Marks the pixels the selected band affects on the image." },
  zones: { global: "Global", shadows: "Shadows", midtones: "Midtones", highlights: "Highlights" },
  grading: { zone: "Tonal zone", hue: "Hue", sat: "Saturation", luma: "Luminance", balance: "Balance", blending: "Blending" },
  channels: { red: "Red", cyan: "Cyan", green: "Green", magenta: "Magenta", yellow: "Yellow", white: "White", blue: "Blue", black: "Black", neutrals: "Neutrals" },
  selective: { channel: "Color channel", mode: "Method", c: "Cyan", m: "Magenta", y: "Yellow", k: "Black" },
  modes: { relative: "Relative", absolute: "Absolute" },
  primaries: { red: "Red primary", green: "Green primary", blue: "Blue primary" },
  calibration: { primary: "Primary", hue: "Hue", sat: "Saturation" },
  toning: {
    split: "Split toning", highlightHue: "Highlight hue", highlightSat: "Highlight saturation", shadowHue: "Shadow hue", shadowSat: "Shadow saturation",
    balance: "Balance", mono: "Monochrome", amount: "Amount", hue: "Hue", sat: "Saturation", bleach: "Bleach bypass",
  },
};

const zhHant: GradeLabels = {
  sections: { hsl: "HSL 色彩", grading: "4-way 色彩分級", selective: "可選顏色(CMYK)", calibration: "校準", toning: "色調" },
  reset: "重設{group}",
  bands: { red: "紅", orange: "橙", yellow: "黃", green: "綠", aqua: "水藍", blue: "藍", purple: "紫", magenta: "洋紅" },
  hsl: { hue: "色相", sat: "飽和度", lum: "明度", band: "色彩頻段", showRange: "顯示範圍", showRangeHint: "在影像上標示所選頻段影響的像素。" },
  zones: { global: "整體", shadows: "陰影", midtones: "中間調", highlights: "亮部" },
  grading: { zone: "色調區域", hue: "色相", sat: "飽和度", luma: "亮度", balance: "平衡", blending: "混合" },
  channels: { red: "紅色", cyan: "青色", green: "綠色", magenta: "洋紅", yellow: "黃色", white: "白色", blue: "藍色", black: "黑色", neutrals: "中性色" },
  selective: { channel: "顏色通道", mode: "方式", c: "青色", m: "洋紅", y: "黃色", k: "黑色" },
  modes: { relative: "相對", absolute: "絕對" },
  primaries: { red: "紅原色", green: "綠原色", blue: "藍原色" },
  calibration: { primary: "原色", hue: "色相", sat: "飽和度" },
  toning: {
    split: "分離色調", highlightHue: "亮部色相", highlightSat: "亮部飽和度", shadowHue: "陰影色相", shadowSat: "陰影飽和度",
    balance: "平衡", mono: "單色", amount: "強度", hue: "色相", sat: "飽和度", bleach: "留銀沖洗",
  },
};

const zhHans: GradeLabels = {
  sections: { hsl: "HSL 色彩", grading: "4-way 色彩分级", selective: "可选颜色(CMYK)", calibration: "校准", toning: "色调" },
  reset: "重置{group}",
  bands: { red: "红", orange: "橙", yellow: "黄", green: "绿", aqua: "浅绿", blue: "蓝", purple: "紫", magenta: "洋红" },
  hsl: { hue: "色相", sat: "饱和度", lum: "明度", band: "色彩频段", showRange: "显示范围", showRangeHint: "在图像上标出所选频段影响的像素。" },
  zones: { global: "整体", shadows: "阴影", midtones: "中间调", highlights: "高光" },
  grading: { zone: "色调区域", hue: "色相", sat: "饱和度", luma: "亮度", balance: "平衡", blending: "混合" },
  channels: { red: "红色", cyan: "青色", green: "绿色", magenta: "洋红", yellow: "黄色", white: "白色", blue: "蓝色", black: "黑色", neutrals: "中性色" },
  selective: { channel: "颜色通道", mode: "方式", c: "青色", m: "洋红", y: "黄色", k: "黑色" },
  modes: { relative: "相对", absolute: "绝对" },
  primaries: { red: "红原色", green: "绿原色", blue: "蓝原色" },
  calibration: { primary: "原色", hue: "色相", sat: "饱和度" },
  toning: {
    split: "分离色调", highlightHue: "高光色相", highlightSat: "高光饱和度", shadowHue: "阴影色相", shadowSat: "阴影饱和度",
    balance: "平衡", mono: "单色", amount: "强度", hue: "色相", sat: "饱和度", bleach: "留银冲洗",
  },
};

const LABELS: Record<Locale, GradeLabels> = { ko, en, "zh-Hant": zhHant, "zh-Hans": zhHans };

export function gradeLabels(locale: Locale): GradeLabels {
  return LABELS[locale] ?? ko;
}

