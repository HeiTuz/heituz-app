/**
 * 색감 슬라이더와 레시피 color 값의 수학(ui/src/lib/retouch/colorMath.ts 포트).
 * V1 색감은 슬라이더 4개(밝기·대비·채도·색온도)만 노출하고(정본 D-편집, ED-4),
 * 레시피 ColorParams의 tint와 exposure는 슬라이더가 없어 0으로 둔다.
 * 슬라이더 범위는 엔진 범위 -100..100이다(ED-6).
 */

export type Vec3 = [number, number, number];

/** ui/src/lib/retouch/recipe.ts의 ColorParams와 같은 모양이다. */
export interface ColorParams {
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  brightness: number;
  saturation: number;
}

/** 색감 탭 슬라이더 4개(ED-4). 각 값은 -100..100이다. */
export interface ColorSliderValues {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
}

export const COLOR_SLIDER_RANGE = { min: -100, max: 100, step: 1 } as const;

export const COLOR_SLIDER_DEFAULT: ColorSliderValues = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
};

/** Rec. 709 luma weights; the shader uses the same triple. */
export const LUMA: Vec3 = [0.2126, 0.7152, 0.0722];

/** Slider +/-100 moves red and blue by this many stops in opposite directions. */
export const TEMPERATURE_STOPS = 1;
/** Slider +/-100 moves green by this many stops (positive = magenta). */
export const TINT_STOPS = 0.6;
/** 대비 슬라이더 ±100가 만드는 시그모이드 지수 a의 로그2 스케일이다. */
export const CONTRAST_STOPS = 1.5;
/** 밝기 슬라이더 ±100가 만드는 감마 지수의 로그2 스케일이다. */
export const BRIGHTNESS_STOPS = 1.2;
const SLIDER_MAX = 100;

/** 슬라이더 4개만 받아 레시피 color 값을 만든다. tint와 exposure는 슬라이더가 없다. */
export function colorParamsForSliders(sliders: ColorSliderValues): ColorParams {
  return {
    temperature: sliders.temperature,
    tint: 0,
    exposure: 0,
    contrast: sliders.contrast,
    brightness: sliders.brightness,
    saturation: sliders.saturation,
  };
}

/** 레시피 color 값에서 슬라이더 4개를 읽는다. tint와 exposure는 슬라이더에 없다. */
export function slidersForColorParams(params: ColorParams): ColorSliderValues {
  return {
    brightness: params.brightness,
    contrast: params.contrast,
    saturation: params.saturation,
    temperature: params.temperature,
  };
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** 슬라이더 범위(-100..100)로 고정한다. */
export function clampSlider(value: number): number {
  return Math.max(-SLIDER_MAX, Math.min(SLIDER_MAX, value));
}

/** exposure는 스톱 단위 ±4다(shared 레시피 스키마·데스크톱 슬라이더와 같다). 나머지 다섯 키는 슬라이더 범위 ±100이다. */
export const EXPOSURE_RANGE = 4;

export function clampColorParam(key: keyof ColorParams, value: number): number {
  return key === "exposure" ? Math.max(-EXPOSURE_RANGE, Math.min(EXPOSURE_RANGE, value)) : clampSlider(value);
}

/** 수동 값에 자동 몫을 더하고 범위로 자른다. 앱 렌더와 레시피 저장이 이 함수 하나를 써서 화면과 저장본이 어긋나지 않는다. */
export function addColorParams(base: ColorParams, extra: Partial<ColorParams> | null): ColorParams {
  const sum = (key: keyof ColorParams) => clampColorParam(key, base[key] + (extra?.[key] ?? 0));
  return {
    temperature: sum("temperature"), tint: sum("tint"), exposure: sum("exposure"),
    contrast: sum("contrast"), brightness: sum("brightness"), saturation: sum("saturation"),
  };
}

export const luma = (c: ArrayLike<number>): number =>
  LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2];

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

export const contrastExponent = (contrast: number): number =>
  2 ** ((contrast / SLIDER_MAX) * CONTRAST_STOPS);

export const brightnessExponent = (brightness: number): number =>
  2 ** ((-brightness / SLIDER_MAX) * BRIGHTNESS_STOPS);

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
  return [
    clamp01(y + (rgb[0] - y) * k),
    clamp01(y + (rgb[1] - y) * k),
    clamp01(y + (rgb[2] - y) * k),
  ];
}

/**
 * V1 색감 패스의 CPU 기준: 선형광에서 화이트밸런스·노출, 인코딩 값에서 대비·밝기·채도.
 * levels·curves·grade는 V1 범위 밖이라 항등으로 둔다(ui/src/lib/retouch/colorMath.ts의
 * preLutPixel에서 테이블 단계를 뺀 것과 같다).
 */
export function preLutPixel(srgb: Vec3, recipe: ColorParams): Vec3 {
  const { temperature, tint, exposure, contrast, brightness, saturation } = recipe;
  const gains = wbGains(temperature, tint);
  const stops = 2 ** exposure;
  const encoded = srgb.map((v, i) =>
    linearToSrgb(clamp01(srgbToLinear(v) * gains[i] * stops)),
  ) as Vec3;
  const toned = encoded.map((v) =>
    applyBrightness(applyContrast(v, contrast), brightness),
  ) as Vec3;
  return applySaturation(toned, saturation);
}
