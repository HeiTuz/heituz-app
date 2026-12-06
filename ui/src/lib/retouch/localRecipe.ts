import { createLocalMask, normalizeLocalMask, semanticHasData, type LocalMask, type LocalMaskKind, type SemanticPresence, type SemanticTarget } from "./localMask";
import { normalizeGrade, isGradingNeutral, isHslNeutral, SELECTIVE_CHANNELS, type GradeParams } from "./gradeRecipe";
import { semanticDigest, type SemanticSource } from "./semanticMask";
import { DEFAULT_RECIPE, isLevelsNeutral, isCurveNeutral, LEVELS_CHANNELS, CURVE_CHANNELS, type LevelsChannel, type LevelsParams, type CurveChannel, type CurvePoint } from "./recipe";
import { readLevels, readCurve } from "./presetRecipe";

export interface LocalEffects {
  exposure: number;
  contrast: number;
  brightness: number;
  saturation: number;
  temperature: number;
  tint: number;
}

export interface LocalAdjustment {
  id: string;
  mask: LocalMask;
  strength: number;
  effects: LocalEffects;
  selective?: GradeParams["selective"];
  hsl?: GradeParams["hsl"];
  grading?: GradeParams["grading"];
  levels?: Record<LevelsChannel, LevelsParams>;
  curves?: Record<CurveChannel, CurvePoint[]>;
}

export const DEFAULT_LOCAL_EFFECTS: LocalEffects = { exposure: 0, contrast: 0, brightness: 0, saturation: 0, temperature: 0, tint: 0 };
export const LOCAL_EFFECT_KEYS = ["exposure", "contrast", "brightness", "saturation", "temperature", "tint"] as const;

export interface SemanticInit { target?: SemanticTarget; data?: string; presence?: SemanticPresence }

export function createLocalAdjustment(kind: LocalMaskKind, id: string, semantic?: SemanticInit): LocalAdjustment {
  if (kind === "semantic") {
    const base = createLocalMask("semantic") as Extract<LocalMask, { type: "semantic" }>;
    base.target = semantic?.target ?? "person";
    if (semantic?.data) {
      base.data = semantic.data;
      base.digest = semanticDigest(semantic.data);
    }
    base.presence = semantic?.presence ?? "person";
    return { id, mask: base, strength: 100, effects: { ...DEFAULT_LOCAL_EFFECTS } };
  }
  return { id, mask: createLocalMask(kind), strength: 100, effects: { ...DEFAULT_LOCAL_EFFECTS } };
}

export function localActive(local: LocalAdjustment): boolean {
  const currentLevels = local.levels;
  const currentCurves = local.curves;
  const levelAdjusted = currentLevels !== undefined && LEVELS_CHANNELS.some((channel) => !isLevelsNeutral(currentLevels[channel]));
  const curveAdjusted = currentCurves !== undefined && CURVE_CHANNELS.some((channel) => !isCurveNeutral(currentCurves[channel]));
  const adjusted = LOCAL_EFFECT_KEYS.some((key) => local.effects[key] !== 0)
    || levelAdjusted || curveAdjusted
    || (local.hsl !== undefined && !isHslNeutral({ hsl: local.hsl }))
    || (local.grading !== undefined && (!isGradingNeutral({ grading: local.grading }) || local.grading.balance !== 0))
    || (local.selective !== undefined && SELECTIVE_CHANNELS.some((channel) => {
      const value = local.selective!.channels[channel];
      return value.c !== 0 || value.m !== 0 || value.y !== 0 || value.k !== 0;
    }));
  return local.strength > 0 && adjusted
    && (local.mask.type === "semantic" ? semanticHasData(local.mask.data) && (local.mask.presence !== "none" || (local.mask.target === "background") !== local.mask.invert)
      : local.mask.type !== "brush" || local.mask.invert || local.mask.strokes.length > 0);
}

export function normalizeLocals(raw: unknown): LocalAdjustment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown, index) => {
    if (!entry || typeof entry !== "object" || !("mask" in entry)) return [];
    const mask = normalizeLocalMask(entry.mask);
    if (!mask) return [];
    const effects = { ...DEFAULT_LOCAL_EFFECTS };
    const source = "effects" in entry && entry.effects && typeof entry.effects === "object" ? entry.effects : {};
    for (const key of LOCAL_EFFECT_KEYS) {
      const value = Reflect.get(source, key);
      if (typeof value === "number" && Number.isFinite(value)) {
        const limit = key === "exposure" ? 4 : 100;
        effects[key] = Math.max(-limit, Math.min(limit, value));
      }
    }
    const amount = "strength" in entry ? entry.strength : 100;
    const strength = typeof amount === "number" && Number.isFinite(amount) ? Math.max(0, Math.min(100, amount)) : 100;
    const id = "id" in entry && typeof entry.id === "string" ? entry.id : `local-${index}`;
    const levelSource = "levels" in entry && entry.levels && typeof entry.levels === "object" ? entry.levels : {};
    const levels: Record<LevelsChannel, LevelsParams> | undefined = Object.hasOwn(entry, "levels") ? {
      rgb: readLevels(Reflect.get(levelSource, "rgb"), DEFAULT_RECIPE.levels.rgb),
      r: readLevels(Reflect.get(levelSource, "r"), DEFAULT_RECIPE.levels.r),
      g: readLevels(Reflect.get(levelSource, "g"), DEFAULT_RECIPE.levels.g),
      b: readLevels(Reflect.get(levelSource, "b"), DEFAULT_RECIPE.levels.b),
    } : undefined;
    const curveSource = "curves" in entry && entry.curves && typeof entry.curves === "object" ? entry.curves : {};
    const curves: Record<CurveChannel, CurvePoint[]> | undefined = Object.hasOwn(entry, "curves") ? {
      rgb: readCurve(Reflect.get(curveSource, "rgb"), DEFAULT_RECIPE.curves.rgb),
      luma: readCurve(Reflect.get(curveSource, "luma"), DEFAULT_RECIPE.curves.luma),
      r: readCurve(Reflect.get(curveSource, "r"), DEFAULT_RECIPE.curves.r),
      g: readCurve(Reflect.get(curveSource, "g"), DEFAULT_RECIPE.curves.g),
      b: readCurve(Reflect.get(curveSource, "b"), DEFAULT_RECIPE.curves.b),
    } : undefined;
    return [{ id, mask, effects, strength,
      ...(Object.hasOwn(entry, "selective") ? { selective: normalizeGrade({ selective: Reflect.get(entry, "selective") }).selective } : {}),
      ...(Object.hasOwn(entry, "hsl") ? { hsl: normalizeGrade({ hsl: Reflect.get(entry, "hsl") }).hsl } : {}),
      ...(Object.hasOwn(entry, "grading") ? { grading: normalizeGrade({ grading: Reflect.get(entry, "grading") }).grading } : {}),
      ...(levels ? { levels } : {}),
      ...(curves ? { curves } : {}) }];
  });
}

export type SemanticApplyBlock = "loading" | "failed" | "missing" | null;

export function semanticApplyBlock(locals: readonly LocalAdjustment[], source: SemanticSource): SemanticApplyBlock {
  if (!locals.some((local) => local.mask.type === "semantic" && !semanticHasData(local.mask.data))) return null;
  if (source.status === "loading") return "loading";
  if (source.status === "unsupported" || source.status === "failed") return "failed";
  return "missing";
}
