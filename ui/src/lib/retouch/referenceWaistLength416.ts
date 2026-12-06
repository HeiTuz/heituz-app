const NEG_HALF = 0xbf000000;
const HALF = 0x3f000000;
const ONE = 0x3f800000;
const OUTSIDE = 0xbf800000;
const EPSILON = 0x3a83126f;
const SLOT4C = 0x46fffe00;

/** 0x1025270c4 `movi.2s` lane. Not stored as this bit pattern. */
export const WAIST_LENGTH_416_NEG_HALF_BITS = NEG_HALF;

/** 0x1025270d0 `movi.2s` lane. Not stored as this bit pattern. */
export const WAIST_LENGTH_416_HALF_BITS = HALF;

/** 0x102527350 / 0x10252736c / 0x1025273b8 / 0x1025273d8. Operand of the reciprocal, not the stored word. */
export const WAIST_LENGTH_416_ONE_BITS = ONE;

/** 0x1025273f8, 0x102527408, 0x102527568, 0x10252757c. Objdump prints `mov w9, #-0x40800000`. */
export const WAIST_LENGTH_416_OUTSIDE_BITS = OUTSIDE;

/** 0x10252700c / 0x10252702c. `fabs(degree)` must be greater than this. */
export const WAIST_LENGTH_416_EPSILON_BITS = EPSILON;

/** 0x1025276c0 / 0x1025276c4. Bits stored at `[x20+0x4c]` when either s32 at `[x20+0x3c]` is 0. */
export const WAIST_LENGTH_416_SLOT4C_BITS = SLOT4C;

export type WordPair = readonly [number, number];

export type ReferenceWaistLength416Input = {
  /** `[[x19+8]+0x70]+0x28` at 0x102526d44. Only 1 reaches the copies. */
  listCount: number;
  /** Eight bytes loaded at 0x102526f7c and stored at 0x102526f80. Two u32 lanes. */
  copy2c4: WordPair;
  /** s8 after `bl 0x1024fdc80`. Callee-saved across the later calls. */
  degree: number;
  /**
   * Bit 0 of w25 at 0x102527044.
   * The last node-loop trip either replaces w25 with bit 0 of the byte at `[[x21+0x28]]`
   * (`0x102526f50`) or ORs the low 32 bits of the qword loaded before `0x102526d60`.
   */
  walkBit0: boolean;
  /** `[x19+0x2c0]` at 0x102527078. Signed. Below 1 skips the point loop. */
  boundCount: number;
  /** Pairs at `[x19+0x2b0]`, then `[x19+0x2b8]`, in loop order. */
  lows: readonly WordPair[];
  highs: readonly WordPair[];
  /** s32 pair loaded at 0x102527074, before `bl 0x1025277f0`. */
  truncDim: readonly [number, number];
  /** Byte at `[[[x19+8]+0x98]+0x90]`. Zero selects `[x19+0x278]`, otherwise `[x19+0x288]`. */
  flag90: number;
  /** x22 nonzero: some element matched `[x21+0xa8]` at `+0x162c`. */
  matched: boolean;
  /** `[x22+0x4d0]`, `[x22+0x4d4]`. Read only when `matched` is true. */
  numer: WordPair;
  /** s32 pair loaded for the quotient and, on the `+0x278` path, the `sp+0x10` gate. */
  divDim: readonly [number, number];
  /** `[x19+0x2a9]`. Zero sends `+0x2a4` to the outside word when x22 is set. */
  byte2a9: number;
  /** `[x19+0x2cc]`. Same role as `byte2a9`. */
  byte2cc: number;
  /** Eight bytes at `[x19+0x2d0]`, copied only on the reciprocal path. */
  copy2d0: WordPair;
};

export type ReferenceWaistLength416Stores = {
  /** `[x19+0x2c4]`. Null when `listCount` is not 1. */
  at2c4: WordPair | null;
  /** Low vector at `sp+0x30`: `frintz(fma(min, truncDim, -0.5))` per lane. */
  stackLo: WordPair | null;
  /** High vector at `sp+0x38`: `frintz(fma(max, truncDim, 0.5)) - stackLo`. */
  stackSpan: WordPair | null;
  /**
   * `sp+0x10` on the `flag90 == 0` path when both `divDim` words are nonzero.
   * Lane 0 is spanY+loY. Lane 1 is spanX+loX.
   */
  stack10: WordPair | null;
  /** `0x288` or `0x278` when `+0x2a4` is written. */
  base: 0x278 | 0x288 | null;
  /** `+0x2a4` on that base. Reciprocal, or the outside word. */
  at2a4: number | null;
  /** `+0x2a8` on that base. Present only with the reciprocal. */
  at2a8: WordPair | null;
  /**
   * `[x20+0x4c]` on the `flag90 == 0` path when either s32 at `[x20+0x3c]` is 0.
   * Bits `0x46fffe00`. Both words nonzero store `scvtf` of the first word, not this constant.
   * `[x21+0x4c]` is read after `bl 0x1021fd1e4` and is not this field.
   */
  at4c: number | null;
};

const f32FromBits = (hex: number): number => {
  const bits = new Uint32Array([hex >>> 0]);
  return new Float32Array(bits.buffer)[0];
};

const f32Bits = (value: number): number => {
  const bits = new Uint32Array(1);
  new Float32Array(bits.buffer)[0] = value;
  return bits[0] >>> 0;
};

const f32 = (value: number): number => Math.fround(value);

const negHalf = f32FromBits(NEG_HALF);
const half = f32FromBits(HALF);
const one = f32FromBits(ONE);
const outside = f32FromBits(OUTSIDE);
const epsilon = f32FromBits(EPSILON);
const slot4c = f32FromBits(SLOT4C);

const roundMag = (sign: number, mag: bigint, sh: number): number => {
  if (mag === 0n) return f32FromBits(sign ? 0x80000000 : 0);
  const bits = mag.toString(2).length;
  let expUnb = sh + bits - 1;
  if (bits > 24) {
    const drop = bits - 24;
    const main = mag >> BigInt(drop);
    const rem = mag & ((1n << BigInt(drop)) - 1n);
    const halfway = 1n << BigInt(drop - 1);
    let rounded = main;
    if (rem > halfway || (rem === halfway && (main & 1n) === 1n)) rounded += 1n;
    if (rounded === 1n << 24n) {
      rounded >>= 1n;
      expUnb += 1;
    }
    mag = rounded;
  } else if (bits < 24) {
    mag <<= BigInt(24 - bits);
  }
  if (expUnb > 127) return f32FromBits((sign << 31) | 0x7f800000);
  if (expUnb < -126) {
    const shift = expUnb + 126;
    let frac: bigint;
    if (shift >= 0) {
      frac = mag << BigInt(shift);
    } else {
      const drop = -shift;
      if (drop >= 48) return f32FromBits(sign << 31);
      const main = mag >> BigInt(drop);
      const rem = mag & ((1n << BigInt(drop)) - 1n);
      const halfway = 1n << BigInt(drop - 1);
      let rounded = main;
      if (rem > halfway || (rem === halfway && (main & 1n) === 1n)) rounded += 1n;
      frac = rounded;
    }
    if (frac >= 0x800000n) return f32FromBits((sign << 31) | (1 << 23));
    return f32FromBits((sign << 31) | Number(frac));
  }
  const field = expUnb + 127;
  const frac = Number(mag & 0x7fffffn);
  return f32FromBits((sign << 31) | (field << 23) | frac);
};

/** `fmla.2s`: round-to-nearest-even f32(acc + left * right), one rounding. */
const fmla = (acc: number, left: number, right: number): number => {
  const ua = f32Bits(left);
  const ub = f32Bits(right);
  const uc = f32Bits(acc);
  const nan = (word: number): boolean => (word & 0x7fffffff) > 0x7f800000;
  const inf = (word: number): boolean => (word & 0x7fffffff) === 0x7f800000;
  const zero = (word: number): boolean => (word & 0x7fffffff) === 0;
  if (nan(ua) || nan(ub) || nan(uc)) return f32FromBits(0x7fc00000);
  if ((inf(ua) && zero(ub)) || (inf(ub) && zero(ua))) return f32FromBits(0x7fc00000);
  const signP = (ua >>> 31) ^ (ub >>> 31);
  if (inf(ua) || inf(ub)) {
    if (inf(uc) && (uc >>> 31) !== signP) return f32FromBits(0x7fc00000);
    return f32FromBits((signP << 31) | 0x7f800000);
  }
  if (inf(uc)) return acc;
  const decode = (word: number): { sign: number; mag: bigint; sh: number } => {
    const sign = word >>> 31;
    const exp = (word >>> 23) & 0xff;
    const frac = word & 0x7fffff;
    if (exp === 0) return { sign, mag: BigInt(frac), sh: -149 };
    return { sign, mag: BigInt(frac | 0x800000), sh: exp - 127 - 23 };
  };
  const leftDec = decode(ua);
  const rightDec = decode(ub);
  const accDec = decode(uc);
  const magP = leftDec.mag * rightDec.mag;
  const shP = leftDec.sh + rightDec.sh;
  if (magP === 0n) {
    if (accDec.mag === 0n) return f32FromBits(signP === 1 && accDec.sign === 1 ? 0x80000000 : 0);
    return acc;
  }
  if (accDec.mag === 0n) return roundMag(signP, magP, shP);
  const base = shP < accDec.sh ? shP : accDec.sh;
  const product = magP << BigInt(shP - base);
  const addend = accDec.mag << BigInt(accDec.sh - base);
  if (signP === accDec.sign) return roundMag(signP, product + addend, base);
  if (product === addend) return f32FromBits(0);
  if (product > addend) return roundMag(signP, product - addend, base);
  return roundMag(accDec.sign, addend - product, base);
};

const fminnm = (left: number, right: number): number => {
  if (Number.isNaN(left)) return right;
  if (Number.isNaN(right)) return left;
  return Math.min(left, right);
};

const fmaxnm = (left: number, right: number): number => {
  if (Number.isNaN(left)) return right;
  if (Number.isNaN(right)) return left;
  return Math.max(left, right);
};

/** `frintz`: round toward zero. `Math.trunc(-0.5)` stays -0. */
const frintz = (value: number): number => {
  if (Number.isNaN(value)) return Number.NaN;
  return f32(Math.trunc(value));
};

const scvtf = (word: number): number => f32(word | 0);

const words = (pair: WordPair): WordPair => [pair[0] >>> 0, pair[1] >>> 0];

const empty = {
  at2c4: null,
  stackLo: null,
  stackSpan: null,
  stack10: null,
  base: null,
  at2a4: null,
  at2a8: null,
  at4c: null,
} as const;

const reciprocal = (numer: WordPair, divDim: readonly [number, number]): number => {
  const rx = f32(f32(numer[0]) / scvtf(divDim[0]));
  const ry = f32(f32(numer[1]) / scvtf(divDim[1]));
  const min = fminnm(fminnm(fminnm(ry, rx), f32(one - rx)), f32(one - ry));
  return f32(one / min);
};

const stackSum = (
  lo: WordPair,
  span: WordPair,
  divDim: readonly [number, number],
): WordPair | null => {
  if ((divDim[0] | 0) === 0 || (divDim[1] | 0) === 0) return null;
  return [f32(span[1] + lo[1]), f32(span[0] + lo[0])];
};

/**
 * Stores in `0x102526c9c`.
 * `+0x2c4` is the 8-byte copy once the list count is 1.
 * The trunc pair is stored at `sp+0x30` only after `fabs(degree) > epsilon` and `walkBit0`.
 * `+0x2a4` is written only when both trunc spans are `> 0`.
 * The reciprocal needs a match, both marker bytes, and `degree < 0`. Every other reached case stores `0xbf800000`.
 * `+0x2a8` is copied only with the reciprocal. `sp+0x10` is the lane-swapped sum on the `+0x278` path.
 * On that path, `[x20+0x4c]` is `0x46fffe00` when either s32 at `[x20+0x3c]` is 0.
 */
export function referenceWaistLength416(input: ReferenceWaistLength416Input): ReferenceWaistLength416Stores {
  if (input.listCount !== 1) return { ...empty };
  const at2c4 = words(input.copy2c4);
  const degree = f32(input.degree);
  const magnitude = f32(Math.abs(degree));
  if (!(magnitude > epsilon) || !input.walkBit0) {
    return { ...empty, at2c4 };
  }

  const count = input.boundCount | 0;
  let minX = one;
  let minY = one;
  let maxX = 0;
  let maxY = 0;
  if (count >= 1) {
    if (!Number.isInteger(input.boundCount) || input.lows.length !== count || input.highs.length !== count) {
      throw new Error("0x102526c9c bound");
    }
    for (let i = 0; i < count; i += 1) {
      const low = input.lows[i];
      const high = input.highs[i];
      const px = f32(low[0]);
      const py = f32(low[1]);
      const qx = f32(high[0]);
      const qy = f32(high[1]);
      minX = fminnm(fminnm(px, minX), qx);
      minY = fminnm(fminnm(py, minY), qy);
      maxX = fmaxnm(fmaxnm(maxX, px), qx);
      maxY = fmaxnm(fmaxnm(maxY, py), qy);
    }
  }

  const dimX = scvtf(input.truncDim[0]);
  const dimY = scvtf(input.truncDim[1]);
  const loX = frintz(fmla(negHalf, minX, dimX));
  const loY = frintz(fmla(negHalf, minY, dimY));
  const spanX = f32(frintz(fmla(half, maxX, dimX)) - loX);
  const spanY = f32(frintz(fmla(half, maxY, dimY)) - loY);
  const stackLo: WordPair = [loX, loY];
  const stackSpan: WordPair = [spanX, spanY];
  if (!(spanX > 0) || !(spanY > 0)) {
    return { ...empty, at2c4, stackLo, stackSpan };
  }

  const base = input.flag90 === 0 ? 0x278 : 0x288;
  const reciprocalPath =
    input.matched && input.byte2a9 !== 0 && input.byte2cc !== 0 && degree < 0;
  const at2a4 = reciprocalPath ? reciprocal(input.numer, input.divDim) : outside;
  const at2a8 = reciprocalPath ? words(input.copy2d0) : null;
  const stack10 = base === 0x278 ? stackSum(stackLo, stackSpan, input.divDim) : null;
  const at4c =
    base === 0x278 && ((input.divDim[0] | 0) === 0 || (input.divDim[1] | 0) === 0) ? slot4c : null;
  return { at2c4, stackLo, stackSpan, stack10, base, at2a4, at2a8, at4c };
}
