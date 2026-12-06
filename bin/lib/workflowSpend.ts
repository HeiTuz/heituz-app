/**
 * The spend cap an agent must name before it starts a workflow that spends credits. The app's own cap (decision 23) lives in
 * the browser that set it, so the CLI and the MCP server cannot read it: a run with credit steps is refused until the caller
 * states a cap, and the engine then holds every step to it (lib/engine/runExecutor.ts `withinSpendCap`). A run on the user's
 * own accounts only needs no cap, as before.
 */

export interface SpendStep {
  readonly disposition: string;
  readonly lane: { readonly billing: string };
}

export type SpendCheck =
  | { readonly ok: true; readonly spendCap: number | null }
  | { readonly ok: false; readonly code: "CREDIT_SPEND_CAP_REQUIRED" | "SPEND_CAP_INVALID" | "SPEND_CAP_BELOW_PLAN"; readonly message: string; readonly extra: Record<string, unknown> };

/** Steps the run will send to a credit lane. */
export function creditStepCount(steps: readonly SpendStep[]): number {
  return steps.filter((step) => step.disposition === "run" && step.lane.billing === "credits").length;
}

/**
 * The cap to submit with, or why the run may not start. `spend` is the plan's own total (images and credits counted 1 each, as
 * the engine compares them); a cap below it would only stop the run part way, so it is refused before anything is sent.
 */
export function checkRunSpendCap(steps: readonly SpendStep[], spend: number | null, raw: string | undefined): SpendCheck {
  const credits = creditStepCount(steps);
  if (raw === undefined) {
    return credits === 0 ? { ok: true, spendCap: null } : {
      ok: false, code: "CREDIT_SPEND_CAP_REQUIRED", extra: { creditSteps: credits, spend },
      message: `This plan sends ${credits} step(s) to a credit lane. Ask the user for a spend cap and pass it (--spend-cap / spendCap); the run counts images and credits 1 each, ${spend ?? "unknown"} in all.`,
    };
  }
  const cap = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(cap)) return { ok: false, code: "SPEND_CAP_INVALID", message: "spend cap must be a whole number of 0 or more", extra: {} };
  if (spend !== null && cap < spend) {
    return { ok: false, code: "SPEND_CAP_BELOW_PLAN", message: `The plan uses ${spend}, more than the cap of ${cap}; nothing was sent`, extra: { spend, spendCap: cap } };
  }
  return { ok: true, spendCap: cap };
}

/**
 * The same gate for one direct generate/edit call. The direct path has no plan to price and the server holds no cap for it, so the
 * CLI is where a credit lane without a stated cap, or with one below the image count, is refused; a lane on the user's own account
 * needs none. It confirms the user's consent only: nothing downstream meters the actual credits used against the cap.
 */
export function checkDirectSpendCap(billing: string | null, count: number, raw: string | undefined): SpendCheck {
  const credits = billing === "credits" ? count : 0;
  const steps: SpendStep[] = Array.from({ length: credits }, () => ({ disposition: "run", lane: { billing: "credits" } }));
  return checkRunSpendCap(steps, credits, raw);
}
