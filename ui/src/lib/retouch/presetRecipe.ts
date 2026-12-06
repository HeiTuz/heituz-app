/**
 * What a preset keeps: slider-style values only. sanitizePresetRecipe is an allowlist, so brush strokes, skin spot marks,
 * detected body boundaries, the selected face index, landmarks and any image data can never enter or leave a preset,
 * whatever the object it reads from contains.
 */
import {
  DEFAULT_RECIPE, GAMMA_MAX, GAMMA_MIN, MIN_LEVEL_GAP, CURVE_CHANNELS, LEVELS_CHANNELS,
  type ColorParams, type CurveChannel, type CurvePoint, type LevelsChannel, type LevelsParams, type RetouchRecipe,
} from "./recipe";
import { normalizeFace, type FaceKey, type FaceValues } from "./faceKeys";
import { normalizeSkin, SKIN_SUPPORTED_KEYS, type SkinKey, type SkinScope } from "./skinRecipe";

export interface PresetRecipe {
  color: ColorParams;
  levels: Record<LevelsChannel, LevelsParams>;
  curves: Record<CurveChannel, CurvePoint[]>;
  body: { torso: number; legs: number; keepHeight: boolean };
  face: { values: FaceValues; right: Partial<FaceValues>; unlinked: FaceKey[] };
  skin: Record<SkinKey, number> & { scope: SkinScope };
}

const MAX_CURVE_POINTS = 32;
const LEGACY_LEGS_MIN = -0.15;
const BODY_MAX = 1;

type Bag = Record<string, unknown>;
const bag = (raw: unknown): Bag => (raw && typeof raw === "object" ? raw as Bag : {});
const num = (raw: unknown, fallback: number, min: number, max: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? Math.max(min, Math.min(max, raw)) : fallback;

function readColor(raw: unknown): ColorParams {
  const input = bag(raw);
  const base = DEFAULT_RECIPE.color;
  return {
    temperature: num(input.temperature, base.temperature, -100, 100), tint: num(input.tint, base.tint, -100, 100),
    exposure: num(input.exposure, base.exposure, -4, 4), contrast: num(input.contrast, base.contrast, -100, 100),
    brightness: num(input.brightness, base.brightness, -100, 100), saturation: num(input.saturation, base.saturation, -100, 100),
  };
}

export function readLevels(raw: unknown, fallback: LevelsParams): LevelsParams {
  const input = bag(raw);
  const levels = {
    inBlack: num(input.inBlack, fallback.inBlack, 0, 1), gamma: num(input.gamma, fallback.gamma, GAMMA_MIN, GAMMA_MAX),
    inWhite: num(input.inWhite, fallback.inWhite, 0, 1), outBlack: num(input.outBlack, fallback.outBlack, 0, 1),
    outWhite: num(input.outWhite, fallback.outWhite, 0, 1),
  };
  const spread = levels.inWhite - levels.inBlack >= MIN_LEVEL_GAP && levels.outWhite - levels.outBlack >= MIN_LEVEL_GAP;
  return spread ? levels : { ...fallback };
}

export function readCurve(raw: unknown, fallback: CurvePoint[]): CurvePoint[] {
  if (!Array.isArray(raw)) return fallback.map((point) => ({ ...point }));
  const points = raw.slice(0, MAX_CURVE_POINTS).flatMap((item) => {
    const point = bag(item);
    return typeof point.x === "number" && typeof point.y === "number" && Number.isFinite(point.x) && Number.isFinite(point.y)
      ? [{ x: num(point.x, 0, 0, 1), y: num(point.y, 0, 0, 1) }] : [];
  }).sort((a, b) => a.x - b.x);
  return points.length >= 2 ? points : fallback.map((point) => ({ ...point }));
}

function readSkin(raw: unknown): PresetRecipe["skin"] {
  const input = bag(raw);
  const picked: Bag = { scope: input.scope };
  for (const key of SKIN_SUPPORTED_KEYS) picked[key] = input[key];
  const skin = normalizeSkin(picked);
  const out = { scope: skin.scope } as PresetRecipe["skin"];
  for (const key of SKIN_SUPPORTED_KEYS) out[key] = skin[key];
  return out;
}

export function sanitizePresetRecipe(raw: unknown): PresetRecipe {
  const input = bag(raw);
  const levels = bag(input.levels);
  const curves = bag(input.curves);
  const body = bag(input.body);
  const faceIn = bag(input.face);
  const face = normalizeFace({ values: faceIn.values, right: faceIn.right, unlinked: faceIn.unlinked });
  return {
    color: readColor(input.color),
    levels: Object.fromEntries(LEVELS_CHANNELS.map((c) => [c, readLevels(levels[c], DEFAULT_RECIPE.levels[c])])) as PresetRecipe["levels"],
    curves: Object.fromEntries(CURVE_CHANNELS.map((c) => [c, readCurve(curves[c], DEFAULT_RECIPE.curves[c])])) as PresetRecipe["curves"],
    body: { torso: num(body.torso, 0, -1, BODY_MAX), legs: num(body.legs, 0, LEGACY_LEGS_MIN, BODY_MAX), keepHeight: body.keepHeight === true },
    face: { values: face.values, right: face.right, unlinked: face.unlinked },
    skin: readSkin(input.skin),
  };
}

/** The preset-owned part of a live recipe (a deep copy). */
export const extractPreset = (recipe: RetouchRecipe): PresetRecipe => sanitizePresetRecipe(recipe);

/** Replaces the preset-owned values. Brush strokes, spot marks, body boundaries and the selected face stay as they are. */
export function applyPreset(recipe: RetouchRecipe, preset: PresetRecipe): RetouchRecipe {
  const next = sanitizePresetRecipe(preset);
  const { scope, ...skinValues } = next.skin;
  return {
    ...recipe,
    color: next.color, levels: next.levels, curves: next.curves,
    body: { ...recipe.body, ...next.body },
    face: { ...recipe.face, ...next.face },
    skin: { ...recipe.skin, ...skinValues, scope },
  };
}

export const isPresetNeutral = (preset: PresetRecipe): boolean =>
  JSON.stringify(preset) === JSON.stringify(sanitizePresetRecipe(DEFAULT_RECIPE));

export interface PresetUndo {
  before: PresetRecipe;
  after: PresetRecipe;
  imageKey: string;
}

export function presetUndoAllowed(recipe: RetouchRecipe, undo: PresetUndo | null, imageKey: string, applying: boolean): boolean {
  return !applying && undo !== null && undo.imageKey === imageKey
    && JSON.stringify(extractPreset(recipe)) === JSON.stringify(undo.after);
}

export function restorePresetUndo(recipe: RetouchRecipe, undo: PresetUndo, imageKey: string): RetouchRecipe | null {
  if (!presetUndoAllowed(recipe, undo, imageKey, false)) return null;
  return applyPreset(recipe, undo.before);
}
