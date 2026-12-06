/**
 * R8 color grade recipe: plain JSON params and their
 * normalisation. Pure data, no math. Every stage is the identity at its default.
 * Pipeline order: HSL -> grading -> selective -> calibration -> toning (see grade3d.ts).
 */

export const HSL_BANDS = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"] as const;
export type HslBand = (typeof HSL_BANDS)[number];
/** Band centres in degrees (hue circle, red = 0). */
export const HSL_BAND_CENTERS: Record<HslBand, number> = {
  red: 0,
  orange: 30,
  yellow: 60,
  green: 120,
  aqua: 180,
  blue: 240,
  purple: 270,
  magenta: 300,
};
export type HslAdjust = { hue: number; sat: number; lum: number }; // each -100..100

export const GRADE_ZONES = ["global", "shadows", "midtones", "highlights"] as const;
export type GradeZone = (typeof GRADE_ZONES)[number];
/** hue 0..360 degrees, sat 0..100, luma -100..100. sat 0 and luma 0 = no effect (hue is then irrelevant). */
export type ZoneGrade = { hue: number; sat: number; luma: number };

/** The nine selective-color channels, in UI order. */
export const SELECTIVE_CHANNELS = ["red", "yellow", "green", "cyan", "blue", "magenta", "white", "neutrals", "black"] as const;
export type SelectiveChannel = (typeof SELECTIVE_CHANNELS)[number];
/**
 * Evaluation order of the version 1 stage: the original seven channels in their original order,
 * then the two later additions. Fixed so saved version 1 recipes keep summing in the same order.
 */
export const SELECTIVE_V1_ORDER: readonly SelectiveChannel[] = ["red", "cyan", "green", "magenta", "blue", "black", "neutrals", "yellow", "white"];
export type CmykAdjust = { c: number; m: number; y: number; k: number }; // each -100..100
export type SelectiveMode = "relative" | "absolute";
/** 1 = original sRGB calculation (recipes saved before the field existed); 2 = Adobe RGB working space, nine channels. */
export type SelectiveVersion = 1 | 2;

export const CALIBRATION_PRIMARIES = ["red", "green", "blue"] as const;
export type CalibrationPrimary = (typeof CALIBRATION_PRIMARIES)[number];
export type CalibrationAdjust = { hue: number; sat: number }; // each -100..100

export type GradeParams = {
  hsl: Record<HslBand, HslAdjust>;
  grading: Record<GradeZone, ZoneGrade> & {
    /** -100..100: moves the shadow/highlight zone boundaries (positive = brighter boundaries). */
    balance: number;
    /** 0..100: softness of the zone transitions. */
    blending: number;
  };
  selective: { version: SelectiveVersion; mode: SelectiveMode; channels: Record<SelectiveChannel, CmykAdjust> };
  calibration: Record<CalibrationPrimary, CalibrationAdjust>;
  toning: {
    split: { highlightHue: number; highlightSat: number; shadowHue: number; shadowSat: number; balance: number };
    /** amount 0..100 = lerp(original, monochrome); sat 0..100 chooses how strongly hue colors it. */
    mono: { amount: number; hue: number; sat: number };
    bleach: { amount: number }; // 0..100
  };
};

const rec = <K extends string, V>(keys: readonly K[], make: () => V): Record<K, V> =>
  Object.fromEntries(keys.map((k) => [k, make()])) as Record<K, V>;

export function makeDefaultGrade(): GradeParams {
  return {
    hsl: rec(HSL_BANDS, () => ({ hue: 0, sat: 0, lum: 0 })),
    grading: { ...rec(GRADE_ZONES, () => ({ hue: 0, sat: 0, luma: 0 })), balance: 0, blending: 50 },
    selective: { version: 2, mode: "relative", channels: rec(SELECTIVE_CHANNELS, () => ({ c: 0, m: 0, y: 0, k: 0 })) },
    calibration: rec(CALIBRATION_PRIMARIES, () => ({ hue: 0, sat: 0 })),
    toning: {
      split: { highlightHue: 0, highlightSat: 0, shadowHue: 0, shadowSat: 0, balance: 0 },
      mono: { amount: 0, hue: 0, sat: 50 },
      bleach: { amount: 0 },
    },
  };
}

export const DEFAULT_GRADE: GradeParams = makeDefaultGrade();

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
const sub = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});

/** Fills missing/invalid fields from the defaults and clamps ranges; accepts any JSON (old recipes, null). */
export function normalizeGrade(input: unknown): GradeParams {
  const d = makeDefaultGrade();
  const src = sub(input);
  const hsl = sub(src.hsl);
  for (const b of HSL_BANDS) {
    const s = sub(hsl[b]);
    d.hsl[b] = { hue: num(s.hue, -100, 100, 0), sat: num(s.sat, -100, 100, 0), lum: num(s.lum, -100, 100, 0) };
  }
  const gr = sub(src.grading);
  for (const z of GRADE_ZONES) {
    const s = sub(gr[z]);
    d.grading[z] = { hue: num(s.hue, 0, 360, 0), sat: num(s.sat, 0, 100, 0), luma: num(s.luma, -100, 100, 0) };
  }
  d.grading.balance = num(gr.balance, -100, 100, 0);
  d.grading.blending = num(gr.blending, 0, 100, 50);
  const sel = sub(src.selective);
  // A stored selective object without version 2 comes from before the field existed: keep the original calculation.
  d.selective.version = isObj(src.selective) && sel.version !== 2 ? 1 : 2;
  d.selective.mode = sel.mode === "absolute" ? "absolute" : "relative";
  const ch = sub(sel.channels);
  for (const c of SELECTIVE_CHANNELS) {
    const s = sub(ch[c]);
    d.selective.channels[c] = { c: num(s.c, -100, 100, 0), m: num(s.m, -100, 100, 0), y: num(s.y, -100, 100, 0), k: num(s.k, -100, 100, 0) };
  }
  const cal = sub(src.calibration);
  for (const p of CALIBRATION_PRIMARIES) {
    const s = sub(cal[p]);
    d.calibration[p] = { hue: num(s.hue, -100, 100, 0), sat: num(s.sat, -100, 100, 0) };
  }
  const tn = sub(src.toning);
  const sp = sub(tn.split);
  d.toning.split = {
    highlightHue: num(sp.highlightHue, 0, 360, 0),
    highlightSat: num(sp.highlightSat, 0, 100, 0),
    shadowHue: num(sp.shadowHue, 0, 360, 0),
    shadowSat: num(sp.shadowSat, 0, 100, 0),
    balance: num(sp.balance, -100, 100, 0),
  };
  const mo = sub(tn.mono);
  d.toning.mono = { amount: num(mo.amount, 0, 100, 0), hue: num(mo.hue, 0, 360, 0), sat: num(mo.sat, 0, 100, 50) };
  d.toning.bleach = { amount: num(sub(tn.bleach).amount, 0, 100, 0) };
  return d;
}

export const isHslNeutral = (g: Pick<GradeParams, "hsl">): boolean => HSL_BANDS.every((b) => !g.hsl[b].hue && !g.hsl[b].sat && !g.hsl[b].lum);
export const isGradingNeutral = (g: Pick<GradeParams, "grading">): boolean => GRADE_ZONES.every((z) => !g.grading[z].sat && !g.grading[z].luma);
export const isSelectiveNeutral = (g: GradeParams): boolean =>
  SELECTIVE_CHANNELS.every((c) => {
    const a = g.selective.channels[c];
    return !a.c && !a.m && !a.y && !a.k;
  });
export const isCalibrationNeutral = (g: GradeParams): boolean => CALIBRATION_PRIMARIES.every((p) => !g.calibration[p].hue && !g.calibration[p].sat);
export const isToningNeutral = (g: GradeParams): boolean =>
  !g.toning.split.highlightSat && !g.toning.split.shadowSat && !g.toning.mono.amount && !g.toning.bleach.amount;

/** True when every stage is the identity (a recipe without grade changes). */
export const isGradeNeutral = (g: GradeParams): boolean =>
  isHslNeutral(g) && isGradingNeutral(g) && isSelectiveNeutral(g) && isCalibrationNeutral(g) && isToningNeutral(g);
