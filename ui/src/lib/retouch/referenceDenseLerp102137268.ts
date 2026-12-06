const f32 = (hex: number): number => {
  const bits = new Uint32Array([hex]);
  return new Float32Array(bits.buffer)[0];
};

export type Vec2 = { x: number; y: number };

/** 0x102137268 immediate. */
export const DENSE_LERP_ONE_THIRD = f32(0x3eaaaaab);
/** 0x102137268 immediate. */
export const DENSE_LERP_TWO_THIRDS = f32(0x3f2aaaab);
/** 0x102137ad8 first resample weight. */
export const DENSE_LERP_102137AD8_A = f32(0x3eaaa64c);
/** 0x102137ad8 second resample weight. */
export const DENSE_LERP_102137AD8_B = f32(0x3f2aa64c);

function mix(from: Vec2, toward: Vec2, weight: number): Vec2 {
  return {
    x: from.x + (toward.x - from.x) * weight,
    y: from.y + (toward.y - from.y) * weight,
  };
}

/** Two points from `from` toward `toward`, at the 0x102137268 weights. */
export function denseLerpPair102137268(from: Vec2, toward: Vec2): [Vec2, Vec2] {
  return [mix(from, toward, DENSE_LERP_ONE_THIRD), mix(from, toward, DENSE_LERP_TWO_THIRDS)];
}