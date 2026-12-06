export type Vec2 = { x: number; y: number };

/** PoseRefine `NeckLength` ParamFlag. The move at 0x1024fa700 does not load this immediate. */
export const NECK_LENGTH_FLAG = 410;

/**
 * s32 keys at 0x10a174a98. The 0x1024faff8 loop reads these seven words and stops before the next.
 * Integers only. Not point numbers.
 */
export const NECK_MOVE_1024FA700_KEYS = [0xbb, 0xb8, 0xb5, 0xb1, 0xad, 0xaa, 0xa7] as const;

/** fmov immediates kept through the key loop: L*0.25, L*0.75, and L itself. */
const LENGTH_025 = 0.25;
const LENGTH_075 = 0.75;
const LENGTH_1 = 1;

export type NeckMove1024fa700Input = {
  P: Vec2;
  v8: Vec2;
  inner: number;
  ear: number;
  circle: number;
  pointFactor: number;
  L: number;
};

const zero = (): Vec2 => ({ x: 0, y: 0 });

function along(ux: number, uy: number, length: number): Vec2 {
  return { x: ux * length, y: uy * length };
}

/**
 * Confirmed move at 0x1024fa700 (0x1024faff8–0x1024fb0b8).
 * Direction is (P - v8) / |P - v8|. Lengths are inner*ear*(L*0.25),
 * circle*pointFactor*(L*0.75), and circle*pointFactor*(L*1).
 * Returns the three deltas. |P-v8| of 0 yields no move.
 */
export function neckMove1024fa700(input: NeckMove1024fa700Input): readonly [Vec2, Vec2, Vec2] {
  const { P, v8, inner, ear, circle, pointFactor, L } = input;
  const dx = P.x - v8.x;
  const dy = P.y - v8.y;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return [zero(), zero(), zero()];
  const ux = dx / distance;
  const uy = dy / distance;
  const quarter = inner * ear * (L * LENGTH_025);
  const threeQuarter = circle * pointFactor * (L * LENGTH_075);
  const full = circle * pointFactor * (L * LENGTH_1);
  return [along(ux, uy, quarter), along(ux, uy, threeQuarter), along(ux, uy, full)];
}
