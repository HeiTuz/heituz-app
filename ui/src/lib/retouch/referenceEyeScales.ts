const f32 = (hex: number): number => {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, hex, false);
  return view.getFloat32(0, false);
};

export const EYE_INNER_FIELD = 0.25;
export const EYE_INNER_MOVE = 0.2;
export const EYE_CALL_102264080_MOVE = f32(0x3e23d70a);

export const EYE_FOLLOW_SCALES = [
  { call: "0x102263790", scale: f32(0x3df5c29d) },
  { call: "0x102264080", scale: f32(0x3f4cccde) },
  { call: "0x1022644a8", scale: f32(0x3d75c2aa) },
  { call: "0x1022648c8", scale: f32(0x3eccccee) },
  { call: "0x102264d80", scale: f32(0x3ee6666a) },
] as const;

export const EYE_PASS_CALLS = ["0x10226341c", ...EYE_FOLLOW_SCALES.map((item) => item.call)] as const;

export function eyeDegreePeak(values: readonly number[]): number {
  let peak = 0;
  for (const value of values) peak = Math.max(peak, Math.abs(value));
  return peak;
}

export function eyeDeformParam(degree: number, scale: number, sideFactor = 1): number {
  return degree * scale * sideFactor;
}

export function eyeInnerForwardScale(degree: number, sideFactor = 1): number {
  return 1 + eyeDeformParam(degree, EYE_INNER_FIELD, sideFactor) * EYE_INNER_MOVE;
}

export function eyeCall102264080Param(degree: number, sideFactor = 1): number {
  return eyeDeformParam(degree, EYE_FOLLOW_SCALES[1].scale, sideFactor) * EYE_CALL_102264080_MOVE;
}

export function eyeCall102263790Param(degree: number, sideFactor = 1): number {
  return eyeDeformParam(degree, EYE_FOLLOW_SCALES[0].scale, sideFactor) * EYE_CALL_102264080_MOVE;
}

export function eyeCall1022648c8Param(degree: number, sideFactor = 1): number {
  return eyeDeformParam(degree, EYE_FOLLOW_SCALES[3].scale, sideFactor);
}

export function eyeCall1022644a8Param(degree: number, sideFactor = 1): number {
  return eyeDeformParam(degree, EYE_FOLLOW_SCALES[2].scale, sideFactor);
}

export function eyeCall102264d80Param(degree: number, sideFactor = 1): number {
  return eyeDeformParam(degree, EYE_FOLLOW_SCALES[4].scale, sideFactor);
}
