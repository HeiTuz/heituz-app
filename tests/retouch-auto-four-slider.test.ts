import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoColor,
  fourSliderFromRgba,
  type LevelsParams,
} from "../mobile/modules/render/color/autoColor";
import { applyLevels } from "../mobile/modules/render/color/tableLut";
import {
  applyBrightness,
  applyContrast,
  applySaturation,
  BRIGHTNESS_STOPS,
  CONTRAST_STOPS,
  neutralToWb,
  srgbToLinear,
} from "../mobile/modules/render/color/colorParams";

const W = 32;
const H = 24;

/** A smooth gradient so every percentile bucket is populated (existing render-compare convention). */
function gradientRgba(): Uint8Array {
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const o = (y * W + x) * 4;
    rgba[o] = Math.min(255, x * 8 + y * 3);
    rgba[o + 1] = Math.min(255, y * 10 + x * 2);
    rgba[o + 2] = Math.min(255, (x + y) * 5);
    rgba[o + 3] = 255;
  }
  return rgba;
}

/** Mostly dark pixels with a bright tail: the 0.5th luma percentile sits above mid-gray. */
function tooDarkRgba(): Uint8Array {
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 130;
    rgba[i + 1] = 132;
    rgba[i + 2] = 128;
    rgba[i + 3] = 255;
  }
  for (let i = 0; i < W * H * 4; i += 400 * 4) rgba[i] = 250;
  return rgba;
}

const LUMA = [0.2126, 0.7152, 0.0722];

/** The measurement source's percentile (probe.ts pct): first byte whose cumulative share reaches p. */
function percentile(data: ArrayLike<number>, channel: 0 | 1 | 2 | "luma", p: number): number {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const index = channel === "luma"
      ? Math.round(LUMA[0] * data[i] + LUMA[1] * data[i + 1] + LUMA[2] * data[i + 2])
      : data[i + channel];
    hist[index] += 1;
    total += 1;
  }
  let accumulated = 0;
  for (let i = 0; i < 256; i += 1) {
    accumulated += hist[i];
    if (accumulated >= total * p) return i;
  }
  return 255;
}

/** The measurement source's levelsFrom (probe.ts): 0.5%/99.5% bounds, median to 0.5 gamma, 0.6..1.8 clamp. */
function expectedLevels(data: ArrayLike<number>): { levels: LevelsParams; lo: number; hi: number; med: number } {
  const lo = percentile(data, "luma", 0.005);
  const hi = percentile(data, "luma", 0.995);
  const med = percentile(data, "luma", 0.5);
  const inBlack = lo / 255;
  const inWhite = Math.max(hi / 255, inBlack + 0.01);
  const mn = Math.min(0.99, Math.max(0.01, (med / 255 - inBlack) / (inWhite - inBlack)));
  const gamma = Math.min(1.8, Math.max(0.6, Math.log(mn) / Math.log(0.5)));
  return { levels: { inBlack, gamma, inWhite, outBlack: 0, outWhite: 1 }, lo, hi, med };
}

/** The measurement source's grayWorldFrom (probe.ts): linear mean of mid-tone pixels through neutralToWb. */
function expectedGrayworld(data: ArrayLike<number>): { temperature: number; tint: number } {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const lum = LUMA[0] * data[i] + LUMA[1] * data[i + 1] + LUMA[2] * data[i + 2];
    if (data[i + 3] === 0 || lum < 5 || lum > 250) continue;
    r += srgbToLinear(data[i] / 255);
    g += srgbToLinear(data[i + 1] / 255);
    b += srgbToLinear(data[i + 2] / 255);
    n += 1;
  }
  return neutralToWb([r / n, g / n, b / n]);
}

const chromaOf = (rgb: ArrayLike<number>) => {
  const hi = Math.max(rgb[0], rgb[1], rgb[2]);
  return hi === 0 ? 0 : (hi - Math.min(rgb[0], rgb[1], rgb[2])) / hi;
};

/** The chroma primitive: mean (max-min)/max of chromatic usable pixels (source chroma >= 0.08) after contrast and brightness. */
function expectedTonedChroma(data: ArrayLike<number>, contrast: number, brightness: number): { mean: number; fraction: number } {
  let chroma = 0, chromatic = 0, usable = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const lum = LUMA[0] * data[i] + LUMA[1] * data[i + 1] + LUMA[2] * data[i + 2];
    if (data[i + 3] === 0 || lum < 5 || lum > 250) continue;
    usable += 1;
    if (chromaOf([data[i], data[i + 1], data[i + 2]]) < 0.08) continue;
    chroma += chromaOf([0, 1, 2].map((c) => applyBrightness(applyContrast(data[i + c] / 255, contrast), brightness)));
    chromatic += 1;
  }
  return { mean: chromatic === 0 ? 0 : chroma / chromatic, fraction: chromatic / usable };
}

/** The fourSlider contrast convention: the sigmoid 25-75% input width equals the levels bounds' symmetric half-span around 0.5. */
function expectedContrast(data: ArrayLike<number>): number {
  const levels = expectedLevels(data).levels;
  const span = levels.inWhite - levels.inBlack;
  if (span < 0.04 || levels.inBlack > 0.35 || levels.inWhite < 0.65) return 0;
  const s = Math.max(0.5 - levels.inBlack, levels.inWhite - 0.5);
  const a = Math.log(3) / Math.log((1 + s) / (1 - s));
  return Math.max(-100, Math.min(100, (100 / CONTRAST_STOPS) * Math.log2(a)));
}

/** The fourSlider brightness convention: the real pipeline lifts the median to the levels candidate's
 * median output (applyLevels with the measured levels, tableLut x^(1/gamma)) and never darkens. */
function expectedBrightness(data: ArrayLike<number>, contrast: number): number {
  const levels = expectedLevels(data).levels;
  const span = levels.inWhite - levels.inBlack;
  const med = expectedLevels(data).med / 255;
  const target = applyLevels(levels, med);
  if (span < 0.04 || med <= 0 || med >= 1 || target <= 0 || target >= 1) return 0;
  const contrasted = applyContrast(med, contrast);
  const exponent = Math.log(target) / Math.log(contrasted);
  return Math.max(0, Math.min(100, -(100 / BRIGHTNESS_STOPS) * Math.log2(exponent)));
}

/** The fourSlider saturation convention: conservative boost toward the chroma target, never a cut. */
function expectedSaturation(data: ArrayLike<number>, contrast: number, brightness: number): number {
  const { mean, fraction } = expectedTonedChroma(data, contrast, brightness);
  if (fraction < 0.01 || mean >= 0.25) return 0;
  return Math.min(25, 100 * (0.25 / mean - 1));
}

test("fourSlider fills the ED-4 sliders from the measured source primitives", () => {
  const rgba = gradientRgba();
  const result = autoColor({ rgba, width: W, height: H }, "fourSlider");
  const levels = expectedLevels(rgba);
  const wb = expectedGrayworld(rgba);
  const sliders = result.sliders;
  assert.ok(sliders, "fourSlider는 슬라이더 값을 내야 한다");
  // Temperature is the measured grayworld value, exactly (ED-2 anchor).
  assert.ok(Math.abs(sliders.temperature - wb.temperature) < 1e-12);
  // Contrast matches the levels stretch 25-75% input width through the sigmoid's closed-form inverse.
  assert.ok(Math.abs(sliders.contrast - expectedContrast(rgba)) < 1e-9);
  // Brightness lifts the real pipeline's median output to the levels candidate's median output.
  assert.ok(Math.abs(sliders.brightness - expectedBrightness(rgba, sliders.contrast)) < 1e-9);
  // This gradient's median (0.58) sits above the levels target (0.5): auto keeps it instead of darkening.
  assert.ok(applyLevels(levels.levels, result.diag.medianIn) < result.diag.medianIn);
  assert.equal(sliders.brightness, 0);
  // Saturation conservatively targets the chromatic pixels' mean chroma after contrast and brightness.
  assert.ok(Math.abs(sliders.saturation - expectedSaturation(rgba, sliders.contrast, sliders.brightness)) < 1e-9);
  assert.equal(result.color.tint, 0);
  assert.equal(result.color.exposure, 0);
  assert.equal(result.color.saturation, 0);
  assert.ok(Math.abs(result.diag.tint - wb.tint) < 1e-12);
  // Every slider stays finite inside the engine range (ED-2 unit-test gate).
  for (const value of [sliders.brightness, sliders.contrast, sliders.saturation, sliders.temperature]) {
    assert.ok(Number.isFinite(value));
    assert.ok(value >= -100 && value <= 100);
  }
});

test("the contrast convention keeps neutral images neutral (real applyContrast check)", () => {
  // Pure black tail, pure white tail, neutral middle: the levels span is exactly 1, so the
  // convention must give contrast 0 and the real sigmoid must be the identity at a=1.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const index = i / 4;
    const value = index < 4 ? 0 : index >= W * H - 4 ? 255 : 20 + Math.round((index - 4) * 215 / (W * H - 9));
    rgba[i] = value;
    rgba[i + 1] = value;
    rgba[i + 2] = value;
    rgba[i + 3] = 255;
  }
  const result = fourSliderFromRgba(rgba);
  assert.equal(result.sliders.contrast, 0);
  assert.equal(result.diag.contrastUnclamped, 0);
  assert.equal(result.sliders.saturation, 0);
  // Real-function input/output check: applyContrast at contrast 0 is exactly the identity.
  for (const x of [0.05, 0.25, 0.5, 0.75, 0.95]) {
    assert.ok(Math.abs(applyContrast(x, 0) - x) < 1e-12);
  }
});

test("the fitted contrast reproduces the stretch width on the real applyContrast", () => {
  // A gray ramp 60..200 leaves both ends empty, so the fit is a real stretch (not the identity).
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p += 1) {
    const value = 60 + Math.round((p * 140) / (W * H - 1));
    rgba.set([value, value, value, 255], p * 4);
  }
  const { sliders, diag } = fourSliderFromRgba(rgba);
  const levels = expectedLevels(rgba).levels;
  const span = levels.inWhite - levels.inBlack;
  assert.equal(diag.contrastFallback, 0);
  assert.ok(sliders.contrast > 10);
  // Real-function numeric inverse: find x with applyContrast(x, c) = 0.25 and 0.75.
  const inverse = (target: number) => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 80; k += 1) {
      const mid = (lo + hi) / 2;
      if (applyContrast(mid, sliders.contrast) < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const width = inverse(0.75) - inverse(0.25);
  assert.ok(span > 0);
  assert.ok(Math.abs(width - Math.max(0.5 - levels.inBlack, levels.inWhite - 0.5)) < 1e-6);
  // Partial-derivative check on the real function: dC/dx at 0.5 equals a.
  const a = 2 ** ((sliders.contrast / 100) * CONTRAST_STOPS);
  const h = 1e-6;
  const slope = (applyContrast(0.5 + h, sliders.contrast) - applyContrast(0.5 - h, sliders.contrast)) / (2 * h);
  assert.ok(Math.abs(slope - a) < 1e-6);
});

test("fourSlider clamps steep levels curves at the slider range", () => {
  // Two-tone histogram centered on the midtone: the levels stretch is steeper than the
  // contrast sigmoid can express, so the fit clamps at the slider bound.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = (i / 4) % 2 === 0 ? 84 : 168;
    rgba[i + 1] = rgba[i];
    rgba[i + 2] = rgba[i];
    rgba[i + 3] = 255;
  }
  const result = fourSliderFromRgba(rgba);
  assert.equal(result.sliders.contrast, 100);
  assert.ok(result.diag.contrastUnclamped > 100, "이 입력에서는 폭이 범위를 넘어야 한다");
  // The levels candidate maps this median to 0 — unreachable for the power law, so the
  // conservative fallback keeps the median untouched instead of moving it away.
  assert.equal(result.sliders.brightness, 0);
  assert.equal(result.diag.brightnessFallback, 1);
  assert.equal(result.diag.medianOut, result.diag.medianIn);
});

test("dark and degenerate inputs fall back instead of throwing", () => {
  // Dark valid input: no throw, contrast and saturation still computed, temperature kept.
  const dark = fourSliderFromRgba(tooDarkRgba());
  assert.ok(Number.isFinite(dark.sliders.temperature) && Number.isFinite(dark.sliders.contrast));
  assert.equal(dark.diag.temperatureFallback, 0);
  // Near-flat histogram: the levels span carries no stretch evidence, so contrast falls back to 0.
  const flat = new Uint8Array(W * H * 4);
  for (let i = 0; i < flat.length; i += 4) {
    flat[i] = 128;
    flat[i + 1] = 129;
    flat[i + 2] = 127;
    flat[i + 3] = 255;
  }
  const flatResult = fourSliderFromRgba(flat);
  assert.equal(flatResult.sliders.contrast, 0);
  assert.equal(flatResult.diag.contrastFallback, 1);
  assert.equal(flatResult.sliders.saturation, 0);
  // Empty input (no opaque pixel): everything neutral.
  const emptyResult = fourSliderFromRgba(new Uint8Array(W * H * 4));
  assert.deepEqual(emptyResult.sliders, { brightness: 0, contrast: 0, saturation: 0, temperature: 0 });
  assert.equal(emptyResult.diag.temperatureFallback, 1);
});

test("saturation boosts only genuinely chromatic washed-out inputs (real applySaturation check)", () => {
  // Mildly desaturated gray with a real tint: chroma 0.145 sits in the boost band.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 138;
    rgba[i + 1] = 128;
    rgba[i + 2] = 118;
    rgba[i + 3] = 255;
  }
  const result = fourSliderFromRgba(rgba);
  assert.equal(result.sliders.saturation, 25);
  // The real function moves the pixel chroma toward the target without exceeding it.
  const pixel = [138 / 255, 128 / 255, 118 / 255];
  const out = applySaturation(pixel as [number, number, number], result.sliders.saturation);
  assert.ok(chromaOf(out) > chromaOf(pixel));
  assert.ok(chromaOf(out) < 0.25);
  // Saturation 0 is the exact identity on the real function.
  const untouched = applySaturation(pixel as [number, number, number], 0);
  assert.deepEqual([...untouched], [...pixel]);
});

test("review repro: a dark skewed range moves the median toward the levels target, no crush", () => {
  // The independent review's defect case: range 10..100 with median 0.216 was crushed to 0.025.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const value = 10 + Math.round(((i / 4) % (W * H)) * 90 / (W * H));
    rgba[i] = value;
    rgba[i + 1] = value;
    rgba[i + 2] = value;
    rgba[i + 3] = 255;
  }
  const result = fourSliderFromRgba(rgba);
  // The stretch does not cover the sigmoid's action region, so contrast falls back.
  assert.equal(result.sliders.contrast, 0);
  assert.equal(result.diag.contrastFallback, 1);
  // The real pipeline moves the median to the levels candidate's median output (0.5 here).
  assert.ok(result.diag.medianOut > result.diag.medianIn, "중앙값이 기준을 향해 밝아져야 한다");
  const darkTarget = applyLevels(expectedLevels(rgba).levels, result.diag.medianIn);
  assert.ok(Math.abs(result.diag.medianOut - darkTarget) < 1e-6, "슬라이더 범위 안에서는 기준 출력에 닿는다");
});

test("a bright skewed range keeps its key: auto never darkens", () => {
  // Was "moves the median down toward the levels target": the levels median→0.5 normalisation darkened
  // every high-key portrait (white wall, light skin) by up to −18 after softening.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const value = 155 + Math.round(((i / 4) % (W * H)) * 90 / (W * H));
    rgba[i] = value;
    rgba[i + 1] = value;
    rgba[i + 2] = value;
    rgba[i + 3] = 255;
  }
  const result = fourSliderFromRgba(rgba);
  assert.ok(applyLevels(expectedLevels(rgba).levels, result.diag.medianIn) < result.diag.medianIn, "levels 목표는 더 어둡다");
  assert.equal(result.sliders.contrast, 0);
  assert.equal(result.sliders.brightness, 0);
  assert.equal(result.diag.brightnessFallback, 0);
  assert.equal(result.diag.medianOut, result.diag.medianIn);
});

/** A high-key portrait stand-in: white wall, light warm skin and blonde hair, a few dark pixels (eyes). */
function highKeyPortraitRgba(): Uint8Array {
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p += 1) {
    const o = p * 4;
    const tone = (p * 37) % 23;
    // 50% wall (near neutral), 30% skin (chroma ~0.30), 18% hair (chroma ~0.35), 2% dark accents.
    const kind = p % 50;
    const rgb = kind < 25 ? [218 + tone, 220 + tone, 214 + tone]
      : kind < 40 ? [210 + tone, 165 + tone, 140 + tone]
        : kind < 49 ? [180 + tone, 150 + tone, 105 + tone]
          : [40 + tone, 30 + tone, 28 + tone];
    rgba.set([...rgb, 255], o);
  }
  return rgba;
}

test("a high-key portrait is not darkened, its chroma is not boosted and its contrast stays mild", () => {
  const rgba = highKeyPortraitRgba();
  const levels = expectedLevels(rgba);
  assert.ok(levels.med / 255 > 0.6, "고명도 중앙값 입력이어야 한다");
  const { sliders } = fourSliderFromRgba(rgba);
  assert.equal(sliders.brightness, 0);
  // The neutral wall does not drag the chroma mean down: chromatic pixels already sit above the target.
  assert.equal(sliders.saturation, 0);
  // The real pipeline keeps the skin pixel's lightness and does not push its chroma past the source by more than the contrast adds.
  const skin: [number, number, number] = [221 / 255, 176 / 255, 151 / 255];
  const toned = skin.map((v) => applyBrightness(applyContrast(v, sliders.contrast), sliders.brightness));
  assert.ok(LUMA[0] * toned[0] + LUMA[1] * toned[1] + LUMA[2] * toned[2] >= LUMA[0] * skin[0] + LUMA[1] * skin[1] + LUMA[2] * skin[2] - 1e-9);
  // Contrast reads only the symmetric half-span: the black tail alone (eyes) gives a mild stretch.
  // The old convention (w = half the full span) read this as a hazy frame and stretched much harder.
  const w = 0.5 * (levels.levels.inWhite - levels.levels.inBlack);
  const oldContrast = (100 / CONTRAST_STOPS) * Math.log2(Math.log(3) / Math.log((1 + w) / (1 - w)));
  assert.ok(sliders.contrast > 0 && sliders.contrast < oldContrast - 5, `${sliders.contrast} vs ${oldContrast}`);
});

test("saturation ignores neutral background pixels but still lifts washed-out subjects", () => {
  // 90% white wall and 10% washed-out warm subject (chroma ~0.145): the subject alone sets the boost.
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p += 1) rgba.set(p % 10 === 0 ? [138, 128, 118, 255] : [240, 240, 238, 255], p * 4);
  const subjectOnly = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p += 1) subjectOnly.set([138, 128, 118, 255], p * 4);
  const withWall = fourSliderFromRgba(rgba);
  const alone = fourSliderFromRgba(subjectOnly);
  assert.ok(withWall.diag.chromaticFraction > 0.09 && withWall.diag.chromaticFraction < 0.11);
  assert.ok(Math.abs(withWall.diag.meanChromaEncoded - alone.diag.meanChromaEncoded) < 0.02, "벽 비중이 채도 평균을 바꾸지 않는다");
  assert.ok(alone.sliders.saturation > 0);
});

test("review repro: flat gray, white and black inputs stay neutral", () => {
  for (const value of [0, 128, 255]) {
    const rgba = new Uint8Array(W * H * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = value;
      rgba[i + 1] = value;
      rgba[i + 2] = value;
      rgba[i + 3] = 255;
    }
    const result = fourSliderFromRgba(rgba);
    assert.deepEqual(result.sliders, { brightness: 0, contrast: 0, saturation: 0, temperature: 0 });
    assert.equal(result.diag.brightnessFallback, 1);
    assert.equal(result.diag.contrastFallback, 1);
  }
});

test("the three existing candidates keep their output contracts", () => {
  const rgba = gradientRgba();
  const input = { rgba, width: W, height: H };
  const levels = autoColor(input, "levels");
  assert.deepEqual(Object.keys(levels.color), []);
  assert.equal(levels.sliders, null);
  const expected = expectedLevels(rgba);
  assert.deepEqual(levels.levelsRgb, expected.levels);
  assert.deepEqual(levels.diag, { autoLo: expected.lo, autoHi: expected.hi, autoMed: expected.med });

  const grayworld = autoColor(input, "grayworld");
  assert.deepEqual(Object.keys(grayworld.color), ["temperature", "tint"]);
  assert.equal(grayworld.levelsRgb, null);
  assert.equal(grayworld.sliders, null);
  const wb = expectedGrayworld(rgba);
  assert.ok(Math.abs(grayworld.color.temperature - wb.temperature) < 1e-12);
  assert.ok(Math.abs(grayworld.color.tint - wb.tint) < 1e-12);

  const combo = autoColor({ ...input, grayWorldRenderRgba: rgba }, "combo");
  assert.deepEqual(Object.keys(combo.color), ["temperature", "tint"]);
  assert.equal(combo.sliders, null);
  // combo re-measures levels from the provided small render, so the same RGBA gives the same table.
  assert.deepEqual(combo.levelsRgb, expected.levels);
});
