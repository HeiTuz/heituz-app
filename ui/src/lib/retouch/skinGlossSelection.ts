export interface SkinGlossSelectionInput {
  readonly tones: Uint8Array;
  readonly statisticsMask: Uint8Array;
  readonly clipMask: Uint8Array;
  readonly size: number;
  readonly detectWeight: number;
}

export interface SkinGlossSelection {
  readonly threshold: number;
  readonly mask: Uint8Array;
}

const MAX_ROI_SIZE = 1000;

function validInput(input: SkinGlossSelectionInput): boolean {
  const length = input.size * input.size;
  return Number.isInteger(input.size) && input.size > 0 && input.size <= MAX_ROI_SIZE
    && Number.isFinite(input.detectWeight) && input.detectWeight >= 0 && input.detectWeight <= 1
    && input.tones.length === length && input.statisticsMask.length === length && input.clipMask.length === length;
}

function thresholdOf(input: SkinGlossSelectionInput): number {
  const histogram = new Uint32Array(256);
  for (let index = 0; index < input.tones.length; index += 1) {
    if (input.statisticsMask[index] !== 0) histogram[input.tones[index] ?? 0] += 1;
  }
  const target = Math.trunc(Math.fround(Math.fround(input.detectWeight) * Math.fround(input.size * input.size)));
  let count = 0;
  for (let tone = 255; tone >= 0; tone -= 1) {
    count += histogram[tone] ?? 0;
    if (count >= target) return tone;
  }
  return 255;
}

/** Consumes the prepared byte ROI; tone conversion, geometry and blur belong to the caller. */
export function selectSkinGlossHighlights(input: SkinGlossSelectionInput): SkinGlossSelection | null {
  if (!validInput(input)) return null;
  const threshold = thresholdOf(input);
  const mask = new Uint8Array(input.tones.length);
  for (let index = 0; index < mask.length; index += 1) {
    mask[index] = (input.tones[index] ?? 0) >= threshold ? (input.clipMask[index] ?? 0) : 0;
  }
  return { threshold, mask };
}
