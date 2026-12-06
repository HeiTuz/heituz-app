/** Skin and look settings of the retouch recipe. */
export type SkinScope = "face" | "all";

/** One stamped dot of the spot brush: centre as image fractions, radius as a fraction of the image width. */
export interface SkinSpot {
  x: number;
  y: number;
  r: number;
}

/** Sliders running 0..100. */
export const SKIN_UNIPOLAR_KEYS = [
  "smooth", "sharpness", "tone", "circles",
  "eyeBrightness", "irisBrightness", "whitesBrightness", "whitesCleanse", "eyeBags",
  "eyeWrinkle", "foreheadWrinkle", "glabellaWrinkle", "smileLine", "marionette", "lipWrinkle",
  "freckle", "acne", "mole", "shine", "radiance", "teethBrightness", "teethDesaturate", "lipMakeup",
] as const;
/** Sliders running -100..100. */
export const SKIN_BIPOLAR_KEYS = ["rosy", "texture"] as const;

export type SkinUnipolarKey = (typeof SKIN_UNIPOLAR_KEYS)[number];
export type SkinBipolarKey = (typeof SKIN_BIPOLAR_KEYS)[number];
export type SkinKey = SkinUnipolarKey | SkinBipolarKey;

/**
 * Every slider the skin engine really draws. The skin tab shows only these, so a key listed in the
 * recipe type but missing here never becomes a slider that does nothing.
 */
export const SKIN_SUPPORTED_KEYS: readonly SkinKey[] = [...SKIN_UNIPOLAR_KEYS, ...SKIN_BIPOLAR_KEYS];

export interface SkinAdjustment extends Record<SkinKey, number> {
  /** Index into DetectionResult.faces; always equal to recipe.selectedFace (selectFace in recipe.ts moves them together). */
  selected: number;
  scope: SkinScope;
  /** One entry per brush stroke so a stroke can be undone as a unit. */
  spots: SkinSpot[][];
}

export const DEFAULT_SKIN: SkinAdjustment = {
  selected: 0, scope: "face", spots: [],
  ...(Object.fromEntries(SKIN_SUPPORTED_KEYS.map((key) => [key, 0])) as Record<SkinKey, number>),
};

export function skinActive(skin: SkinAdjustment): boolean {
  return SKIN_SUPPORTED_KEYS.some((key) => skin[key] !== 0) || skin.spots.length > 0;
}

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function normalizeSpots(raw: unknown): SkinSpot[][] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((stroke) => {
    if (!Array.isArray(stroke)) return [];
    const points = stroke.flatMap((spot: Partial<SkinSpot> | null) => spot && typeof spot === "object"
      && Number.isFinite(spot.x) && Number.isFinite(spot.y) && Number.isFinite(spot.r)
      ? [{ x: finite(spot.x, 0, 0, 1), y: finite(spot.y, 0, 0, 1), r: finite(spot.r, 0.01, 0.002, 0.2) }] : []);
    return points.length ? [points] : [];
  });
}

/** The R6 recipe had eyes, blemish and teeth: each now feeds the new key(s) it was split into, unless the new key is present. */
const LEGACY: Record<string, readonly SkinKey[]> = {
  eyes: ["eyeBrightness"], blemish: ["acne", "freckle"], teeth: ["teethBrightness", "teethDesaturate"],
};

/** Reads a recipe saved before R6 (no skin), after R6 (old key names) or with damaged values; anything missing falls back to the default. */
export function normalizeSkin(raw: unknown): SkinAdjustment {
  if (!raw || typeof raw !== "object") return DEFAULT_SKIN;
  const input = raw as Record<string, unknown>;
  const out: SkinAdjustment = {
    ...DEFAULT_SKIN,
    selected: Math.round(finite(input.selected, 0, 0, 64)),
    scope: input.scope === "all" ? "all" : "face",
    spots: normalizeSpots(input.spots),
  };
  for (const key of SKIN_UNIPOLAR_KEYS) out[key] = finite(input[key], 0, 0, 100);
  for (const key of SKIN_BIPOLAR_KEYS) out[key] = finite(input[key], 0, -100, 100);
  for (const [legacy, targets] of Object.entries(LEGACY)) {
    for (const key of targets) if (input[key] === undefined) out[key] = finite(input[legacy], 0, 0, 100);
  }
  return out;
}
