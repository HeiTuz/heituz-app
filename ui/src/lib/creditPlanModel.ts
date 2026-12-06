import type { CreditPlanAnswer, PlanOption, PlanView } from "../../../shared/cloud/plans";
import { defaultRunCreditCap } from "../../../shared/cloud/runCap";
import type { CreditHint } from "../../../shared/capability/creditHint";
import type { HomeCredits } from "./homeAccountState";
import type { PlanBalance } from "./runPlanDialogModel";
import { PRODUCT_BOUNDARY_PAGE } from "./productBoundaryPage";

/**
 * The credit plan as the settings, the home screen and the plan dialog read it. All plain functions over
 * the answer of GET /api/credit-plan: the same answer gives the same words, and each state can be read back as data.
 */

/**
 * `unavailable`: no cloud is configured, so the block says "coming soon" and offers nothing to press. `loading`: the first read has
 * not answered yet. `error`: a read failed, which is different from both and offers another read.
 */
export type PlanScreen =
  | { readonly kind: "unavailable" }
  | { readonly kind: "loading" }
  | { readonly kind: "signedOut" }
  | { readonly kind: "error"; readonly code: string }
  | PlanScreenReady;

export type PlanPhase = "none" | "pending" | "active" | "pastDue" | "canceled" | "expired";

export interface PlanScreenReady {
  readonly kind: "ready";
  readonly phase: PlanPhase;
  /** The plan the user is on (or signing up for); null when the plan is no longer in the catalog. */
  readonly plan: PlanOption | null;
  /** The lower plan that starts at the next period, when a downgrade is booked. */
  readonly pendingPlan: PlanOption | null;
  readonly plans: readonly PlanOption[];
  /** The period the plan is paid for, and the next charge (or retry). Milliseconds since the epoch. */
  readonly periodEnd: number | null;
  readonly nextChargeAt: number | null;
  readonly cardLabel: string | null;
  readonly failureCode: string | null;
  readonly balance: {
    readonly available: number;
    readonly held: number;
    readonly nextExpiry: { readonly at: number; readonly amount: number } | null;
    /** When the next credits lapse, also when the server knows the date but not the amount. */
    readonly expiresAt: number | null;
  };
  /** Credits come from the operator and payments are closed: no plan, price or checkout is shown. */
  readonly beta: boolean;
  /** The HeiTuz account the operator grants credits to. Null: the session did not name one. */
  readonly accountId: string | null;
  /** `low`: less than the default ceiling of one run. */
  readonly level: "ok" | "low" | "zero";
  /** What the buttons offer; each opens the web payment page in the system browser. */
  readonly actions: {
    readonly subscribe: boolean;
    /** Back to the card registration page of a plan that waits for its card. */
    readonly reopenCheckout: boolean;
    readonly replaceCard: boolean;
    readonly change: boolean;
    readonly addCredits: boolean;
    readonly cancel: boolean;
    /** Take back a booked cancellation while the paid period is still running. */
    readonly resume: boolean;
  };
  readonly upgradePlan: PlanOption | null;
}

const phaseOf = (view: PlanView): PlanPhase => {
  switch (view.enrollment?.status) {
    case undefined: return "none";
    case "pending": return "pending";
    case "active": return "active";
    case "past_due": return "pastDue";
    case "canceled": return "canceled";
    case "expired": return "expired";
  }
};

/** The next tier up from the current plan by price, or null. */
export function upgradeOf(view: PlanView): PlanOption | null {
  const current = view.plans.find((plan) => plan.planId === view.enrollment?.planId);
  if (!current) return null;
  return view.plans.filter((plan) => plan.priceKrw > current.priceKrw).sort((a, b) => a.priceKrw - b.priceKrw)[0] ?? null;
}

type ReadyAnswer = Extract<CreditPlanAnswer, { state: "ready" | "ready-beta" }>;
const isBeta = (answer: ReadyAnswer): boolean => answer.state === "ready-beta" || answer.paymentsOpen === false;
const nextExpiryOf = (answer: ReadyAnswer) => answer.view.nextExpiring ?? (answer.state === "ready-beta" ? answer.nextExpiring : null);

export function balanceLevel({ available, granted }: PlanView["balance"]): PlanScreenReady["level"] {
  if (available === 0) return "zero";
  return available < defaultRunCreditCap(granted) ? "low" : "ok";
}

const NO_ACTIONS: PlanScreenReady["actions"] = {
  subscribe: false, reopenCheckout: false, replaceCard: false, change: false, addCredits: false, cancel: false, resume: false,
};

function readyScreen(answer: ReadyAnswer): PlanScreenReady {
  const { view } = answer, beta = isBeta(answer), nextExpiry = nextExpiryOf(answer);
  const phase = phaseOf(view), enrollment = view.enrollment;
  const optionOf = (id: string | null | undefined) => view.plans.find((plan) => plan.planId === id) ?? null;
  return {
    kind: "ready", phase, plan: optionOf(enrollment?.planId), pendingPlan: optionOf(enrollment?.pendingPlanId),
    plans: view.plans, periodEnd: enrollment?.periodEnd ?? null, nextChargeAt: enrollment?.nextChargeAt ?? null,
    cardLabel: enrollment?.cardLabel ?? null, failureCode: enrollment?.failureCode ?? null,
    balance: { available: view.balance.available, held: view.balance.held, nextExpiry, expiresAt: nextExpiry?.at ?? view.balance.nextExpiry },
    beta, accountId: answer.accountId ?? null, level: balanceLevel(view.balance),
    actions: beta ? NO_ACTIONS : {
      subscribe: phase === "none" || phase === "expired",
      reopenCheckout: phase === "pending",
      replaceCard: phase === "pastDue",
      change: phase === "active",
      addCredits: (phase === "active" || phase === "canceled") && view.addons.length > 0,
      cancel: phase === "active" || phase === "pastDue",
      resume: phase === "canceled",
    },
    upgradePlan: phase === "active" && !beta ? upgradeOf(view) : null,
  };
}

export function planScreenOf(answer: CreditPlanAnswer | null): PlanScreen {
  if (!answer) return { kind: "loading" };
  if (answer.state === "unavailable") return { kind: "unavailable" };
  if (answer.state === "signedOut") return { kind: "signedOut" };
  if (answer.state === "error") return { kind: "error", code: answer.code };
  return readyScreen(answer);
}

/** 서버가 현재 판 동의 없음을 명시했을 때만 true. 필드가 없는 옛 서버·동의를 요구하지 않는 서버는 모름이라 false다. */
export const creditConsentMissing = (answer: CreditPlanAnswer | null): boolean =>
  (answer?.state === "ready" || answer?.state === "ready-beta") && answer.consentCurrent === false;

/** Whether a credit step may be sent. The local server names the account only while the cloud session is ready. */
export type CreditRunState = "ready" | "signedOut" | "failed" | "loading" | "unavailable" | "betaRequired";
export function creditRunStateOf(answer: CreditPlanAnswer | null): CreditRunState {
  if (!answer) return "loading";
  if (answer.state === "signedOut") return "signedOut";
  if (answer.state === "error") return "failed";
  if (answer.state === "ready" || answer.state === "ready-beta") {
    if (answer.creditAccess === false) return "betaRequired";
    return answer.accountId ? "ready" : "signedOut";
  }
  return "unavailable";
}

/**
 * The seven states a credit surface (model row, form cost line, entry lock, plan dialog) tells apart (docs/plan flow brief 4.1).
 * Same source as `creditRunStateOf`: the run state folds `ready` and `ready-beta` into one and `error` is called `failed` there;
 * `runStateOfSurface` is the way back, so the two cannot drift. A `ready` answer whose payments are closed is also beta
 * (`isBeta`), as `planScreenOf` reads it.
 */
export type CreditSurfaceState = "loading" | "signedOut" | "betaRequired" | "readyBeta" | "ready" | "error" | "unavailable";

export function creditSurfaceStateOf(answer: CreditPlanAnswer | null): CreditSurfaceState {
  const run = creditRunStateOf(answer);
  if (run === "failed") return "error";
  if (run !== "ready") return run;
  return answer && (answer.state === "ready" || answer.state === "ready-beta") && isBeta(answer) ? "readyBeta" : "ready";
}

/** The run state a surface state stands for: what `creditRunStateOf` answers for the same credit plan answer. */
export function runStateOfSurface(state: CreditSurfaceState): CreditRunState {
  switch (state) {
    case "error": return "failed";
    case "readyBeta": return "ready";
    default: return state;
  }
}

/**
 * The surface state a run state stands for, for the plain functions that only have the newest run state (`creditRunStateNow`): a
 * `ready` run is `ready` here, so beta and paid are not told apart (nothing that reads this needs it: it is only asked whether the
 * state is `unavailable`).
 */
export function surfaceStateOfRun(state: CreditRunState): CreditSurfaceState {
  return state === "failed" ? "error" : state === "ready" ? "ready" : state;
}

let lastRunState: CreditRunState = "loading";
/** The newest state of the shared read, for the plain row functions that have no hook (`chipsOf`). */
export const noteCreditRunState = (state: CreditRunState): void => { lastRunState = state; };
export const creditRunStateNow = (): CreditRunState => lastRunState;

/** Match IS_DEV_UI in Vite; plain model consumers have no product build. */
export const CREDIT_DEV_UI: boolean = import.meta.env === undefined || (Boolean(import.meta.env.DEV) || import.meta.env.VITE_IMGGEN2_DEV === "1") && !PRODUCT_BOUNDARY_PAGE;

/** Product paid connections stay visible but closed until the cloud account is ready. */
export const paidFeatureLocked = (state: CreditRunState, devUi: boolean): boolean =>
  state === "betaRequired" || (!devUi && state !== "ready" && state !== "unavailable");

/** What the plan dialog needs to say "not enough" and to offer the two ways out. */
export function planBalanceOf(view: PlanView, beta = false): PlanBalance {
  const enrollment = view.enrollment;
  const upgrade = upgradeOf(view);
  if (beta) return { available: view.balance.available, nextExpiry: view.nextExpiring, plan: null, beta: true };
  return {
    available: view.balance.available, nextExpiry: view.nextExpiring, hasGrants: view.balance.granted > 0,
    plan: enrollment ? { active: enrollment.status === "active", everGranted: view.everGranted, nextGrantAt: enrollment.status === "active" ? enrollment.nextChargeAt : null } : (view.everGranted ? { active: false, everGranted: true, nextGrantAt: null } : null),
    exits: { addCredits: (enrollment?.status === "active" || enrollment?.status === "canceled") && view.addons.length > 0, upgradePlanId: enrollment?.status === "active" ? upgrade?.planId ?? null : null },
  };
}

export function homeCreditsOf(answer: CreditPlanAnswer | null): HomeCredits | null {
  if (answer?.state !== "ready" && answer?.state !== "ready-beta") return null;
  const status = answer.view.enrollment?.status;
  return { available: answer.view.balance.available, activePlan: status === "active" || status === "past_due" };
}

/** A whole number of credits, at least 1; anything else is not a cap. */
export function parseRunCap(input: string): number | null {
  const text = input.trim();
  if (!/^\d{1,9}$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 ? value : null;
}

export interface RunCapView {
  /** The ceiling in credits for one run; null when there is none (no setting and no plan to take a default from). */
  readonly cap: number | null;
  readonly source: "user" | "default" | "none";
  /** 10% of the plan's monthly grant, or of the granted beta credits: what "default" would be. */
  readonly defaultCap: number | null;
  readonly defaultBasis: "plan" | "beta" | null;
}

/**
 * The per-run credit ceiling (decision 23): what the user set, else 10% of the monthly grant of the plan they are on, or of the
 * operator's grants in the beta. It counts credits only. The ratio lives in shared/cloud/runCap.ts, next to the cloud contract.
 */
export function runCapOf(stored: number | null, answer: CreditPlanAnswer | null): RunCapView {
  const ready = answer?.state === "ready" || answer?.state === "ready-beta" ? answer : null;
  const view = ready?.view ?? null;
  const plan = view?.enrollment && view.enrollment.status !== "expired" ? view.plans.find((option) => option.planId === view.enrollment?.planId) : undefined;
  const betaGrant = !plan && ready && isBeta(ready) ? ready.view.balance.granted : 0;
  const defaultCap = plan ? defaultRunCreditCap(plan.grantCredits) : betaGrant > 0 ? defaultRunCreditCap(betaGrant) : null;
  const defaultBasis = plan ? "plan" : defaultCap === null ? null : "beta";
  if (stored !== null) return { cap: stored, source: "user", defaultCap, defaultBasis };
  return { cap: defaultCap, source: defaultCap === null ? "none" : "default", defaultCap, defaultBasis };
}

/** The HeiTuz account the credit read names (what the operator registers for the beta), or null when the session names none. */
export const accountIdOf = (answer: CreditPlanAnswer | null): string | null =>
  answer?.state === "ready" || answer?.state === "ready-beta" ? answer.accountId ?? null : null;

/**
 * How many images of a representative credit model a plan's monthly grant buys, for the plan list ("about N images on the sample model"). The
 * sample is the cheapest model the server states a price for, a firm price before a start (a token-priced model can cost more): a start gives
 * "up to about N" because the real price can only be higher. Null when no model has a price to state.
 */
export function sampleImagesOf(grantCredits: number, hints: readonly CreditHint[]): { readonly n: number; readonly basis: CreditHint["basis"] } | null {
  const priced = hints.filter((hint) => Number.isFinite(hint.amount) && hint.amount > 0);
  const pool = priced.some((hint) => hint.basis === "firm") ? priced.filter((hint) => hint.basis === "firm") : priced;
  const cheapest = pool.reduce<CreditHint | null>((best, hint) => (best === null || hint.amount < best.amount ? hint : best), null);
  if (cheapest === null || !Number.isFinite(grantCredits) || grantCredits <= 0) return null;
  const n = Math.floor(grantCredits / Math.ceil(cheapest.amount));
  return n >= 1 ? { n, basis: cheapest.basis } : null;
}

/** A plan with a credits step that will be sent: only such a plan has any use for the credit plan's answer. */
export const planSpendsCredits = (plan: { readonly steps: readonly { readonly disposition: string; readonly lane: { readonly billing: string } }[] }): boolean =>
  plan.steps.some((step) => step.disposition === "run" && step.lane.billing === "credits");

/** A read that failed or never answered: the dialog blocks credit steps and offers another read. */
const UNKNOWN_BALANCE: PlanBalance = { available: 0, nextExpiry: null, plan: null, unknown: true };

/** What the plan dialog gets from the credit plan: nothing when no cloud is configured, so that build behaves as before. */
export interface CreditContext {
  readonly signedIn?: boolean;
  readonly balance?: PlanBalance | null;
  readonly runCap?: number | null;
}
/**
 * Every state names its own block (signed out: sign in; not registered for the beta: register; not read or failed: read again), in a
 * product build as in a development one: a state that is not "no cloud" is never "coming soon" (C2), and a credit step is never sent on
 * a state that is not an answer, because a plan with such a verdict has no confirmation (I1). `devUi` is kept for the callers; the
 * verdict no longer depends on the build. (`creditPending`, which made every non-ready product state "coming soon", is no longer set.)
 */
export function creditContextOf(answer: CreditPlanAnswer | null, stored: number | null, _devUi = true): CreditContext {
  if (answer?.state === "unavailable") return {};
  if (answer?.state === "signedOut") return { signedIn: false };
  if (!answer || answer.state === "error") return { balance: UNKNOWN_BALANCE };
  if (answer.creditAccess === false) return { signedIn: true, balance: { ...UNKNOWN_BALANCE, creditAccess: false } };
  // The local server names the account only while the cloud session is ready, so a plan read without one is a signed-out read (`creditRunStateOf` says the same).
  if (!answer.accountId) return { signedIn: false };
  const balance = planBalanceOf(answer.view, isBeta(answer));
  // Added only when missing, so an answer without consentCurrent (or with true) gives the same object as before.
  return { signedIn: true, balance: creditConsentMissing(answer) ? { ...balance, consentMissing: true } : balance, runCap: runCapOf(stored, answer).cap };
}
