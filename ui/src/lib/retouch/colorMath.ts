import type { RetouchRecipe } from "./recipe";

export type Vec3 = [number, number, number];

/** Rec. 709 luma weights; the shader uses the same triple. */
export const LUMA: Vec3 = [0.2126, 0.7152, 0.0722];

/** Slider +/-100 moves red and blue by this many stops in opposite directions. */
export const TEMPERATURE_STOPS = 1;
/** Slider +/-100 moves green by this many stops (positive = magenta). */
export const TINT_STOPS = 0.6;
const CONTRAST_STOPS = 1.5;
const BRIGHTNESS_STOPS = 1.2;
const SLIDER_MAX = 100;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
export const luma = (c: ArrayLike<number>): number => LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2];

export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

/** Per-channel linear gains for the temperature/tint pair, scaled so neutral gray keeps its luminance. */
export function wbGains(temperature: number, tint: number): Vec3 {
  const t = (temperature / SLIDER_MAX) * TEMPERATURE_STOPS;
  const g = (tint / SLIDER_MAX) * TINT_STOPS;
  const gains: Vec3 = [2 ** t, 2 ** -g, 2 ** -t];
  const scale = 1 / luma(gains);
  return [gains[0] * scale, gains[1] * scale, gains[2] * scale];
}

/**
 * Inverts wbGains for a picked neutral (linear RGB). The luminance-normalised gain triple has
 * two degrees of freedom, so the pair is recovered exactly unless it falls outside the slider range.
 */
export function neutralToWb(linear: Vec3): { temperature: number; tint: number } {
  const [r, g, b] = linear.map((v) => Math.max(v, 1e-4));
  const a = Math.log2(g / r);
  const c = Math.log2(g / b);
  const stopsT = (a - c) / 2;
  const stopsG = (a + c) / 2;
  const clampSlider = (v: number) => Math.max(-SLIDER_MAX, Math.min(SLIDER_MAX, v));
  return {
    temperature: clampSlider((stopsT / TEMPERATURE_STOPS) * SLIDER_MAX),
    tint: clampSlider((stopsG / TINT_STOPS) * SLIDER_MAX),
  };
}

export const contrastExponent = (contrast: number): number => 2 ** ((contrast / SLIDER_MAX) * CONTRAST_STOPS);
export const brightnessExponent = (brightness: number): number => 2 ** ((-brightness / SLIDER_MAX) * BRIGHTNESS_STOPS);

/** Normalised sigmoid x^a / (x^a + (1-x)^a): fixes 0, 0.5 and 1, steeper for a > 1. */
export function applyContrast(x: number, contrast: number): number {
  const a = contrastExponent(contrast);
  const high = x ** a;
  return high / (high + (1 - x) ** a);
}

/** Gamma-style midtone lift; black and white stay put so highlights are not pushed out. */
export function applyBrightness(x: number, brightness: number): number {
  return x ** brightnessExponent(brightness);
}

export function applySaturation(rgb: Vec3, saturation: number): Vec3 {
  const y = luma(rgb);
  const k = 1 + saturation / SLIDER_MAX;
  return [clamp01(y + (rgb[0] - y) * k), clamp01(y + (rgb[1] - y) * k), clamp01(y + (rgb[2] - y) * k)];
}

/**
 * Everything before the levels/curves tables: white balance and exposure in linear light,
 * then contrast, brightness and saturation on the encoded values. Input and output are 0..1 sRGB.
 */
export function preLutPixel(srgb: Vec3, recipe: RetouchRecipe): Vec3 {
  const { temperature, tint, exposure, contrast, brightness, saturation } = recipe.color;
  const gains = wbGains(temperature, tint);
  const stops = 2 ** exposure;
  const encoded = srgb.map((v, i) => linearToSrgb(clamp01(srgbToLinear(v) * gains[i] * stops)));
  const toned = encoded.map((v) => applyBrightness(applyContrast(v, contrast), brightness)) as Vec3;
  return applySaturation(toned, saturation);
}
