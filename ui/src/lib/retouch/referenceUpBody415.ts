export type Vec2 = { x: number; y: number };

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];

/** dst 0x30 and 0x58. */
export const UP_BODY_415_WEIGHT_A = f32(0x3dcccccd);

/** dst 0x38, 0x40, 0x48, and 0x50. */
export const UP_BODY_415_WEIGHT_B = f32(0x3e4ccccd);

export type UpBody415Offset = 0x30 | 0x38 | 0x40 | 0x48 | 0x50 | 0x58;

export type UpBody415Points = { [offset in UpBody415Offset]: Vec2 };

export type UpBody415Input = {
  s8: number;
  delta: Vec2;
  src: UpBody415Points;
};

function apply(src: Vec2, delta: Vec2, s11: number, weight: number): Vec2 {
  const scale = s11 * weight;
  return {
    x: src.x + delta.x * scale,
    y: src.y + delta.y * scale,
  };
}

/**
 * UpBodyRatio flag 415, s8 >= 0 only.
 * s11 = s8. s8 < 0 throws and does not evaluate the other branch.
 * Each dst point is src + delta * (s11 * weight), component-wise.
 * Keys stay byte offsets.
 */
export function referenceUpBody415(input: UpBody415Input): UpBody415Points {
  if (input.s8 < 0) throw new Error("s8 < 0");
  const s11 = input.s8;
  const { delta, src } = input;
  return {
    0x30: apply(src[0x30], delta, s11, UP_BODY_415_WEIGHT_A),
    0x38: apply(src[0x38], delta, s11, UP_BODY_415_WEIGHT_B),
    0x40: apply(src[0x40], delta, s11, UP_BODY_415_WEIGHT_B),
    0x48: apply(src[0x48], delta, s11, UP_BODY_415_WEIGHT_B),
    0x50: apply(src[0x50], delta, s11, UP_BODY_415_WEIGHT_B),
    0x58: apply(src[0x58], delta, s11, UP_BODY_415_WEIGHT_A),
  };
}
