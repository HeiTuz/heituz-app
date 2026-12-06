/**
 * 자동 색감 후보 계산(측정 기록 imggen2-mobile-spec-probe-20261125.md 3.2절의
 * color/harness/probe.ts 알고리즘 포트, 정본 6.7절 4번).
 * levels·grayworld·combo는 기존 후보다. fourSlider는 정본 ED-2·ED-4의 네 조절값
 * (밝기·대비·채도·색온도) 후보로, 측정 소스 원시값을 슬라이더 수학으로 옮겼다.
 * 후보는 명시적 인자로만 받는다. 제품 기본값은 정하지 않는다(Q38 시트 판정 대기).
 * 계산 입력은 장변 512로 줄인 RGBA다(ED-2). 축소는 화면 쪽(앱)이 한다.
 */

import {
  applyBrightness,
  applyContrast,
  BRIGHTNESS_STOPS,
  CONTRAST_STOPS,
  clampSlider,
  colorParamsForSliders,
  neutralToWb,
  srgbToLinear,
  type ColorParams,
  type ColorSliderValues,
} from "./colorParams";
import { applyLevels } from "./tableLut";

/** ui/src/lib/retouch/recipe.ts의 LevelsParams와 같은 모양이다. */
export interface LevelsParams {
  inBlack: number;
  gamma: number;
  inWhite: number;
  outBlack: number;
  outWhite: number;
}

export type AutoColorCandidate = "levels" | "grayworld" | "combo" | "fourSlider";

export interface AutoColorInput {
  /** 불투명 여부에 관계없이 행우선 RGBA8 바이트. 완전 투명 화소는 계산에서 뺀다. */
  rgba: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  /**
   * combo 전용: grayworld 레시피를 렌더한 소형 이미지(장변 1024)의 RGBA다. 웹 원본
   * scripts/retouch-golden/renderDriver.mjs의 comboLevels 계약(grayworld 렌더 →
   * 소형 STAGE_FULL에서 levelsFrom)을 그대로 옮긴 것으로, 원본에서 다시 재지 않는다.
   */
  grayWorldRenderRgba?: Uint8Array;
}

export interface AutoColorResult {
  color: Partial<ColorParams>;
  levelsRgb: LevelsParams | null;
  /** fourSlider 후보만 채운다. 슬라이더 4개 값(ED-4)이다. */
  sliders: ColorSliderValues | null;
  diag: Record<string, number>;
}

const LEVEL_P = 0.005;
const MID_TARGET = 0.5;
const GAMMA_MIN = 0.6;
const GAMMA_MAX = 1.8;

interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  total: number;
}

/** 256-bin histograms of straight RGBA bytes; fully transparent pixels are ignored (engine histogram.ts 포트). */
export function computeHistogram(data: ArrayLike<number>): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    r[data[i]] += 1;
    g[data[i + 1]] += 1;
    b[data[i + 2]] += 1;
    luma[Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])] += 1;
    total += 1;
  }
  return { r, g, b, luma, total };
}

function percentileAt(hist: Uint32Array, total: number, p: number): number {
  let accumulated = 0;
  for (let i = 0; i < 256; i += 1) {
    accumulated += hist[i];
    if (accumulated >= total * p) return i;
  }
  return 255;
}

/** 휘도 백분위 levels 후보: 0.5%/99.5% 경계와 중앙값→0.5 감마(0.6~1.8 클램프). */
export function levelsFromRgba(data: ArrayLike<number>): {
  levels: LevelsParams;
  lo: number;
  hi: number;
  med: number;
} {
  const h = computeHistogram(data);
  const lo = percentileAt(h.luma, h.total, LEVEL_P);
  const hi = percentileAt(h.luma, h.total, 1 - LEVEL_P);
  const med = percentileAt(h.luma, h.total, 0.5);
  const inBlack = lo / 255;
  const inWhite = Math.max(hi / 255, inBlack + 0.01);
  const mid = Math.min(
    0.99,
    Math.max(0.01, (med / 255 - inBlack) / (inWhite - inBlack)),
  );
  const gamma = Math.min(
    GAMMA_MAX,
    Math.max(GAMMA_MIN, Math.log(mid) / Math.log(MID_TARGET)),
  );
  return { levels: { inBlack, gamma, inWhite, outBlack: 0, outWhite: 1 }, lo, hi, med };
}

/** grayworld·채도 측정이 함께 쓰는 유효 화소: 불투명이고 암부(휘도 5 미만)·포화(250 초과)가 아니다. */
function usablePixel(data: ArrayLike<number>, i: number): boolean {
  const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  return data[i + 3] !== 0 && lum >= 5 && lum <= 250;
}

/** 회색 기준 원시값: 포화·암부를 뺀 선형광 평균을 neutralToWb에 넣는다(측정 기록 probe.ts grayWorldFrom). */
export function grayWorldFromRgba(data: ArrayLike<number>): {
  temperature: number;
  tint: number;
  meanLinear: [number, number, number];
  usedFraction: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  let skipped = 0;
  const lut = new Float64Array(256);
  for (let i = 0; i < 256; i += 1) lut[i] = srgbToLinear(i / 255);
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (!usablePixel(data, i)) {
      skipped += 1;
      continue;
    }
    r += lut[data[i]];
    g += lut[data[i + 1]];
    b += lut[data[i + 2]];
    n += 1;
  }
  if (n === 0) throw new Error("grayworld 사용 화소가 없다");
  const mean: [number, number, number] = [r / n, g / n, b / n];
  const wb = neutralToWb(mean);
  return {
    temperature: wb.temperature,
    tint: wb.tint,
    meanLinear: mean,
    usedFraction: n / (n + skipped),
  };
}

/**
 * ED-2 네 조절값 후보(정본 ED-2·ED-4)의 신규 가정 상수다. 측정 소스(probe.ts)에는
 * 채도 원시값이 없어 아래 값은 새 가정이며, Q38 비교판에서 사람이 판정한다.
 */
/** 유채색 화소의 인코딩 sRGB 평균 채도 비율 (max−min)/max 목표값. */
const SATURATION_TARGET = 0.25;
/**
 * 원본 채도 비율이 이 미만인 화소는 무채색(흰 벽·회색 배경)으로 보고 채도 평균에서 뺀다. 프레임 평균에
 * 넣으면 배경 비중만큼 평균이 내려가 이미 채도 0.31~0.40인 피부·머리까지 올렸다(시드림 A4: 무채색 86%, 평균 0.061).
 */
const CHROMATIC_MIN = 0.08;
/** 유효 화소 중 유채색 비율이 이 미만이면 무채색 사진으로 보고 채도를 0으로 둔다. */
const CHROMATIC_FRACTION_MIN = 0.01;
/** 채도 상향의 슬라이더 포인트 상한(보수 캡). */
const SATURATION_MAX_BOOST = 25;
/** 휘도 스팬이 이보다 좁으면 levels 스트레치가 판단 근거가 없어 대비를 0으로 둔다. */
const CONTRAST_MIN_SPAN = 0.04;
/** 대비 치환은 시그모이드 작동 구간(0.25..0.75)을 스트레치가 덮을 때만 쓴다(신규 가정, 여유 0.10). */
const CONTRAST_COVER_LOW = 0.35;
const CONTRAST_COVER_HIGH = 0.65;

/** diag.saturationSource 코드다. 0=상향, 1=무채색, 2=목표 도달, 3=유효 화소 없음. */
const SATURATION_SOURCE_BOOST = 0;
const SATURATION_SOURCE_NEUTRAL = 1;
const SATURATION_SOURCE_REACHED = 2;
const SATURATION_SOURCE_NO_USABLE = 3;

/**
 * ED-2 네 조절값 후보(정본 ED-2·ED-4). 측정 소스의 두 알고리즘(probe.ts levels·grayWorld)을
 * 슬라이더 4개 수학으로 옮긴다. temperature는 grayworld 측정값 그대로다.
 * 사진의 키(하이키·로우키)는 지우지 않는다. levels 정규화(중앙값→0.5)를 그대로 따르면 흰 벽·밝은
 * 피부로 중앙값이 높은 인물 사진을 항상 어둡게 했다(2026-12-02 실측: 낮 사진 10장 모두 밝기 음수).
 * - 대비: 0.5 중심 대칭 시그모이드의 25–75% 입력 폭을 levels 경계의 대칭 반폭
 *   max(0.5−inBlack, inWhite−0.5)에 맞춘 닫힌형 치환이다(중립 스팬 1에서 정확히 0). 한쪽만 빈
 *   히스토그램은 빈 쪽만큼 펴지 않는다. 스트레치가 시그모이드 작동 구간을 덮지 않으면 0이다.
 * - 밝기: 실제 파이프라인(applyContrast 뒤 applyBrightness)으로 중앙값을 levels 후보의 중앙값 출력
 *   (tableLut은 x^(1/gamma))까지 올리기만 한다(0..100). 감마로 어둡게 해도 날아간 하이라이트는
 *   돌아오지 않고 중간톤(피부)만 탁해진다. 대비만으로 목표에 닿거나 넘으면 0이다.
 * - 채도(측정 소스에 없는 신규 가정): 위 대비·밝기를 적용한 뒤 유채색 화소의 평균 채도를 재어
 *   목표 0.25로 보수적으로 끌어올린다(상한 +25). 대비·밝기가 이미 올린 채도를 다시 올리지 않는다.
 * 던지지 않는다: 퇴화 입력은 해당 값만 중립으로 떨어뜨리고 diag에 사유를 남긴다.
 */
export function fourSliderFromRgba(data: ArrayLike<number>): {
  sliders: ColorSliderValues;
  diag: Record<string, number>;
} {
  // 빈 입력(불투명 화소 0)은 모두 중립으로 떨어뜨린다(기존 후보와 달리 후보 자체가 0을 유지한다).
  if (computeHistogram(data).total === 0) {
    return {
      sliders: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
      diag: { temperatureFallback: 1, contrastFallback: 1, brightnessFallback: 1, saturationSource: SATURATION_SOURCE_NO_USABLE },
    };
  }
  const l = levelsFromRgba(data);
  const gamma = l.levels.gamma;
  const diag: Record<string, number> = {
    autoLo: l.lo,
    autoHi: l.hi,
    autoMed: l.med,
    levelsGamma: gamma,
    temperatureFallback: 0,
    contrastFallback: 0,
    brightnessFallback: 0,
  };
  const temperature = fourSliderTemperature(data, diag);
  const span = l.levels.inWhite - l.levels.inBlack;
  const contrast = fourSliderContrast(l.levels, span, diag);
  const brightness = fourSliderBrightness(l, span, contrast, diag);
  const saturation = fourSliderSaturation(data, contrast, brightness, diag);
  const sliders: ColorSliderValues = { brightness, contrast, saturation, temperature };
  return { sliders, diag };
}

/** grayworld 측정 원시값으로 온도를 정한다. 유효 화소가 없으면 0으로 떨어뜨리고 diag에 남긴다. */
function fourSliderTemperature(data: ArrayLike<number>, diag: Record<string, number>): number {
  try {
    const gw = grayWorldFromRgba(data);
    diag.tint = gw.tint;
    diag.meanR = gw.meanLinear[0];
    diag.meanG = gw.meanLinear[1];
    diag.meanB = gw.meanLinear[2];
    diag.usedFraction = gw.usedFraction;
    return gw.temperature;
  } catch {
    // 유효 화소가 없으면 측정 근거가 없는 값만 중립으로 둔다(측정 소스 grayWorldFrom의 예외 계약).
    diag.temperatureFallback = 1;
    return 0;
  }
}

/** levels 경계의 대칭 반폭을 0.5 중심 시그모이드의 25–75% 입력 폭으로 맞춘다(닫힌형 역함수). */
function fourSliderContrast(levels: LevelsParams, span: number, diag: Record<string, number>): number {
  // 시그모이드 C(x) = x^a/(x^a+(1-x)^a)의 25–75% 입력 폭은 w = (3^(1/a)−1)/(3^(1/a)+1)이라
  // 3^(1/a) = (1+w)/(1−w)로 풀린다. 0.5 중심 대칭 스팬 2h의 levels 스트레치에서 같은 폭은 w = h다.
  // C는 양 끝을 같은 비율로 펴므로 h는 0.5에서 덜 빈 쪽 경계까지의 거리다. span의 반(w = 0.5·span)을
  // 쓰면 하이키(흑점만 높음)를 양쪽이 빈 흐린 사진으로 읽어 대비를 과하게 올렸다(juri-frontal 원시
  // 59, 피부·머리 채도 +3.6).
  // 스트레치가 시그모이드 작동 구간을 덮지 않으면 폭 치환은 중앙값을 목표 반대로 누르므로
  // (독립 검토 결함 2) 0으로 떨어뜨린다.
  const stretchCoversMidtone = levels.inBlack <= CONTRAST_COVER_LOW && levels.inWhite >= CONTRAST_COVER_HIGH;
  if (span >= CONTRAST_MIN_SPAN && stretchCoversMidtone) {
    const s = Math.max(0.5 - levels.inBlack, levels.inWhite - 0.5);
    const contrastA = Math.log(3) / Math.log((1 + s) / (1 - s));
    const contrastUnclamped = (100 / CONTRAST_STOPS) * Math.log2(contrastA);
    diag.contrastUnclamped = contrastUnclamped;
    return clampSlider(contrastUnclamped);
  }
  diag.contrastFallback = 1;
  diag.contrastUnclamped = 0;
  return 0;
}

/** 실제 파이프라인(applyContrast 뒤 applyBrightness)으로 중앙값을 levels 목표까지 올린다(내리지 않는다). */
function fourSliderBrightness(
  l: { levels: LevelsParams; med: number },
  span: number,
  contrast: number,
  diag: Record<string, number>,
): number {
  // levels 표는 x^(1/gamma)다(tableLut.ts, 독립 검토 결함 1). 밝기는 올리기만 한다(0..100): 감마로
  // 내리면 날아간 하이라이트는 돌아오지 않고 중간톤(피부)만 탁해진다. 대비 뒤 중앙값이 이미 목표
  // 이상이면 0이다. 클램프는 기준을 향한 방향만 남긴다(과소 전달). 중앙값이 0..1 밖이거나 levels
  // 출력이 0..1 밖이면 0.
  const medianEncoded = l.med / 255;
  const levelsMedianTarget = applyLevels(l.levels, medianEncoded);
  diag.medianIn = medianEncoded;
  diag.levelsMedianTarget = levelsMedianTarget;
  if (span >= CONTRAST_MIN_SPAN && medianEncoded > 0 && medianEncoded < 1 && levelsMedianTarget > 0 && levelsMedianTarget < 1) {
    const contrastedMedian = applyContrast(medianEncoded, contrast);
    const exponent = Math.log(levelsMedianTarget) / Math.log(contrastedMedian);
    const brightnessUnclamped = -(100 / BRIGHTNESS_STOPS) * Math.log2(exponent);
    diag.brightnessUnclamped = brightnessUnclamped;
    const brightness = Math.max(0, clampSlider(brightnessUnclamped));
    diag.medianOut = applyBrightness(applyContrast(medianEncoded, contrast), brightness);
    return brightness;
  }
  diag.brightnessFallback = 1;
  diag.brightnessUnclamped = 0;
  diag.medianOut = medianEncoded;
  return 0;
}

/** 대비·밝기를 적용한 유채색 화소의 평균 채도 비율과 유효 화소 중 유채색 비율을 잰다. */
function tonedChromaticMean(
  data: ArrayLike<number>,
  contrast: number,
  brightness: number,
): { mean: number; fraction: number; usable: number } {
  const tone = new Float64Array(256);
  for (let v = 0; v < 256; v += 1) tone[v] = applyBrightness(applyContrast(v / 255, contrast), brightness);
  let sum = 0;
  let chromatic = 0;
  let usable = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (!usablePixel(data, i)) continue;
    usable += 1;
    const hi = Math.max(data[i], data[i + 1], data[i + 2]);
    if (hi === 0 || (hi - Math.min(data[i], data[i + 1], data[i + 2])) / hi < CHROMATIC_MIN) continue;
    const r = tone[data[i]];
    const g = tone[data[i + 1]];
    const b = tone[data[i + 2]];
    const toneHi = Math.max(r, g, b);
    sum += toneHi === 0 ? 0 : (toneHi - Math.min(r, g, b)) / toneHi;
    chromatic += 1;
  }
  return { mean: chromatic === 0 ? 0 : sum / chromatic, fraction: usable === 0 ? 0 : chromatic / usable, usable };
}

/** 채도(신규 가정): 대비·밝기 뒤 유채색 화소의 평균 채도를 목표까지 끌어올린다. 감쇠는 하지 않는다. */
function fourSliderSaturation(
  data: ArrayLike<number>,
  contrast: number,
  brightness: number,
  diag: Record<string, number>,
): number {
  const measured = tonedChromaticMean(data, contrast, brightness);
  if (measured.usable === 0) {
    diag.saturationSource = SATURATION_SOURCE_NO_USABLE;
    return 0;
  }
  const meanChroma = measured.mean;
  diag.meanChromaEncoded = meanChroma;
  diag.chromaticFraction = measured.fraction;
  let saturation: number;
  let saturationSource: number;
  if (measured.fraction < CHROMATIC_FRACTION_MIN) {
    saturation = 0;
    saturationSource = SATURATION_SOURCE_NEUTRAL;
  } else if (meanChroma >= SATURATION_TARGET) {
    saturation = 0;
    saturationSource = SATURATION_SOURCE_REACHED;
  } else {
    saturation = Math.min(SATURATION_MAX_BOOST, 100 * (SATURATION_TARGET / meanChroma - 1));
    saturationSource = SATURATION_SOURCE_BOOST;
  }
  diag.saturationSource = saturationSource;
  return saturation;
}

function grayWorldAutoColor(input: AutoColorInput, withLevels: boolean): AutoColorResult {
  const gw = grayWorldFromRgba(input.rgba);
  const baseDiag = {
    meanR: gw.meanLinear[0],
    meanG: gw.meanLinear[1],
    meanB: gw.meanLinear[2],
    usedFraction: gw.usedFraction,
  };
  if (withLevels) {
    if (!input.grayWorldRenderRgba) {
      throw new Error("combo는 grayworld 렌더 소형본이 필요하다(renderDriver.mjs comboLevels 계약)");
    }
    const l = levelsFromRgba(input.grayWorldRenderRgba);
    return {
      color: { temperature: gw.temperature, tint: gw.tint },
      levelsRgb: l.levels,
      sliders: null,
      diag: { autoLo: l.lo, autoHi: l.hi, autoMed: l.med, ...baseDiag },
    };
  }
  return {
    color: { temperature: gw.temperature, tint: gw.tint },
    levelsRgb: null,
    sliders: null,
    diag: baseDiag,
  };
}

/** 후보를 골라 레시피 패치를 내는 진입점. candidate는 항상 명시한다(Q38 전). */
export function autoColor(input: AutoColorInput, candidate: AutoColorCandidate): AutoColorResult {
  if (candidate === "levels") {
    const l = levelsFromRgba(input.rgba);
    return {
      color: {},
      levelsRgb: l.levels,
      sliders: null,
      diag: { autoLo: l.lo, autoHi: l.hi, autoMed: l.med },
    };
  }
  if (candidate === "fourSlider") {
    const r = fourSliderFromRgba(input.rgba);
    return {
      color: colorParamsForSliders(r.sliders),
      levelsRgb: null,
      sliders: r.sliders,
      diag: r.diag,
    };
  }
  return grayWorldAutoColor(input, candidate === "combo");
}
