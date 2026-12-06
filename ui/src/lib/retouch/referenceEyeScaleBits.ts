const f32 = (hex: number): number => {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, hex, false);
  return view.getFloat32(0, false);
};

/** 0x102263c70 mov/movk, fmov s3 at 0x102263c78, then fmul of the saved s0/s1. Not 0x3df5c29d. */
export const EYE_SCALE_102263790_BITS = f32(0x3f800f13);

/** 0x102263d40 mov/movk, fmov s2 at 0x102263d48. Not 0x3df5c29d. */
export const EYE_SCALE_102263D48_BITS = f32(0xbf800f13);

/** 0x10226421c movi.2s #0x3f, lsl #24 is f32 0x3f000000, then fmul of s0 and s1. Not 0x3f4cccde. */
export const EYE_SCALE_102264080_BITS = f32(0x3f000000);
