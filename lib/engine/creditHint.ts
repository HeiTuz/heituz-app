import type { CreditHints } from "../../shared/capability/creditHint.js";
import { loadDevelopmentPolicy, priceFromCost } from "../credits/developmentPolicy.js";
import { falCatalogCost, falPriceRequestFor } from "../credits/falPriceCatalog.js";
import type { RuntimeContext } from "../runtimeContext.js";

/**
 * The request a model row's price hint is asked for: what the form sends by default for one image (1:1 at 1K, medium quality,
 * no reference image, an empty prompt). Kept in one place so the hint and the form default move together.
 */
export const CREDIT_HINT_REQUEST = { size: "fal:1:1:1K", quality: "medium", inputImages: 0, promptChars: 0 } as const;

type HintRequest = { readonly size: string; readonly quality: string; readonly inputImages: number; readonly promptChars: number };

/**
 * What a price can depend on besides the model, which a row cannot know when it is listed: the size tier and the quality the user
 * picks later, a reference image they attach, and the length of the prompt they write. A price that moves with any of them is a start.
 */
const SIZE_TIERS = ["1K", "2K", "4K"] as const;
const QUALITIES = ["low", "medium", "high", "max"] as const;
const REFERENCE_VARIANT = { ...CREDIT_HINT_REQUEST, inputImages: 1 } as const;
const LONG_PROMPT_VARIANT = { ...CREDIT_HINT_REQUEST, promptChars: 4000 } as const;
const VARIANTS: readonly HintRequest[] = [
  ...SIZE_TIERS.flatMap((tier) => QUALITIES.map((quality) => ({ ...CREDIT_HINT_REQUEST, size: `fal:1:1:${tier}`, quality }))),
  REFERENCE_VARIANT, LONG_PROMPT_VARIANT,
];

export interface HintPrice { readonly amount: number; readonly exact: boolean }
type Priced = HintPrice;

/** The hint a default-request price and the prices of its variants make: the lowest price, firm only for an exact price no variant moves. */
export function hintOfPrices(base: Priced, others: readonly Priced[]): CreditHints[string] {
  const steady = base.exact && others.every((price) => price.amount === base.amount);
  return { amount: Math.min(base.amount, ...others.map((price) => price.amount)), basis: steady ? "firm" : "provisional" };
}

/** The credits one image of this request costs from the table and the policy a plan uses (`estimateStep`), or null where the table has no number. */
function priceOf(policy: ReturnType<typeof loadDevelopmentPolicy>, model: string, request: HintRequest): Priced | null {
  try {
    const cost = falCatalogCost(falPriceRequestFor({ model, ...request }));
    const amount = priceFromCost(policy, cost).chargeCredits;
    return Number.isFinite(amount) && amount > 0 ? { amount, exact: cost.basis === "exact" } : null;
  } catch {
    return null;
  }
}

/**
 * One-image credit price hints for fal models, from the same price table and policy a plan uses, with no network and no ledger
 * access (the policy file is read once for the whole list). A model the table cannot price at the default request (no cell,
 * unreadable policy) is left out, never 0. The layer decomposition takes an input image, so it has no one-image price here either.
 *
 * `firm` only where nothing the user picks later changes the price: a fixed price that is the same at every size and quality, with no
 * charge for a reference image or a long prompt. Any other model says `provisional` with the lowest price of the cells it has: a 2K,
 * a 4K or a reference-image run costs more than the row's figure, so the row says it is a start and never reads as the price.
 */
export function creditHintsFor(ctx: Pick<RuntimeContext, "config">, modelIds: Iterable<string>): CreditHints {
  const hints: Record<string, CreditHints[string]> = {};
  let policy: ReturnType<typeof loadDevelopmentPolicy>;
  try { policy = loadDevelopmentPolicy(ctx.config.storage.configDir); } catch { return hints; }
  for (const model of modelIds) {
    const base = priceOf(policy, model, CREDIT_HINT_REQUEST);
    if (!base) continue;
    const others = VARIANTS.map((request) => priceOf(policy, model, request)).filter((price): price is Priced => price !== null);
    hints[model] = hintOfPrices(base, others);
  }
  return hints;
}
