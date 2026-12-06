import type { Vec2 } from "./referenceEyeSpline.ts";

const f32 = (hex: number): number => {
  const bits = new Uint32Array([hex]);
  return new Float32Array(bits.buffer)[0];
};

/** Mesh floats. A=+0x8, B=+0x10, C=+0x18, D=+0x20, E=+0x28, F=+0x30, G=+0x38, H=+0x40, I=+0x48, J=+0x50. Each value is vec2. */
export type EyeShift1021264d4Points = {
  A: Vec2;
  B: Vec2;
  C: Vec2;
  D: Vec2;
  E: Vec2;
  F: Vec2;
  G: Vec2;
  H: Vec2;
  I: Vec2;
  J: Vec2;
};

export type EyeShift1021264d4Curve = readonly [Vec2, Vec2, Vec2, Vec2, Vec2];
export type EyeShift1021264d4Ring = readonly [EyeShift1021264d4Curve, EyeShift1021264d4Curve];

export const EYE_SHIFT_1021264D4 = {
  k6: f32(0x40c0000d),
  k5: f32(0x40a00002),
  km5: f32(0xc0a00002),
  k45: f32(0x408ffff8),
  km45: f32(0xc08ffff8),
  k22: f32(0x41b40008),
  m15: -15,
  p15: 15,
  k36: f32(0x42100008),
  km30: f32(0xc1f00001),
  k30: f32(0x41f00001),
  km27: f32(0xc1d7fff2),
  k27: f32(0x41d7fff2),
  k60: f32(0x4270000d),
  kNeg: f32(0xc2480000),
  k50: f32(0x42480000),
  km44: f32(0xc233fff3),
  k44: f32(0x4233fff3),
} as const;

function sides(bytePlus1: number): { s: number; opposite: number } {
  const s = bytePlus1 === 0 ? 1 : -1;
  return { s, opposite: -s };
}

/** 0x1021264d4 ring 1. Two 5-point curves. The caller joins them with eyeRing1021260c8. */
export function eyeShift1021264d4Ring1(points: EyeShift1021264d4Points, bytePlus1: number): EyeShift1021264d4Ring {
  const { s, opposite } = sides(bytePlus1);
  const { k6, k5, km5, k45, km45 } = EYE_SHIFT_1021264D4;
  const { A, B, C, D, E, F, G, H, I, J } = points;
  return [
    [
      { x: A.x - s * k6, y: A.y },
      { x: B.x, y: B.y + k5 },
      { x: C.x, y: C.y + k45 },
      { x: D.x, y: D.y + k5 },
      { x: E.x + opposite * km5, y: E.y },
    ],
    [
      { x: F.x + s * k5, y: F.y },
      { x: G.x, y: G.y + km5 },
      { x: H.x, y: H.y + km45 },
      { x: I.x, y: I.y + km5 },
      { x: J.x + opposite * k6, y: J.y },
    ],
  ];
}

/** 0x1021264d4 ring 2. Two 5-point curves. The caller joins them with eyeRing1021260c8. */
export function eyeShift1021264d4Ring2(points: EyeShift1021264d4Points, bytePlus1: number): EyeShift1021264d4Ring {
  const { s, opposite } = sides(bytePlus1);
  const { k22, m15, p15 } = EYE_SHIFT_1021264D4;
  const { A, B, C, D, E, F, G, H, I, J } = points;
  return [
    [
      { x: A.x + s * k22, y: A.y },
      { x: B.x, y: B.y + m15 },
      { x: C.x, y: C.y + m15 },
      { x: D.x, y: D.y + m15 },
      { x: E.x + opposite * p15, y: E.y },
    ],
    [
      { x: F.x + s * m15, y: F.y },
      { x: G.x, y: G.y + p15 },
      { x: H.x, y: H.y + p15 },
      { x: I.x, y: I.y + p15 },
      { x: J.x - opposite * k22, y: J.y },
    ],
  ];
}

/** 0x1021264d4 ring 3. Two 5-point curves. The caller joins them with eyeRing1021260c8. */
export function eyeShift1021264d4Ring3(points: EyeShift1021264d4Points, bytePlus1: number): EyeShift1021264d4Ring {
  const { s, opposite } = sides(bytePlus1);
  const { k36, km30, k30, km27, k27 } = EYE_SHIFT_1021264D4;
  const { A, B, C, D, E, F, G, H, I, J } = points;
  return [
    [
      { x: A.x + s * k36, y: A.y },
      { x: B.x, y: B.y + km30 },
      { x: C.x, y: C.y + km27 },
      { x: D.x, y: D.y + km30 },
      { x: E.x + opposite * k30, y: E.y },
    ],
    [
      { x: F.x + s * km30, y: F.y },
      { x: G.x, y: G.y + k30 },
      { x: H.x, y: H.y + k27 },
      { x: I.x, y: I.y + k30 },
      { x: J.x - opposite * k36, y: J.y },
    ],
  ];
}

/** 0x1021264d4 ring 4. Two 5-point curves. The caller joins them with eyeRing1021260c8. */
export function eyeShift1021264d4Ring4(points: EyeShift1021264d4Points, bytePlus1: number): EyeShift1021264d4Ring {
  const { s, opposite } = sides(bytePlus1);
  const { k60, kNeg, k50, km44, k44 } = EYE_SHIFT_1021264D4;
  const { A, B, C, D, E, F, G, H, I, J } = points;
  return [
    [
      { x: A.x + s * k60, y: A.y },
      { x: B.x, y: B.y + kNeg },
      { x: C.x, y: C.y + km44 },
      { x: D.x, y: D.y + kNeg },
      { x: E.x + opposite * k50, y: E.y },
    ],
    [
      { x: F.x + s * kNeg, y: F.y },
      { x: G.x, y: G.y + k50 },
      { x: H.x, y: H.y + k44 },
      { x: I.x, y: I.y + k50 },
      { x: J.x - opposite * k60, y: J.y },
    ],
  ];
}
