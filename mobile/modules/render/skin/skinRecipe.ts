/**
 * V3 피부 7키 슬라이더 상태(plan 8.2 V3). 정본 ui/src/lib/retouch/skinRecipe.ts가
 * 아는 키 가운데 이번 이식 범위는 smooth·texture·sharpness·shine·eyeBrightness·
 * whitesCleanse·lipMakeup 7개다. texture는 -100..100, 나머지는 0..100이다.
 * 나머지 키(주름 6개, tone·circles·눈·치아·잡티·브러시)는 이 모듈이 받지 않고,
 * 그 패스(주름 LINES 포함)는 각자의 골든과 함께 나중에 옮긴다.
 */

/** 정본 SKIN_UNIPOLAR_KEYS와 SKIN_BIPOLAR_KEYS의 전체 목록(이식 범위 판정용). */
export const SKIN_RECIPE_KEYS = [
  "smooth", "sharpness", "tone", "circles",
  "eyeBrightness", "irisBrightness", "whitesBrightness", "whitesCleanse", "eyeBags",
  "eyeWrinkle", "foreheadWrinkle", "glabellaWrinkle", "smileLine", "marionette", "lipWrinkle",
  "freckle", "acne", "mole", "shine", "radiance", "teethBrightness", "teethDesaturate", "lipMakeup",
  "rosy", "texture",
] as const;

export const SKIN_STAGE_KEYS = [
  "smooth", "texture", "sharpness", "shine", "eyeBrightness", "whitesCleanse", "lipMakeup",
] as const;

export type SkinStageKey = (typeof SKIN_STAGE_KEYS)[number];
export type SkinStageAdjustment = Record<SkinStageKey, number>;

export interface SkinUnsupportedKey {
  readonly key: string;
  readonly value: number;
}

/** 정본 skinTexturePipeline.ts의 skinTextureStrength: 음수는 약하게, 양수는 그대로. */
export function skinTextureStrength(value: number): number {
  return value < 0 ? -value * 0.0049 : value / 100;
}

function clampStageValue(key: SkinStageKey, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return key === "texture"
    ? Math.max(-100, Math.min(100, value))
    : Math.max(0, Math.min(100, value));
}

/** 레시피 조각을 7키 상태로 좁힌다. 범위 밖 0이 아닌 키는 unsupported로 보고한다. */
export function skinStageFromRecipe(
  raw: Record<string, unknown> | null | undefined,
): { stage: SkinStageAdjustment; unsupported: readonly SkinUnsupportedKey[] } {
  const stage = Object.fromEntries(SKIN_STAGE_KEYS.map((key) => [key, 0])) as SkinStageAdjustment;
  const unsupported: SkinUnsupportedKey[] = [];
  if (!raw || typeof raw !== "object") return { stage, unsupported };
  for (const key of SKIN_STAGE_KEYS) stage[key] = clampStageValue(key, raw[key]);
  for (const key of SKIN_RECIPE_KEYS) {
    if (SKIN_STAGE_KEYS.includes(key as SkinStageKey)) continue;
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value) && value !== 0) {
      unsupported.push({ key, value });
    }
  }
  if (Array.isArray(raw.spots) && raw.spots.length > 0) unsupported.push({ key: "spots", value: raw.spots.length });
  return { stage, unsupported };
}

export function normalizeSkinStage(raw: unknown): SkinStageAdjustment {
  const stage = Object.fromEntries(SKIN_STAGE_KEYS.map((key) => [key, 0])) as SkinStageAdjustment;
  if (!raw || typeof raw !== "object") return stage;
  const input = raw as Record<string, unknown>;
  for (const key of SKIN_STAGE_KEYS) stage[key] = clampStageValue(key, input[key]);
  return stage;
}

/** 정본 skinRecipe.ts의 skinActive에 해당하는 7키 판정. */
export function skinStageActive(stage: SkinStageAdjustment): boolean {
  return SKIN_STAGE_KEYS.some((key) => stage[key] !== 0);
}
