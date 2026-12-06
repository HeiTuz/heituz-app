import { clamp01, type Rgb3 } from "./gradeColor";

/** Adobe RGB (1998) transfer exponent 563/256, with the sRGB <-> Adobe RGB primaries matrix reduced to the two non-trivial rows. */
const GAMMA = 563 / 256;
const R_FROM_R = 0.7151627;
const B_FROM_B = 0.9588295;

const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encode = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** In place: gamma-encoded sRGB -> gamma-encoded Adobe RGB. */
export function srgbToAdobeRgb(c: Rgb3): Rgb3 {
  const r = decode(c[0]);
  const g = decode(c[1]);
  const b = decode(c[2]);
  c[0] = (R_FROM_R * r + (1 - R_FROM_R) * g) ** (1 / GAMMA);
  c[1] = g ** (1 / GAMMA);
  c[2] = ((1 - B_FROM_B) * g + B_FROM_B * b) ** (1 / GAMMA);
  return c;
}

/** In place: gamma-encoded Adobe RGB -> gamma-encoded sRGB, clamped to 0..1. */
export function adobeRgbToSrgb(c: Rgb3): Rgb3 {
  const r = clamp01(c[0]) ** GAMMA;
  const g = clamp01(c[1]) ** GAMMA;
  const b = clamp01(c[2]) ** GAMMA;
  c[0] = clamp01(encode((r - (1 - R_FROM_R) * g) / R_FROM_R));
  c[1] = clamp01(encode(g));
  c[2] = clamp01(encode((b - (1 - B_FROM_B) * g) / B_FROM_B));
  return c;
}
