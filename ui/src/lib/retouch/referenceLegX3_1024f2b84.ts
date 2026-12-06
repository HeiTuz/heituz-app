const f32 = (value: number): number => Math.fround(value);

/**
 * 0x1024f2f6c orr x8, xzr, #imm leaves 0x9999999999999999.
 * 0x1024f2f70 movk x8, #0x999a, then 0x1024f2f74 movk x8, #0xbfc9, lsl #48.
 */
const SCALE = (() => {
  const view = new DataView(new ArrayBuffer(8));
  view.setUint32(0, 0xbfc99999, false);
  view.setUint32(4, 0x9999999a, false);
  return view.getFloat64(0, false);
})();

/** Eight f32 fields of the x20 object, named by offset. */
export type LegX31024f2b84Input = {
  p0x80: number;
  p0x84: number;
  p0x88: number;
  p0x8c: number;
  p0x90: number;
  p0x94: number;
  p0x98: number;
  p0x9c: number;
};

function pair(x0: number, y0: number, x1: number, y1: number): number {
  const dx = f32(f32(x0) - f32(x1));
  const dy = f32(f32(y0) - f32(y1));
  const sum = f32(f32(dx * dx) + f32(dy * dy));
  return f32(Math.sqrt(sum));
}

function fmaxnm(left: number, right: number): number {
  if (Number.isNaN(left)) return right;
  if (Number.isNaN(right)) return left;
  return Math.max(left, right);
}

/**
 * Common factor stored through x3 at 0x1024f2b84.
 * s8 is fmaxnm of the two f32 lengths at 0x1024f2e90-0x1024f2ebc.
 * The return is f64(s8) * scale. The +0x341 paths that build the other addend are omitted.
 */
export function legX31024f2b84Product(input: LegX31024f2b84Input): number {
  const low = pair(input.p0x80, input.p0x84, input.p0x90, input.p0x94);
  const high = pair(input.p0x88, input.p0x8c, input.p0x98, input.p0x9c);
  return fmaxnm(low, high) * SCALE;
}
