const f32 = (hex: number): number => {
  const bits = new Uint32Array([hex]);
  return new Float32Array(bits.buffer)[0];
};

export type Vec2 = { x: number; y: number };

/** 0x102134fa0 first band. */
export const DENSE_OFFSET_102134A84_A = f32(0x3dcccccd);
/** 0x102134fa0 second band. */
export const DENSE_OFFSET_102134A84_B = f32(0x3e6147ae);
/** 0x102134fa0 third band. */
export const DENSE_OFFSET_102134A84_C = f32(0x3eb33333);

function push(anchor: Vec2, point: Vec2, weight: number): Vec2 {
  return {
    x: point.x + (point.x - anchor.x) * weight,
    y: point.y + (point.y - anchor.y) * weight,
  };
}

/**
 * 0x102134a84 tail. For each source point, three results past that point,
 * away from `anchor`, at the three immediate weights. Bands stay contiguous.
 */
export function denseOffsetBands102134a84(anchor: Vec2, points: readonly Vec2[]): Vec2[] {
  const weights = [DENSE_OFFSET_102134A84_A, DENSE_OFFSET_102134A84_B, DENSE_OFFSET_102134A84_C];
  const out: Vec2[] = [];
  for (const weight of weights) {
    for (const point of points) out.push(push(anchor, point, weight));
  }
  return out;
}
