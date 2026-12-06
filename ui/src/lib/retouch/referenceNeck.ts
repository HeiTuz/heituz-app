export type Vec2 = { x: number; y: number };

const COEFF_CIRCLE = 0x91c;
const COEFF_INNER = 0x920;
const COEFF_EAR = 0x924;
const COEFF_POINT = 0x928;
const SET1_START = 0x618;
const SET1_END = 0x690;
const SET1_COUNT = 15;
const SET2_BASE = 0x2b0;
const SET2_KEYS = [0xbb, 0xb8, 0xb5, 0xb1, 0xad, 0xaa, 0xa7] as const;

export type NeckPoint = {
  P: Vec2;
  weight: number;
  r1: number;
  r2: number;
  r3: number;
  dst1: Vec2;
  dst2: Vec2;
  dst3: Vec2;
};

export function neckWeight(loop: number, index: number): number {
  if (loop === 1) return (index * (-1 / 17) + 16 / 17) ** 2;
  return ((index + 1) / 17) ** 2;
}

export function neckRadii(args: {
  ear: number;
  inner: number;
  circle: number;
  pointFactor: number;
  halfLen: number;
  len: number;
  weight: number;
  distance: number;
}): { r1: number; r2: number; r3: number } {
  const { ear, inner, circle, pointFactor, halfLen, len, weight, distance } = args;
  if (distance === 0) throw new Error("neck radii: distance is zero");
  const r1 = ear * weight;
  const r2 = (inner * ((pointFactor - circle) * 0.75 * halfLen + ear * len)) / distance;
  const r3 = (inner * ((pointFactor - circle) * halfLen + ear * len)) / distance;
  return { r1, r2, r3 };
}

export function neckDestination(P: Vec2, C: Vec2, radius: number): Vec2 {
  const dx = P.x - C.x;
  const dy = P.y - C.y;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) throw new Error("neck destination: P equals C");
  return { x: P.x + (dx / distance) * radius, y: P.y + (dy / distance) * radius };
}

function readVec2(record: ArrayLike<number>, byteOffset: number): Vec2 {
  const i = byteOffset / 4;
  return { x: record[i], y: record[i + 1] };
}

export function readNeckInputs(
  record: ArrayLike<number>,
  pointFactorIndex: number,
  halfLen: number,
  len: number,
  center: Vec2,
): {
  set1: NeckPoint[];
  set2: NeckPoint[];
  circle: number;
  inner: number;
  ear: number;
  pointFactor: number;
} {
  const circle = record[COEFF_CIRCLE / 4];
  const inner = record[COEFF_INNER / 4];
  const ear = record[COEFF_EAR / 4];
  const pointFactor = record[(COEFF_POINT + pointFactorIndex * 4) / 4];

  const readPoint = (loop: number, index: number, byteOffset: number): NeckPoint => {
    const P = readVec2(record, byteOffset);
    const distance = Math.hypot(P.x - center.x, P.y - center.y);
    if (distance === 0) throw new Error("neck inputs: P equals C");
    const weight = neckWeight(loop, index);
    const { r1, r2, r3 } = neckRadii({
      ear,
      inner,
      circle,
      pointFactor,
      halfLen,
      len,
      weight,
      distance,
    });
    return {
      P,
      weight,
      r1,
      r2,
      r3,
      dst1: neckDestination(P, center, r1),
      dst2: neckDestination(P, center, r2),
      dst3: neckDestination(P, center, r3),
    };
  };

  const set1: NeckPoint[] = [];
  for (let i = 0; i < SET1_COUNT; i++) {
    const byteOffset = SET1_START + i * 8;
    if (byteOffset + 8 > SET1_END) throw new Error("neck inputs: set 1 exceeds 0x690");
    set1.push(readPoint(1, i, byteOffset));
  }

  const set2: NeckPoint[] = [];
  for (const [i, key] of SET2_KEYS.entries()) {
    set2.push(readPoint(2, i, key * 8 + SET2_BASE));
  }

  return { set1, set2, circle, inner, ear, pointFactor };
}
