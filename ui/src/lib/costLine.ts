import type { BillingKind } from "../../../shared/capability/schema";
import { costLineStateOf, type CreditHint } from "./accountStatus";
import type { CreditSurfaceState } from "./creditPlanModel";
import type { FormQuoteState } from "./quotePreview";

/**
 * What the form says about cost before anything is sent. The user's own account says it uses the account's limit and no credits
 * (never "free"); a credit model says what its credit state is until it can say a price (`creditsState`: loading, not signed in, not
 * registered for the beta, could not be read), and then that the server states the price before the run starts; a credit model that
 * cannot be asked at all (the credit state is `unavailable`, or its lane is not ready) says so and stops the run; and unknown (no
 * capability to read a billing kind from, or a development path). The category of a credit state is `costLineStateOf`'s. Nothing
 * here is a price that confirms anything: a credit model in an answered state may state "about N credits · balance M" from the server's read-only
 * quote (`FormQuoteState`), or "from about N" from the model's price hint when no quote can be had (a product build cannot price a credit model yet:
 * "no quote" is not "cannot run"). The run is confirmed in the plan the server answers to the dry run, never here.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** `pending`: the credit state is `unavailable`, nothing can be asked; `lane`: the lane is not ready. */
export type CreditStopReason = "pending" | "lane";
/** A credit state that is not a price yet and does not stop the run: the plan dialog answers it (sign in, register, wait, read again). */
export type CreditStateLine = "loading" | "signedOut" | "betaRequired" | "error";

/** What a credit model's line says it costs: `firm` an amount, `provisional` a start ("from"). `balance` is null when the credit state does not say one. */
export interface CreditPrice {
  readonly n: number;
  readonly basis: "firm" | "provisional";
  readonly balance: number | null;
}

export type CostLineView =
  | { readonly kind: "subscription"; readonly images: number; readonly text: number; readonly maximum: boolean }
  | { readonly kind: "credits"; readonly price: CreditPrice | null }
  | { readonly kind: "creditsState"; readonly state: CreditStateLine }
  | { readonly kind: "creditsNotReady"; readonly reason: CreditStopReason }
  | { readonly kind: "unknown" };

export interface CostLineInput {
  /** Billing kind of the selected model, or undefined when the capability list does not cover the selection. */
  readonly billing: BillingKind | undefined;
  /** Images the next generation asks for. null when the count is not known to the form (dynamic models). */
  readonly count: number | null;
  /** The count is an upper bound (multimode). */
  readonly maximum: boolean;
  /** The prompt is refined by a text step first: one text call per run. */
  readonly mpw: boolean;
  /** A credit model can be asked now (`creditsRunnable`); only read when `billing` is credits. */
  readonly creditsRunnable: boolean;
  /** The credit state of the shared read, as far as it is known. Left out: it is taken for the one that is not a stop. */
  readonly creditState?: CreditSurfaceState;
  /** The balance of the shared credit read (credits available now); null when there is none to say. */
  readonly balance?: number | null;
  /** The form's price from the quote call. Left out: no quote is asked, and the line states the hint or only that the model uses credits. */
  readonly quote?: FormQuoteState;
  /** The price hint of the selected model from the lane catalog. */
  readonly hint?: CreditHint | null;
}

/** The amount a hint can honestly state: a positive number, rounded up so a price is never read lower than it is. */
const hintAmount = (hint: CreditHint | null | undefined): number | null => (hint && Number.isFinite(hint.amount) && hint.amount > 0 ? Math.ceil(hint.amount) : null);

/** A firm or provisional price from the quote, else the hint as a start (never as a firm price: a fallback is a start), else none. */
export function creditPriceOf(input: Pick<CostLineInput, "quote" | "balance" | "hint">): CreditPrice | null {
  const balance = input.balance ?? null;
  const asked = input.quote?.kind === "quote" ? costLineStateOf({ credits: { state: "ready", balance } }, "credits", input.quote.quote) : null;
  if (asked && (asked.kind === "firm" || asked.kind === "provisional")) return { n: asked.vars?.n ?? 0, basis: asked.kind, balance };
  const start = hintAmount(input.hint);
  return start === null ? null : { n: start, basis: "provisional", balance };
}

export function costLineOf(input: CostLineInput): CostLineView {
  if (input.billing === "subscription" && input.count !== null) {
    return { kind: "subscription", images: input.count, text: input.mpw ? 1 : 0, maximum: input.maximum };
  }
  if (input.billing !== "credits") return { kind: "unknown" };
  if (!input.creditsRunnable) return { kind: "creditsNotReady", reason: input.creditState === "unavailable" || input.creditState === undefined ? "pending" : "lane" };
  const state = input.creditState ?? "ready";
  // No quote is asked here, so a ready state has no price to show and keeps the plain credits line (its `loading` category is not shown).
  const category = costLineStateOf({ credits: { state, balance: null } }, "credits", null).kind;
  if (category === "signedOut" || category === "betaRequired" || category === "error" || (category === "loading" && state === "loading")) return { kind: "creditsState", state: category };
  return { kind: "credits", price: creditPriceOf(input) };
}

/** The count of what the account makes: images, and the text step of a refined prompt. */
export function subscriptionCountText(t: Translate, view: Extract<CostLineView, { kind: "subscription" }>): string {
  const vars = { n: view.images, m: view.text };
  if (view.maximum) return t(view.text > 0 ? "cost.line.subscriptionMaxMpw" : "cost.line.subscriptionMax", vars);
  return t(view.text > 0 ? "cost.line.subscriptionMpw" : "cost.line.subscription", vars);
}

/** "About N credits · balance M", or "from about N credits · balance M" for a start; without a balance (the read does not say one), the amount alone. */
function creditPriceText(t: Translate, price: CreditPrice): string {
  if (price.balance === null) return price.basis === "firm" ? t("runPlan.summaryCredits", { n: price.n }) : t("runPlan.summaryCreditsProvisional", { n: price.n });
  const vars = { n: price.n, m: price.balance };
  return price.basis === "firm" ? t("credit.cost.firm", vars) : t("credit.cost.provisional", vars);
}

/** One literal key per case, so the dictionary contract can see every key this uses. */
export function costLineText(t: Translate, view: CostLineView): string {
  switch (view.kind) {
    case "subscription": return t("credit.cost.account");
    case "credits": return view.price ? creditPriceText(t, view.price) : t("cost.line.credits");
    case "creditsState":
      switch (view.state) {
        case "signedOut": return t("credit.cost.signedOut");
        case "betaRequired": return t("credit.cost.betaRequired");
        case "error": return t("credit.cost.error");
        default: return t("credit.cost.loading");
      }
    case "creditsNotReady": return t(view.reason === "lane" ? "cost.line.creditsLaneDown" : "cost.line.creditsNotReady");
    default: return t("cost.line.unknown");
  }
}

/** The generate button stays off on a credit model that has no way to run yet. A priced path, or one the plan dialog answers, is never stopped here. */
export const costLineStopsRun = (view: CostLineView): boolean => view.kind === "creditsNotReady";
