import type { DetectionResult } from "./detectTypes";
import type { RetouchRecipe } from "./recipe";
import { warpFieldKey } from "./semanticMask";
import { composeRecipeWarp, type composeWarp } from "./warpMap";

/** The backward displacement map composeWarp builds (null when nothing warps). */
export type WarpMap = NonNullable<ReturnType<typeof composeWarp>>;

/** Builds the warp map for one recipe and detection. The default is composeWarp; tests hand in a counting stand-in. */
export type WarpComputer = (recipe: RetouchRecipe, result: DetectionResult | null) => WarpMap | null;

/**
 * Top-level recipe fields that composeWarp (body, face, strokes, detection) provably never reads. Everything else in the
 * recipe goes into the memo key, so a field added later (per-face values, a selected face) is part of the key from the
 * day it exists. The safe failure of this list is a spurious recompute, never a stale preview.
 */
export const WARP_UNRELATED_RECIPE_KEYS: readonly string[] = ["version", "color", "levels", "curves", "grade", "locals", "filter", "skin"];

const detectionTokens = new WeakMap<object, number>();
let nextDetectionToken = 1;

/**
 * Detection results are frozen and shared with the detector cache, so an object that is still the same object has the
 * same landmarks and masks. The imageId alone would not do: a result that gains a kind is a new object under the same id.
 */
function detectionToken(result: DetectionResult | null): string {
  if (!result) return "none";
  let token = detectionTokens.get(result);
  if (token === undefined) {
    token = nextDetectionToken;
    nextDetectionToken += 1;
    detectionTokens.set(result, token);
  }
  return `${result.imageId}#${token}`;
}

/** JSON keeps NaN, Infinity and -Infinity all as null: spell them out so different non-finite values stay different keys. */
function spellNonFinite(_key: string, value: unknown): unknown {
  return typeof value === "number" && !Number.isFinite(value) ? `n:${value}` : value;
}

/** Structural key over the warp-relevant part of the recipe plus the identity of the detection result. */
export function warpInputKey(recipe: RetouchRecipe, result: DetectionResult | null): string {
  const relevant: Record<string, unknown> = {};
  for (const name of Object.keys(recipe)) {
    if (!WARP_UNRELATED_RECIPE_KEYS.includes(name)) relevant[name] = (recipe as unknown as Record<string, unknown>)[name];
  }
  return `${detectionToken(result)}|${JSON.stringify(relevant, spellNonFinite)}`;
}

export interface WarpCacheStats {
  /** Times the computer actually ran. */
  computes: number;
  /** Times resolve() answered from the remembered map. */
  hits: number;
}

/**
 * Remembers the last warp map by its input key. The remembered map is shared with every caller and must be treated as
 * read-only; it is replaced, never changed, when the inputs change.
 */
export class WarpCache {
  readonly stats: WarpCacheStats = { computes: 0, hits: 0 };
  private entry: { key: string; map: WarpMap | null } | null = null;
  private fieldKeyEntry: { map: WarpMap; key: string } | null = null;

  constructor(private readonly compute: WarpComputer = composeRecipeWarp) {}

  resolve(recipe: RetouchRecipe, result: DetectionResult | null): WarpMap | null {
    const key = warpInputKey(recipe, result);
    if (this.entry && this.entry.key === key) {
      this.stats.hits += 1;
      return this.entry.map;
    }
    const map = this.compute(recipe, result);
    this.stats.computes += 1;
    this.entry = { key, map };
    return map;
  }

  /** warpFieldKey for a map this cache handed out; hashed once per map. */
  fieldKey(map: WarpMap): string {
    if (this.fieldKeyEntry?.map !== map) this.fieldKeyEntry = { map, key: warpFieldKey(map) };
    return this.fieldKeyEntry.key;
  }

  clear(): void {
    this.entry = null;
    this.fieldKeyEntry = null;
  }
}
