const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];

const f32mul = (left: number, right: number): number => Math.fround(left * right);

const f32div = (left: number, right: number): number => Math.fround(left / right);

/** 0x102524ad8 `mov`/`movk`, then `fmov` at 0x102524ae0. */
export const WAIST_DEGREE_10252495C_NUMERATOR = f32(0x3da3d70a);

/** 0x102524c14 `mov`/`movk`, then `fmov` at 0x102524c1c. */
export const WAIST_DEGREE_10252495C_MIDDLE = f32(0x3fe66666);

export type WaistDegree10252495cInput = {
  degree: number;
  mix: number;
  scale: number;
  count: number;
};

/**
 * Completed-loop slot stores in 0x10252495c.
 * s1 = degree * f32(0x3da3d70a) * mix, two separate fmuls, then fdiv by the scale reload.
 * The same quotient is stored once per index.
 * `count == 3` then writes 0, that quotient * f32(0x3fe66666), and 0.
 */
export function waistDegree10252495c(input: WaistDegree10252495cInput): number[] {
  const { degree, mix, scale, count } = input;
  if (!Number.isInteger(count) || count < 1) throw new Error("0x10252495c count");
  const factor = f32div(f32mul(f32mul(degree, WAIST_DEGREE_10252495C_NUMERATOR), mix), scale);
  const slots = Array.from({ length: count }, () => factor);
  if (count === 3) {
    slots[0] = 0;
    slots[1] = f32mul(slots[1], WAIST_DEGREE_10252495C_MIDDLE);
    slots[2] = 0;
  }
  return slots;
}
