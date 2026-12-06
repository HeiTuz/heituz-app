import { convertSkinGlossGrayscale } from "./skinGlossGrayscale";
import { resizeSkinGlossGrayscale } from "./skinGlossResize";
import { buildSkinGlossMaskFromGrayscale, type SkinGlossGrayscaleInput, type SkinGlossMask } from "./skinGlossMask";

export interface SkinGlossGrayRoiInput extends SkinGlossGrayscaleInput {
  readonly width: number;
  readonly height: number;
}

export interface SkinGlossRgbRoiInput extends Omit<SkinGlossGrayRoiInput, "grayscale"> {
  readonly pixels: Uint8Array | Uint8ClampedArray;
  readonly channels: 3 | 4;
}

export function buildSkinGlossMaskFromGrayRoi(input: SkinGlossGrayRoiInput): SkinGlossMask | null {
  const grayscale = resizeSkinGlossGrayscale(input);
  return grayscale ? buildSkinGlossMaskFromGrayscale({
    grayscale, size: input.size, statisticsMask: input.statisticsMask, clipMask: input.clipMask,
    detectWeight: input.detectWeight, radius: input.radius,
  }) : null;
}

export function buildSkinGlossMaskFromRgbRoi(input: SkinGlossRgbRoiInput): SkinGlossMask | null {
  if (!Number.isInteger(input.width) || input.width < 1 || input.width > 4096
    || !Number.isInteger(input.height) || input.height < 1 || input.height > 4096
    || input.pixels.length !== input.width * input.height * input.channels) return null;
  const grayscale = convertSkinGlossGrayscale(input.pixels, input.channels);
  return grayscale ? buildSkinGlossMaskFromGrayRoi({
    grayscale, width: input.width, height: input.height, size: input.size,
    statisticsMask: input.statisticsMask, clipMask: input.clipMask, detectWeight: input.detectWeight, radius: input.radius,
  }) : null;
}
