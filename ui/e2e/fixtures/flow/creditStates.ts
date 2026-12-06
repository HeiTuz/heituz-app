import type { Page } from "@playwright/test";
import type { CreditPlanAnswer, PlanView } from "../../../../shared/cloud/plans";

/**
 * The seven states a credit surface can be in (flow brief 4.1), as the answers GET /api/credit-plan gives for each. The app reads one
 * shared answer, so a spec picks the state here and every surface follows. `loading` is not an answer but the lack of one: the read
 * is held until `release()`, which is how a spec sees the "checking" wording without a timer.
 */
export const CREDIT_STATES = ["loading", "signedOut", "betaRequired", "readyBeta", "ready", "error", "unavailable"] as const;
export type CreditState = (typeof CREDIT_STATES)[number];

/** The HeiTuz account the fixture's cloud session names. */
export const FLOW_ACCOUNT_ID = "acct_flow_fixture";

const DAY = 86_400_000;
const PERIOD_END = Date.UTC(2026, 10, 14, 3);
const PLANS = [
  { planId: "plan-s", priceKrw: 10_000, grantCredits: 100, names: { ko: "스몰", en: "Small" } },
  { planId: "plan-l", priceKrw: 30_000, grantCredits: 400, names: { ko: "라지", en: "Large" } },
];

export interface CreditBalanceInput {
  /** Credits the user can spend now. Default 70. */
  readonly available?: number;
  /** Credits the operator or the plan granted in the period; the default per-run ceiling is a tenth of it. Default 100. */
  readonly granted?: number;
  /** Credits on hold for runs in doubt. Default 0. */
  readonly held?: number;
  /** A paid plan is active (payments open). Without it the view has no enrollment, which is what a beta account looks like. Default false. */
  readonly plan?: boolean;
}

/** The plan view of the answer: the catalog, the balance and, with `plan`, an active enrollment on the first plan. */
export function planViewOf(input: CreditBalanceInput = {}): PlanView {
  const { available = 70, granted = 100, held = 0, plan = false } = input;
  return {
    enrollment: plan ? { planId: "plan-s", status: "active", cycleIndex: 0, periodStart: PERIOD_END - 31 * DAY, periodEnd: PERIOD_END, pendingPlanId: null,
      nextChargeAt: PERIOD_END, cardLabel: "FAKE •••• 4242", failureCode: null } : null,
    plans: PLANS, addons: [{ addonId: "pack", priceKrw: 5000, credits: 40 }],
    balance: { available, held, spent: Math.max(0, granted - available), expired: 0, granted, nextExpiry: PERIOD_END + 31 * DAY },
    nextExpiring: { at: PERIOD_END + 31 * DAY, amount: available }, everGranted: true, paymentPageUrl: "https://pay.example.test/account/plan",
  };
}

/**
 * The answer for a state, or null for `loading`. `betaRequired` is a beta account that has not been given credit access; `readyBeta` is one
 * that has (payments closed, so there is no plan to buy); `ready` has payments open.
 */
export function creditAnswerOf(state: CreditState, balance: CreditBalanceInput = {}): CreditPlanAnswer | null {
  const view = planViewOf(balance);
  switch (state) {
    case "loading": return null;
    case "signedOut": return { state: "signedOut" };
    case "error": return { state: "error", code: "CREDIT_PLAN_READ_FAILED" };
    case "unavailable": return { state: "unavailable" };
    case "readyBeta":
    case "betaRequired":
      return { state: "ready-beta", balance: view.balance, view, hasGrants: true, paymentsOpen: false, nextExpiring: view.nextExpiring,
        accountId: FLOW_ACCOUNT_ID, creditAccess: state === "readyBeta" };
    case "ready":
      return { state: "ready", view: planViewOf({ plan: true, ...balance }), paymentsOpen: true, hasGrants: true, accountId: FLOW_ACCOUNT_ID, creditAccess: true };
  }
}

export interface CreditPlanServer {
  /** Change what the next read answers. `loading` holds the next reads again. */
  set(state: CreditState, balance?: CreditBalanceInput): void;
  /** Let the reads that `loading` held through; they answer with whatever state was set meanwhile (`ready` if none was). */
  release(): void;
  /** How many reads the page has made: a payment return is told by this going up. */
  reads(): number;
}

/** Answer GET /api/credit-plan with a state. Other methods and the /link route are not touched (see payment.ts). */
export async function serveCreditPlan(page: Page, state: CreditState, balance: CreditBalanceInput = {}): Promise<CreditPlanServer> {
  let answer = creditAnswerOf(state, balance);
  let open: () => void = () => undefined;
  let gate: Promise<void> | null = state === "loading" ? new Promise<void>((resolve) => { open = resolve; }) : null;
  let reads = 0;
  await page.route("**/api/credit-plan", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    reads += 1;
    if (gate) await gate;
    return route.fulfill({ json: answer ?? creditAnswerOf("ready", balance) });
  });
  return {
    set(next, nextBalance = balance) {
      answer = creditAnswerOf(next, nextBalance);
      if (next === "loading" && !gate) gate = new Promise<void>((resolve) => { open = resolve; });
    },
    release() { gate = null; open(); },
    reads: () => reads,
  };
}
