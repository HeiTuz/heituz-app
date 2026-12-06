export type Vec2 = { x: number; y: number };

/** Ten points copied from x0, x19+0x00 through +0x48, 8 bytes each. */
export type BrowNorm102127af4Points = readonly [
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
  Vec2,
];

/** scvtf leaves the integer as a float. */
const scvtf = (w: number): number => w;

/**
 * 0x102127ba8 through just before 0x102127d04.
 * s0 = scvtf(w23), s1 = scvtf(w24), then one reciprocal each of scvtf(w25) and scvtf(w26).
 * Every point: x' = (x - s0) / scvtf(w25), y' = (y - s1) / scvtf(w26).
 */
export function browNorm102127af4(
  points: BrowNorm102127af4Points,
  w23: number,
  w24: number,
  w25: number,
  w26: number,
): BrowNorm102127af4Points {
  const s0 = scvtf(w23);
  const s1 = scvtf(w24);
  const invX = 1 / scvtf(w25);
  const invY = 1 / scvtf(w26);
  const out = points.map((point) => ({
    x: (point.x - s0) * invX,
    y: (point.y - s1) * invY,
  }));
  return out as unknown as BrowNorm102127af4Points;
}
