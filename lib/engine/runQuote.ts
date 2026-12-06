import { randomUUID } from "node:crypto";
import type { StepEstimate } from "../../shared/index.js";
import { RunSubmissionSchema } from "../../shared/index.js";
import type { BillingKind } from "../../shared/capability/schema.js";
import type { RunQuote, RunQuoteRequest } from "../../shared/run/quote.js";
import type { RuntimeContext } from "../runtimeContext.js";
import type { RunCore } from "./core.js";
import type { Rejection } from "./nodeStepPrepare.js";
import { planRun, type PlannedRun } from "./runPlanner.js";

/**
 * A price for a form run, read-only. It plans the run exactly as `dryRun` does (the same `planRun`, so the same prices) and keeps only the
 * price. What a dry run does beyond planning is left out on purpose, because each of them either writes, waits or leaves the machine:
 *
 *  - no ledger lookup by request id and no hold check: a quote is asked while the same run is in flight or in doubt, and must still answer;
 *  - no account probe (`runAccountReadiness` would call the provider's account endpoint);
 *  - no commit, no spend cap and no expected plan hash: nothing here can start, confirm or limit a run.
 *
 * Only a template submission is built, so `planRun` never reaches its graph path (which settles the owners of a saved node: a write).
 */

/** The prompt an empty form is priced with: a quote is asked before the person has typed anything. Short, so a token-priced model is not overstated. */
const STAND_IN_PROMPT = "quote";

const CREDIT_PRICE_REFUSALS = new Set(["CREDIT_ESTIMATE_UNAVAILABLE", "SPEND_ESTIMATE_UNAVAILABLE"]);

export type QuoteResult =
  | { readonly ok: true; readonly quote: RunQuote }
  | { readonly ok: false; readonly rejection: Rejection };

/** The bindings with a prompt that can be planned: an empty or missing one is replaced by the stand-in. */
function bindingsWithPrompt(bindings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const prompt = bindings.prompt;
  return { ...bindings, prompt: typeof prompt === "string" && prompt.trim() !== "" ? prompt : STAND_IN_PROMPT };
}

function isCredits(estimate: StepEstimate): estimate is StepEstimate & { amount: number } {
  return estimate.unit === "credits" && estimate.amount !== null;
}

/** The price of a plan: credits over the steps that would be sent, the weakest basis among them, and the billing of the lane that charges. */
export function quoteOf(planned: PlannedRun): RunQuote {
  const sent = planned.steps.filter((step) => step.planStep.disposition === "run");
  const priced = sent.filter((step) => isCredits(step.planStep.estimate));
  const unavailable = sent.some((step) => step.planStep.estimate.unit === null && step.planStep.estimate.amount === null);
  const bases = priced.map((step) => step.planStep.estimate.basis ?? "exact");
  const basis: RunQuote["basis"] = bases.includes("provisional") ? "provisional" : bases.includes("upper-bound") ? "upper-bound" : "exact";
  const lanes = (sent.length > 0 ? sent : planned.steps).map((step) => step.planStep.lane.billing);
  const billing: BillingKind = priced.length > 0 ? "credits" : lanes.every((kind) => kind === "subscription") ? "subscription" : lanes.includes("credits") ? "credits" : "dev";
  const credits = priced.length === 0 || unavailable ? null : priced.reduce((sum, step) => sum + (step.planStep.estimate.amount ?? 0), 0);
  return { credits, basis, billing, unavailable };
}

export async function quoteRun(ctx: RuntimeContext, core: RunCore, request: RunQuoteRequest): Promise<QuoteResult> {
  const { template, settings, nodeInputs, requestId } = request;
  // Parsed again by the run's own schema, so a template is read exactly as a run reads it. The ignored fields were dropped by the quote schema.
  const submission = RunSubmissionSchema.parse({
    template: { ...template, bindings: bindingsWithPrompt(template.bindings) },
    requestId: requestId ?? `quote-${randomUUID()}`,
    ...(settings ? { settings } : {}), ...(nodeInputs ? { nodeInputs } : {}),
  });
  const planning = await planRun({ ctx, core, submission });
  if (planning.ok === false) {
    const code = (planning.rejection.body.error as { code?: unknown } | undefined)?.code;
    // A price refusal is an answer to "what does it cost": it has none. Any other refusal (a bad template, a model the run cannot use) is passed on.
    if (typeof code === "string" && CREDIT_PRICE_REFUSALS.has(code)) return { ok: true, quote: { credits: null, basis: "provisional", billing: "credits", unavailable: true } };
    return { ok: false, rejection: planning.rejection };
  }
  return { ok: true, quote: quoteOf(planning.planned) };
}
