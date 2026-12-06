const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex >>> 0]).buffer)[0];

const f32add = (left: number, right: number): number => Math.fround(left + right);

const f32mul = (left: number, right: number): number => Math.fround(left * right);

const f32div = (left: number, right: number): number => {
  if (right === 0) throw new Error("0x1021fd1e4 denominator");
  return Math.fround(left / right);
};

/** `scvtf` of a signed 32-bit word. */
const scvtf = (word: number): number => Math.fround(word | 0);

/** f32(0xbf000000). */
const NEG_HALF = f32(0xbf000000);

/** f32(0x3f000000). */
const HALF = f32(0x3f000000);

export type WaistBounds1021fd1e4Input = {
  in0: number;
  in4: number;
  in8: number;
  inC: number;
  /** Signed 32-bit word at +0x1c. */
  at1c: number;
  /** Signed 32-bit word at +0x20. */
  at20: number;
  w2: number;
  w3: number;
};

export type WaistBounds1021fd1e4Out = {
  sx: number;
  sy: number;
  out4: number;
  out5: number;
  out6: number;
  out7: number;
};

/**
 * Four stores from 0x1021fd1e4.
 * sx = scvtf(s32 at +0x1c) / scvtf(w2)
 * sy = scvtf(s32 at +0x20) / scvtf(w3)
 * out4 = in0 * sx + f32(0xbf000000)
 * out6 = (in8 + in0) * sx + f32(0x3f000000)
 * out5 = in4 * sy + f32(0xbf000000)
 * out7 = (inC + in4) * sy + f32(0x3f000000)
 * A zero divisor throws.
 */
export function waistBounds1021fd1e4(input: WaistBounds1021fd1e4Input): WaistBounds1021fd1e4Out {
  const sx = f32div(scvtf(input.at1c), scvtf(input.w2));
  const sy = f32div(scvtf(input.at20), scvtf(input.w3));
  const in0 = Math.fround(input.in0);
  const in4 = Math.fround(input.in4);
  const in8 = Math.fround(input.in8);
  const inC = Math.fround(input.inC);
  return {
    sx,
    sy,
    out4: f32add(f32mul(in0, sx), NEG_HALF),
    out5: f32add(f32mul(in4, sy), NEG_HALF),
    out6: f32add(f32mul(f32add(in8, in0), sx), HALF),
    out7: f32add(f32mul(f32add(inC, in4), sy), HALF),
  };
}
