import type { PinnedLane, StepEstimate, EstimateSummary } from "../../shared/index.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { developmentPrice, loadDevelopmentPolicy, priceFromCost } from "../credits/developmentPolicy.js";
import { KIE_COST_CATALOG } from "../credits/kieCostCatalog.js";
import { falCatalogCost, falPriceRequestFor, falPriceVersion } from "../credits/falPriceCatalog.js";
import { falSizeForModel } from "../fal/size.js";
import { parseKieSize } from "../kie/options.js";
import { cloudFalAvailable } from "../productBoundary.js";

/**
 * What a step will cost, as far as this engine can honestly say.
 *
 *  - A subscription lane (the user's own account) costs one image each. That is a count, not money.
 *  - A credits lane (KIE, fal) is priced from the development price table of that lane: the credits the user would be charged.
 *    The table stands in for the server quote that P6 brings; the `source` says so.
 *  - Any other lane has no price source here. The estimate is then `unavailable`: an amount of null, never 0,
 *    so that nothing downstream mistakes "unknown" for "free".
 */

const UNAVAILABLE = (source: string): StepEstimate => ({ unit: null, amount: null, source });

function kieCreditEstimate(ctx: Pick<RuntimeContext, "config">, model: string, size: string, inputImages: number): StepEstimate {
  const row = KIE_COST_CATALOG.find((entry) => entry.providerModelId === model && entry.kind === "image");
  const options = parseKieSize(size);
  if (!row?.executable || !options) return UNAVAILABLE("unavailable:no-price-for-model-or-size");
  // The KIE text-to-image models take no input image, so a request that carries one has no price here.
  if (inputImages > 0) return UNAVAILABLE("unavailable:no-price-for-input-images");
  try {
    const policy = loadDevelopmentPolicy(ctx.config.storage.configDir);
    const price = developmentPrice(policy, { modelId: row.id, resolution: options.resolution });
    return { unit: "credits", amount: price.chargeCredits, source: `development-policy:${policy.version}` };
  } catch {
    return UNAVAILABLE("unavailable:price-policy-unreadable");
  }
}

/** fal's cost per image from its table, turned into credits by the same policy. A cell the table does not have is "no estimate". */
function falCreditEstimate(ctx: Pick<RuntimeContext, "config" | "cloudSession" | "cloudPort">, request: StepEstimateRequest): StepEstimate {
  const size = falSizeForModel(request.model, request.size);
  if (!size) return UNAVAILABLE("unavailable:no-price-for-model-or-size");
  try {
    const cost = falCatalogCost(falPriceRequestFor(request));
    const policy = loadDevelopmentPolicy(ctx.config.storage.configDir);
    const price = priceFromCost(policy, cost);
    // Through the cloud the server prices the request by its own policy; the cloud port refuses a quote above this amount (lib/fal/cloudPort.ts), so it is a limit, not the price.
    const basis = cost.basis === "exact" && cloudFalAvailable(ctx) ? "upper-bound" : cost.basis;
    return { unit: "credits", amount: price.chargeCredits, source: `fal-price:${falPriceVersion(policy.config, request.model)}`, basis };
  } catch (error) {
    return UNAVAILABLE((error as Error).message === "CREDIT_PRICING_UNAVAILABLE" ? "unavailable:no-price-for-model-size-or-quality" : "unavailable:price-policy-unreadable");
  }
}

/** What a price depends on. `quality` and `inputImages` matter to a lane that bills by tokens. */
export interface StepEstimateRequest {
  readonly model: string;
  readonly size: string;
  readonly quality?: string | undefined;
  readonly promptChars?: number | undefined;
  /** Images the request carries (the edit source and the references that are sent). */
  readonly inputImages?: number | undefined;
}

export function estimateStep(
  ctx: Pick<RuntimeContext, "config" | "cloudSession" | "cloudPort">, lane: Pick<PinnedLane, "billing"> & { readonly provider?: string }, request: StepEstimateRequest,
): StepEstimate {
  if (lane.billing === "subscription") return { unit: "images", amount: 1, source: "subscription-image-count" };
  if (lane.billing === "credits") return lane.provider === "fal" ? falCreditEstimate(ctx, request) : kieCreditEstimate(ctx, request.model, request.size, request.inputImages ?? 0);
  return UNAVAILABLE("unavailable:no-price-source-for-lane");
}

/** The plan's estimate: sums per unit over the steps that will be submitted, and how many of them have no number. */
export function summarizeEstimates(estimates: readonly StepEstimate[]): EstimateSummary {
  const byUnit: Record<string, number> = {};
  let unavailableSteps = 0;
  let provisionalSteps = 0;
  for (const estimate of estimates) {
    if (estimate.unit === null || estimate.amount === null) { unavailableSteps += 1; continue; }
    if (estimate.basis === "provisional") provisionalSteps += 1;
    byUnit[estimate.unit] = (byUnit[estimate.unit] ?? 0) + estimate.amount;
  }
  const spend = Object.entries(byUnit).filter(([unit]) => unit !== "text").reduce((sum, [, value]) => sum + value, 0);
  return { byUnit, spend, unavailableSteps, ...(provisionalSteps > 0 ? { provisionalSteps } : {}) };
}

export interface SpendCapViolation {
  readonly code: "SPEND_CAP_EXCEEDED" | "SPEND_ESTIMATE_UNAVAILABLE" | "CREDIT_ESTIMATE_UNAVAILABLE";
  readonly message: string;
}

/**
 * A step on a credits lane that cannot be priced is refused at planning, with or without a spend cap. A cap is only one way to
 * lose money without a number; the user is told before anything is sent that the lane has no price for this request.
 */
export function checkCreditEstimate(lane: Pick<PinnedLane, "billing">, estimate: StepEstimate): SpendCapViolation | null {
  if (lane.billing !== "credits" || estimate.amount !== null) return null;
  return { code: "CREDIT_ESTIMATE_UNAVAILABLE", message: `This request has no credit price (${estimate.source}), so it is not sent` };
}

/**
 * A cap on a plan that includes a step with no estimate, or only a provisional one, cannot be checked, and a number that
 * cannot be checked is refused rather than assumed to fit.
 */
export function checkSpendCap(cap: number | null, summary: EstimateSummary): SpendCapViolation | null {
  if (cap === null) return null;
  if (summary.unavailableSteps > 0) {
    return { code: "SPEND_ESTIMATE_UNAVAILABLE",
      message: `${summary.unavailableSteps} step(s) of this run have no price estimate, so the spend cap cannot be checked` };
  }
  if (summary.provisionalSteps) {
    return { code: "SPEND_ESTIMATE_UNAVAILABLE",
      message: `${summary.provisionalSteps} step(s) of this run have only a provisional price (the provider's example; a long prompt can cost more), so the spend cap cannot be checked` };
  }
  if (summary.spend > cap) {
    return { code: "SPEND_CAP_EXCEEDED", message: `The run would spend ${summary.spend}, over the cap of ${cap}` };
  }
  return null;
}

/** The estimate's contribution to a running total, for the check made just before each submission. */
export function cumulativeSpend(spent: number, estimate: StepEstimate): number | null {
  return estimate.amount === null || estimate.basis === "provisional" ? null : spent + estimate.amount;
}
