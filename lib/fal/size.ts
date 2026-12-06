/**
 * The size of a fal-lane request: `fal:<ratio>:<tier>`. The picker offers a ratio and a tier and promises no pixels
 * (the lane's output size is `ratio-only`); Seedream gets it as a concrete {width, height}.
 */

export const FAL_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9"] as const;
export const FAL_TIERS = ["1K", "2K", "4K"] as const;
export const FAL_SEEDREAM_RATIOS = [...FAL_RATIOS, "4:1", "1:4", "8:1", "1:8", "16:1", "1:16"] as const;
export type FalRatio = (typeof FAL_RATIOS | typeof FAL_SEEDREAM_RATIOS)[number];
/** 1.5K is a Seedream 5.5 tier only (the same price band as 1K); the shared FAL_TIERS do not have it. */
export const FAL_SEEDREAM55_TIERS = ["1K", "1.5K", "2K"] as const;
export type FalTier = typeof FAL_TIERS[number] | "1.5K";
export type FalSize = `fal:${FalRatio}:${FalTier}`;

/** The pixel area a tier aims at: 1K is 1024 squared, 1.5K is 1536 squared, 2K is 2048 squared. Seedream takes no 4K; it is only a stored size's tier. */
const TIER_AREA: Readonly<Record<FalTier, number>> = { "1K": 1024 * 1024, "1.5K": 1536 * 1536, "2K": 2048 * 2048, "4K": 8_294_400 };

const LEGACY: Readonly<Record<string, FalTier>> = { "1024x1024": "1K", "2048x2048": "2K", "4096x4096": "4K" };

export function falSizeValue(ratio: FalRatio, tier: FalTier): FalSize {
  return `fal:${ratio}:${tier}`;
}

export interface FalSizeParts { readonly ratio: string; readonly tier: FalTier }

/** A ratio term: up to four integer digits and up to two decimals, no leading or trailing zeros (19.5, not 19.50). */
const NUMBER = /[1-9]\d{0,3}(?:\.\d?[1-9])?/;
const SIZE = new RegExp(`^fal:(${NUMBER.source}:${NUMBER.source}):(1K|1\\.5K|2K|4K)$`);

/** Reads `fal:<w>:<h>:<tier>` (w, h positive integers or decimals, e.g. 19.5), or the square pixel sizes older callers
 * send (1024x1024 ... = the 1:1 ratio of that tier). The ratio string comes back as written; no model rules apply. */
export function readFalSize(size: unknown): FalSizeParts | null {
  if (typeof size !== "string") return null;
  if (Object.hasOwn(LEGACY, size)) return { ratio: "1:1", tier: LEGACY[size]! };
  const match = SIZE.exec(size);
  return match ? { ratio: match[1]!, tier: match[2] as FalTier } : null;
}

export interface FalSizeRule { readonly ratios: readonly string[]; readonly tiers: readonly FalTier[] }

/** The lane's one model. The ratio list is wider than the KIE table on purpose: a stored size outside it reaches kieTableProblem and is refused there, not dropped. */
export const FAL_SIZE_RULES: Readonly<Record<string, FalSizeRule>> = {
  "seedream-5-5": { ratios: FAL_SEEDREAM_RATIOS, tiers: FAL_SEEDREAM55_TIERS },
};

export function falSizeRule(model: string): FalSizeRule | null {
  return Object.hasOwn(FAL_SIZE_RULES, model) ? FAL_SIZE_RULES[model]! : null;
}

export function falSizeAllowed(model: string, parts: FalSizeParts): boolean {
  const rule = falSizeRule(model);
  return rule !== null && (rule.ratios as readonly string[]).includes(parts.ratio) && rule.tiers.includes(parts.tier);
}

/** Parses and checks against the model's own table; the server filter, UI filter, provider validation, estimate and payload
 * all go through this one function. */
export function falSizeForModel(model: string, size: unknown): FalSizeParts | null {
  const parts = readFalSize(size);
  return parts && falSizeAllowed(model, parts) ? parts : null;
}

/** 표시·복원은 형식만 본다(지운 모델의 저장 크기도 읽힌다). 실행·견적은 falSizeForModel로 별도 검사한다. */
export function parseFalSize(size: unknown): { ratio: FalRatio; tier: FalTier } | null {
  const parts = readFalSize(size);
  return parts ? { ratio: parts.ratio as FalRatio, tier: parts.tier } : null;
}

export function isFalSize(value: unknown): value is FalSize {
  return typeof value === "string" && value.startsWith("fal:") && parseFalSize(value) !== null;
}

/** The ratio string as a number (w / h), refused unless it is a finite ratio inside [1 / maxAspect, maxAspect]. */
function ratioNumber(ratio: string, maxAspect: number, model: string): number {
  const [w, h] = ratio.split(":").map(Number) as [number, number];
  const aspect = w / h;
  if (!Number.isFinite(aspect) || !(aspect >= 1 / maxAspect && aspect <= maxAspect)) {
    throw new RangeError(`The aspect ratio ${ratio} is outside ${model}'s 1:${maxAspect} to ${maxAspect}:1 range`);
  }
  return aspect;
}

const round16 = (value: number): number => Math.round(value / FAL_SEEDREAM_LIMITS.multipleOf) * FAL_SEEDREAM_LIMITS.multipleOf;

export type FalTierUpTo2K = Exclude<FalTier, "4K">;

/** Seedream: {width, height}, total pixels 1,048,576 to 4,194,304, long edge / short edge <= 16. */
export const FAL_SEEDREAM_LIMITS = { multipleOf: 16, minPixels: 1024 * 1024, maxPixels: 2048 * 2048, maxAspect: 16 } as const;

/** Seedream 5.5's lower price band ends here (fal: $0.03 up to and including 2,610,000 pixels); the 1.5K tier stays inside it at every ratio. */
export const FAL_SEEDREAM55_LOW_BAND_MAX_PIXELS = 2_610_000;

/** The {width, height} Seedream is asked for: the tier's area at the ratio, snapped to multiples of 16 inside its pixel range. */
export function seedreamImageSize(ratio: string, tier: FalTierUpTo2K): { width: number; height: number } {
  const aspect = ratioNumber(ratio, FAL_SEEDREAM_LIMITS.maxAspect, "Seedream");
  const area = TIER_AREA[tier];
  const maxPixels = tier === "1.5K" ? FAL_SEEDREAM55_LOW_BAND_MAX_PIXELS : FAL_SEEDREAM_LIMITS.maxPixels;
  const step = FAL_SEEDREAM_LIMITS.multipleOf;
  let width = round16(Math.sqrt(area * aspect));
  let height = round16(width / aspect);
  while (width * height > maxPixels) {
    width -= step;
    height = round16(width / aspect);
  }
  while (width * height < FAL_SEEDREAM_LIMITS.minPixels) {
    width += step;
    height = round16(width / aspect);
  }
  return { width, height };
}
