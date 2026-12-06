import { blurSkinGlossMask } from "./skinGlossBlur";
import { selectSkinGlossHighlights, type SkinGlossSelectionInput } from "./skinGlossSelection";
import { prepareSkinGlossDetectionTones } from "./skinGlossTone";

export interface SkinGlossMaskInput extends SkinGlossSelectionInput {
  readonly radius: number;
}

export interface SkinGlossMask {
  readonly threshold: number;
  readonly mask: Uint8Array;
}

export interface SkinGlossGrayscaleInput extends Omit<SkinGlossMaskInput, "tones"> {
  readonly grayscale: Uint8Array;
}

export function buildSkinGlossMask(input: SkinGlossMaskInput): SkinGlossMask | null {
  const selection = selectSkinGlossHighlights(input);
  if (!selection) return null;
  const mask = blurSkinGlossMask({ mask: selection.mask, size: input.size, radius: input.radius });
  return mask ? { threshold: selection.threshold, mask } : null;
}

export function buildSkinGlossMaskFromGrayscale(input: SkinGlossGrayscaleInput): SkinGlossMask | null {
  if (!Number.isInteger(input.size) || input.size < 1 || input.size > 1000
    || input.grayscale.length !== input.size * input.size) return null;
  return buildSkinGlossMask({
    tones: prepareSkinGlossDetectionTones(input.grayscale), statisticsMask: input.statisticsMask,
    clipMask: input.clipMask, size: input.size, detectWeight: input.detectWeight, radius: input.radius,
  });
}
