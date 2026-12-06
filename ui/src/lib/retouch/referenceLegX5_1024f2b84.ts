const f32 = (hex: number): number => {
  const bits = new Uint32Array([hex]);
  return new Float32Array(bits.buffer)[0];
};

/** 0x1024f2b84 half immediate. */
const HALF = f32(0x3f000000);

/** Six floats at +0, +4, +0xa8, +0xac, +0xb0, +0xb4. Offset names, not point numbers. */
export type LegX51024f2b84Input = {
  p0: number;
  p4: number;
  p0xa8: number;
  p0xac: number;
  p0xb0: number;
  p0xb4: number;
};

/**
 * Confirmed leg distance at 0x1024f2b84, stopping before the +0x341 branch.
 * a0 = p0xa8 + p0, a1 = p0xac + p4.
 * d0 = a0 * f32(0x3f000000) - p0xb0, d1 = a1 * f32(0x3f000000) - p0xb4.
 * Result is hypot(d0, d1) + hypot(d0, d1).
 */
export function legX51024f2b84(input: LegX51024f2b84Input): number {
  const { p0, p4, p0xa8, p0xac, p0xb0, p0xb4 } = input;
  const a0 = p0xa8 + p0;
  const a1 = p0xac + p4;
  const d0 = a0 * HALF - p0xb0;
  const d1 = a1 * HALF - p0xb4;
  const length = Math.hypot(d0, d1);
  return length + length;
}
