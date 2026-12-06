export type Vec2 = { x: number; y: number };

const f32 = (hex: number): number => {
  const bits = new Uint32Array([hex]);
  return new Float32Array(bits.buffer)[0];
};

const f32mul = (left: number, right: number): number => Math.fround(left * right);

/** Callee scale at 0x10226341c. Kept as its own factor so the product is not folded. */
const EYE_DEGREE_10226341C_SCALE = f32(0x3e4ccccd);

export type EyeDegree10226341cInput = {
  s8: number;
  s9: number;
  field88: number;
  field9c: number;
  fieldA0: number;
  points: readonly Vec2[];
  center0: Vec2;
  center1: Vec2;
  startIndex: number;
  count: number;
};

export type EyeDegree10226341cResult = {
  k0: number;
  k1: number;
  points: Vec2[];
};

/** s = head × field88 × fieldTail, then one more × f32(0x3e4ccccd) inside the callee. */
function degreeK(head: number, field88: number, fieldTail: number): number {
  const s = f32mul(f32mul(head, field88), fieldTail);
  return f32mul(s, EYE_DEGREE_10226341C_SCALE);
}

function shift(src: Vec2, center: Vec2, k: number): Vec2 {
  return {
    x: src.x + (src.x - center.x) * k,
    y: src.y + (src.y - center.y) * k,
  };
}

/**
 * 0x10226341c point move.
 * s0 = s8 × field88 × field9c, s1 = s9 × field88 × fieldA0, each then × f32(0x3e4ccccd).
 * Row 0 is point index 0 for `count` points (8 bytes each). Row 1 starts at `startIndex`.
 * The 0x48 constructor immediate stays with the caller.
 */
export function eyeDegree10226341c(input: EyeDegree10226341cInput): EyeDegree10226341cResult {
  const { s8, s9, field88, field9c, fieldA0, center0, center1, startIndex, count } = input;
  const src = input.points;
  if (count < 0 || startIndex < 0 || count > src.length || startIndex + count > src.length) {
    throw new Error("0x10226341c point range");
  }
  const k0 = degreeK(s8, field88, field9c);
  const k1 = degreeK(s9, field88, fieldA0);
  const points = src.map((point) => ({ x: point.x, y: point.y }));
  for (let i = 0; i < count; i += 1) points[i] = shift(src[i], center0, k0);
  for (let i = 0; i < count; i += 1) points[startIndex + i] = shift(src[startIndex + i], center1, k1);
  return { k0, k1, points };
}
