import { colorParamsForSliders } from "./colorParams";
import type { AutoColorResult } from "./autoColor";

const clampNum = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Apple Photos / Lightroom Auto 결의 자연스러운 자동 보정 감쇠·캡. 원본 분위기와 피부톤을 보호한다. */
export function softenAutoResult(result: AutoColorResult): AutoColorResult {
  if (result.sliders) {
    const s = result.sliders;
    const sliders = {
      brightness: Math.round(clampNum(s.brightness * 0.42, -18, 26)),
      contrast: Math.round(clampNum(s.contrast * 0.45, 0, 20)),
      saturation: Math.round(clampNum(s.saturation * 0.65, 0, 14)),
      temperature: Math.round(clampNum(s.temperature * 0.28, -16, 16)),
    };
    return { ...result, sliders, color: colorParamsForSliders(sliders) };
  }
  const color = {
    ...result.color,
    ...(result.color.temperature !== undefined ? { temperature: clampNum(result.color.temperature * 0.35, -18, 18) } : {}),
    ...(result.color.tint !== undefined ? { tint: clampNum(result.color.tint * 0.35, -12, 12) } : {}),
  };
  const levelsRgb = result.levelsRgb ? {
    ...result.levelsRgb,
    inBlack: result.levelsRgb.inBlack * 0.45,
    inWhite: 1 - (1 - result.levelsRgb.inWhite) * 0.45,
    // levels 감마 < 1은 밝은 인물 사진의 중앙값을 끌어내려 얼굴을 어둡게 한다(fourSlider 밝기와 같은 원인). 올리는 쪽만 남긴다.
    gamma: Math.max(1, 1 + (result.levelsRgb.gamma - 1) * 0.45),
  } : null;
  return { ...result, color, levelsRgb };
}
