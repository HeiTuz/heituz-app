import { LUMA, preLutPixel, type Vec3 } from "./colorMath";
import { makeCurve } from "./monotoneSpline";
import type { LevelsParams, RetouchRecipe } from "./recipe";
import { applyGradePixel } from "./grade3d";
import { DEFAULT_GRADE } from "./gradeRecipe";
import { DEFAULT_FILTER, filterPixel } from "./filterRecipe";

/** Input steps of every baked table. The shader interpolates between neighbouring entries. */
export const LUT_SIZE = 4096;

export type TableChannel = "r" | "g" | "b";

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Input black/white points, midtone gamma, then the output range, in encoded (display) values. */
export function applyLevels(levels: LevelsParams, x: number): number {
  const span = Math.max(levels.inWhite - levels.inBlack, 1e-6);
  const t = clamp01((x - levels.inBlack) / span) ** (1 / levels.gamma);
  return levels.outBlack + t * (levels.outWhite - levels.outBlack);
}

function fillLut(size: number, map: (x: number) => number): Float32Array {
  const lut = new Float32Array(size);
  for (let i = 0; i < size; i += 1) lut[i] = map(i / (size - 1));
  return lut;
}

/**
 * One table per colour channel: master levels, channel levels, master curve, channel curve.
 * Every stage is non-decreasing for a valid recipe, so the composition is too.
 */
export function bakeChannelLut(recipe: RetouchRecipe, channel: TableChannel, size = LUT_SIZE): Float32Array {
  const rgbCurve = makeCurve(recipe.curves.rgb);
  const channelCurve = makeCurve(recipe.curves[channel]);
  const master = recipe.levels.rgb;
  const own = recipe.levels[channel];
  return fillLut(size, (x) => channelCurve(rgbCurve(applyLevels(own, applyLevels(master, x)))));
}

export function bakeLumaLut(recipe: RetouchRecipe, size = LUT_SIZE): Float32Array {
  return fillLut(size, makeCurve(recipe.curves.luma));
}

/** Levels only, output range forced to 0..1, so exactly 0 or 1 marks a clipped input. */
export function bakeLevelsOnlyLut(recipe: RetouchRecipe, channel: TableChannel, size = LUT_SIZE): Float32Array {
  const strip = (levels: LevelsParams): LevelsParams => ({ ...levels, outBlack: 0, outWhite: 1 });
  const master = strip(recipe.levels.rgb);
  const own = strip(recipe.levels[channel]);
  return fillLut(size, (x) => applyLevels(own, applyLevels(master, x)));
}

/**
 * Texture layout for the shader: 2 rows by `size` columns of RGBA floats.
 * Row 0 = full tables (R, G, B in the colour channels, the luma curve in alpha), row 1 = levels only.
 */
export function bakeTableTexture(recipe: RetouchRecipe, size = LUT_SIZE): Float32Array {
  const data = new Float32Array(size * 2 * 4);
  const luma = bakeLumaLut(recipe, size);
  (["r", "g", "b"] as const).forEach((channel, c) => {
    const full = bakeChannelLut(recipe, channel, size);
    const levels = bakeLevelsOnlyLut(recipe, channel, size);
    for (let i = 0; i < size; i += 1) {
      data[i * 4 + c] = full[i];
      data[(size + i) * 4 + c] = levels[i];
    }
  });
  for (let i = 0; i < size; i += 1) data[i * 4 + 3] = luma[i];
  return data;
}

/** Exact (table-free) levels + curves for one channel; used by the pickers and the GPU comparison. */
export function applyChannelTables(recipe: RetouchRecipe, channel: TableChannel, x: number): number {
  const leveled = applyLevels(recipe.levels[channel], applyLevels(recipe.levels.rgb, x));
  return makeCurve(recipe.curves[channel])(makeCurve(recipe.curves.rgb)(leveled));
}

/** CPU reference for the whole shader, compared against the GPU readback during visual checks. */
export function referencePixel(srgb: Vec3, recipe: RetouchRecipe): Vec3 {
  const base = filterPixel(applyGradePixel(preLutPixel(srgb, recipe), recipe.grade ?? DEFAULT_GRADE), recipe.filter ?? DEFAULT_FILTER);
  const mapped: Vec3 = [
    applyChannelTables(recipe, "r", base[0]),
    applyChannelTables(recipe, "g", base[1]),
    applyChannelTables(recipe, "b", base[2]),
  ];
  const y1 = LUMA[0] * mapped[0] + LUMA[1] * mapped[1] + LUMA[2] * mapped[2];
  const y2 = makeCurve(recipe.curves.luma)(y1);
  if (y1 <= 1e-5) return [y2, y2, y2];
  const scale = y2 / y1;
  return [clamp01(mapped[0] * scale), clamp01(mapped[1] * scale), clamp01(mapped[2] * scale)];
}
