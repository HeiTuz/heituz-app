export function piecewiseDegree(param: number, params: readonly number[], degrees: readonly number[]): number {
  if (params.length < 2 || params.length !== degrees.length) return param;
  for (let i = 0; i < params.length - 1; i++) {
    const start = params[i];
    const end = params[i + 1];
    if (start <= param && param <= end) {
      const span = end - start;
      const t = span === 0 ? 0 : (param - start) / span;
      return degrees[i] + (degrees[i + 1] - degrees[i]) * t;
    }
  }
  return param;
}

export function sliderToUnit(slider: number): number {
  return (slider + 1) / 2;
}

export const REFERENCE_FLAG_RANGES = {
  400: { params: [0, 0.5, 1], degrees: [0.5, 0, -0.5] },
  401: { params: [0, 0.5, 1], degrees: [0.6, 0, -0.6] },
  403: { params: [0, 0.5, 1], degrees: [-0.5, 0, 0.5] },
  404: { params: [0, 1], degrees: [0, 0.5] },
  405: { params: [0, 0.5, 1], degrees: [2, 0, -2] },
  406: { params: [0, 0.5, 1], degrees: [0.8, 0, -0.8] },
  407: { params: [0, 1], degrees: [1, 1.255] },
  408: { params: [0, 1], degrees: [0, 1] },
  409: { params: [0, 0.5, 1], degrees: [0.6, 0, -0.6] },
  410: { params: [0, 0.5, 1], degrees: [-0.5, 0, 1] },
  411: { params: [0, 1], degrees: [0, 0.4] },
  412: { params: [0, 1], degrees: [0, 0.4] },
  413: { params: [0, 1], degrees: [0, 0.55] },
  414: { params: [0, 1], degrees: [0, 0.55] },
  415: { params: [0, 1], degrees: [-1, 1] },
  416: { params: [0, 1], degrees: [-1, 1] },
  30074: { params: [0, 1], degrees: [1, -1] },
  30075: { params: [0, 1], degrees: [1, -1] },
  30094: { params: [0, 1], degrees: [0, 1] },
  30095: { params: [0, 1], degrees: [0, 1] },
  8050: { params: [0, 0.5, 1], degrees: [-1, 0, 1.3] },
  8051: { params: [0, 0.5, 1], degrees: [-1, 0, 1.3] },
} as const;

export function flagDegree(flag: keyof typeof REFERENCE_FLAG_RANGES, param: number): number {
  const row = REFERENCE_FLAG_RANGES[flag];
  return piecewiseDegree(param, row.params, row.degrees);
}

export function eyeWholeDegree(slider: number): number {
  return slider * (slider > 0 ? 1.3 : 1);
}

export function eyeWholeScale(degree: number): number {
  return 1 + 0.05 * degree;
}

export const EYE_PLUS50_DEFAULT_SCALE = 1.0325;

export function legSegmentContribution(factor: number, degree: number, segment: number, reference: number): number {
  if (!(reference > 0) || segment / reference < 0.3) return 0;
  return factor * degree;
}

export function legLengthStretch(degree: number): number {
  return Math.max(degree, 1) - 1;
}

export function legLengthStretchFromSlider(slider: number): number {
  const param = Math.max(0, Math.min(1, slider));
  return legLengthStretch(flagDegree(407, param));
}

export function mixOffset(primary: number, secondary: number): number {
  return primary * 0.8 + secondary * 0.2;
}

export function vec2At(record: ArrayLike<number>, byteOffset: number): { x: number; y: number } {
  const index = byteOffset / 4;
  return { x: record[index], y: record[index + 1] };
}

export function mixVec2(primary: { x: number; y: number }, secondary: { x: number; y: number }): { x: number; y: number } {
  return { x: mixOffset(primary.x, secondary.x), y: mixOffset(primary.y, secondary.y) };
}

export const WAIST_CHAIN_A = [[0x38, 0x40], [0x40, 0x48], [0x48, 0x50]] as const;
export const WAIST_CHAIN_B = [[0x60, 0x58], [0x68, 0x60], [0x70, 0x68]] as const;

export function waistChain(record: ArrayLike<number>, pairs: readonly (readonly [number, number])[]): { x: number; y: number }[] {
  return pairs.map(([primary, secondary]) => mixVec2(vec2At(record, primary), vec2At(record, secondary)));
}

export function roiAxis(record: ArrayLike<number>, offsets: readonly number[]): number {
  return mean12(offsets.map((offset) => record[offset / 4]));
}

export const ROI_X_OFFSETS = [0x660, 0x664, 0x668, 0x66c, 0x670, 0x674, 0x678, 0x67c, 0x680, 0x684, 0x694, 0x6a4] as const;
export const ROI_Y_OFFSETS = [0x6a8, 0x6ac, 0x6b0, 0x6b4, 0x6b8, 0x6bc, 0x6c0, 0x6c4, 0x6c8, 0x6cc, 0x6dc, 0x6ec] as const;
export const ROI_MEAN_SCALE = 0.083333336;

export function mean12(samples: readonly number[]): number {
  if (samples.length !== 12) throw new Error("roi mean expects 12 samples");
  return samples.reduce((sum, value) => sum + value, 0) * ROI_MEAN_SCALE;
}

export const EXPANDED_TO_RAW: Readonly<Record<number, number>> = {
  115: 109, 120: 114, 125: 119, 131: 125, 137: 131, 142: 136, 147: 141,
  148: 142, 150: 144, 153: 147, 165: 159, 168: 162, 170: 164,
};

export const FACE_WIDTH_DIRECT_BEFORE = [165, 168, 170] as const;
export const FACE_WIDTH_DIRECT_AFTER = [148, 150, 153] as const;
export const FACE_WIDTH_WINDOWS = [
  { inputs: [115, 120, 125], slots: [1, 2, 3, 4, 5] },
  { inputs: [120, 125, 131], slots: [2, 3, 4, 5, 6, 7] },
  { inputs: [131, 137, 142], slots: [1, 2, 3, 4, 5, 6] },
  { inputs: [137, 142, 147], slots: [3, 4, 5, 6] },
] as const;

export function faceWidthPointCount(): number {
  return FACE_WIDTH_DIRECT_BEFORE.length
    + FACE_WIDTH_WINDOWS.reduce((sum, window) => sum + window.slots.length, 0)
    + FACE_WIDTH_DIRECT_AFTER.length;
}

export type FaceWidthSlot =
  | { kind: "direct"; expanded: number; raw: number }
  | { kind: "window"; inputs: readonly number[]; slot: number };

export function faceWidthOrder(): FaceWidthSlot[] {
  const order: FaceWidthSlot[] = [];
  for (const expanded of FACE_WIDTH_DIRECT_BEFORE) {
    order.push({ kind: "direct", expanded, raw: EXPANDED_TO_RAW[expanded] });
  }
  for (const window of FACE_WIDTH_WINDOWS) {
    for (const slot of window.slots) order.push({ kind: "window", inputs: window.inputs, slot });
  }
  for (const expanded of FACE_WIDTH_DIRECT_AFTER) {
    order.push({ kind: "direct", expanded, raw: EXPANDED_TO_RAW[expanded] });
  }
  return order;
}

export function faceWidthDirectPoints(raw: ArrayLike<{ x: number; y: number } | undefined>): Array<{ expanded: number; raw: number; x: number; y: number }> {
  return [...FACE_WIDTH_DIRECT_BEFORE, ...FACE_WIDTH_DIRECT_AFTER].map((expanded) => {
    const index = EXPANDED_TO_RAW[expanded];
    const point = raw[index];
    if (!point) throw new Error("face width raw point missing");
    return { expanded, raw: index, x: point.x, y: point.y };
  });
}
