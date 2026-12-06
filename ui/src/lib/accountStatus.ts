import type { CreditPlanAnswer } from "../../../shared/cloud/plans";
import type { CreditHint, CreditHints } from "../../../shared/capability/creditHint";
import type { BillingKind as Billing } from "../../../shared/capability/schema";
import type { GrokStatus } from "../hooks/useGrokStatus";
import type { KeyStatus } from "../hooks/useKeyStatus";
import type { OAuthStatus } from "../types";
import { accountViewsOf, type AccountId, type AccountStatus as ConnectionStatus } from "./accountConnection";
import type { LaneCatalogEntry } from "./api-comfy";
import {
  balanceLevel, creditSurfaceStateOf, paidFeatureLocked, runStateOfSurface, type CreditSurfaceState,
} from "./creditPlanModel";

/** What the server says one image costs on a model (`firm` is a price, `provisional` a start): one shared type with the server's. */
export type { CreditHint, CreditHints };

/**
 * The one place that decides how the app reads "who is connected, and what the credits are doing" (plan v2 2.5 item 3): the seven
 * credit states, the label category of a model row and of the form's cost line, whether a paid entry is locked, and which notice the
 * shell may show. Pure functions over what the shared status reads already answer; no React, no store, no request. Screens only pick
 * the words (`labelKey`/`costKey`), so two screens cannot say two things about the same state.
 *
 * The model rows, the form's cost line, the generate guard and the node locks read these (P3-C); `creditRunStateOf`, `paidFeatureLocked`
 * and the onboarding gate are still the older functions, and the ones below are proven equal to them (tests/account-status-model.test.ts).
 */

/** `unreadable`: no account is connected and at least one could not be asked (a failed read, not a "no"). */
export type ImageAccountState = "checking" | "unreadable" | "notConnected" | "connected";
export type FirstRunState = "unknown" | "notConnected" | "connecting" | "connected" | "skippedSession" | "skippedForever";

export interface AccountStatus {
  readonly image: {
    readonly state: ImageAccountState;
    /** The AI accounts (ChatGPT, Grok) that carry requests. A Gemini or Vertex key makes `state` connected but is not listed here. */
    readonly connected: readonly AccountId[];
    /**
     * Everything the welcome asks about says "not signed in": ChatGPT, Grok and the key lists, all read. This is the first-run welcome's
     * own rule (`onboardingOpenOf`), kept as data so `onboardingShouldOpen` stays the same decision. A failed read of Grok counts as
     * "not signed in" there, which `state` calls `unreadable`.
     */
    readonly signedOut: boolean;
  };
  readonly credits: {
    readonly state: CreditSurfaceState;
    /** Credits available now; null unless the state is `ready` or `readyBeta`. */
    readonly balance: number | null;
    /** The balance is under the one-run ceiling and credits were granted at some point. */
    readonly low: boolean;
    readonly pastDue: boolean;
    /** The HeiTuz account the operator grants credits to (beta registration, "copy account id"). */
    readonly accountId: string | null;
    /** The period a low-balance notice belongs to (see `grantPeriodOf`); null unless the state is `ready` or `readyBeta`. */
    readonly grantPeriodId: string | null;
  };
  readonly firstRun: FirstRunState;
}

export interface DismissedNotices {
  /** The grant period whose low-balance notice the user closed on this device. */
  readonly lowBalancePeriod: string | null;
}

/**
 * The read-only quote of one run, cut down to what the cost line needs (decisions-extra E10). `credits` is null when the quote has no
 * amount in credits; `unavailable` says the server could not price it.
 */
export interface QuoteView {
  readonly credits: number | null;
  readonly basis: "exact" | "upper-bound" | "provisional";
  readonly billing: Billing;
  readonly unavailable: boolean;
}

/** A row of the model list as the picker knows it: the lane catalog's status, plus what the catalog does not carry per row. */
export interface LaneEntry {
  /** Also the key of the row's `CreditHint`. */
  readonly id: string;
  readonly billing: Billing;
  /** What the row makes. A credit alternative is only offered for the same purpose. */
  readonly purpose: "image" | "video";
  readonly status: LaneCatalogEntry["status"];
}

/** What the row, line and lock functions read of the status: the credit state (and the balance, for a cost line). The whole `AccountStatus` fits. */
export interface CreditStatusInput {
  readonly credits: Pick<AccountStatus["credits"], "state" | "balance">;
}

export interface CreditRowView {
  /** Only a credit row that cannot be asked at all (`unavailable`) is off; a signed-out or unregistered row is chosen and stopped at the plan dialog. */
  readonly selectable: boolean;
  /** `unknown` is a lane whose billing is neither the user's account nor credits (a development lane): it says the cost is not known. */
  readonly chip: "account" | "credits" | "unknown";
  readonly labelKey: string;
  readonly vars?: Record<string, number>;
}

export type AccountCostKind = "loading" | "signedOut" | "betaRequired" | "firm" | "provisional" | "account" | "error" | "unavailable" | "unknown";
/** (`CostLineView` in lib/costLine.ts is the older line; the two do not share a name.) */
export interface AccountCostLineView {
  readonly kind: AccountCostKind;
  readonly costKey: string;
  readonly vars?: Record<string, number>;
}

export type ShellNotice =
  | { readonly kind: "lowBalance"; readonly balance: number; readonly grantPeriodId: string }
  | { readonly kind: "pastDue" }
  | { readonly kind: "connectNeeded" };

export interface AccountStatusInput {
  readonly oauth: OAuthStatus | null;
  readonly grok: GrokStatus | null;
  readonly keyStatus: KeyStatus | null | undefined;
  /** The key-status read failed and nothing was read before it: "not asked yet" is over, the answer is that it could not be asked. */
  readonly keyStatusFailed?: boolean;
  readonly credit: CreditPlanAnswer | null;
  readonly firstRun: FirstRunState;
}

const ACCOUNT_IDS: readonly AccountId[] = ["chatgpt", "grok"];
const isReadable = (state: ConnectionStatus): boolean => state !== "unknown";

function imageOf(input: AccountStatusInput): AccountStatus["image"] {
  const { oauth, grok, keyStatus } = input;
  const keysUnread = keyStatus == null && input.keyStatusFailed === true;
  const views = accountViewsOf(oauth, grok);
  const connected = ACCOUNT_IDS.filter((id) => views[id].status === "connected");
  const keyed = Boolean(keyStatus?.gemini?.configured || keyStatus?.vertex?.configured);
  const statuses = ACCOUNT_IDS.map((id) => views[id].status);
  let state: ImageAccountState;
  if (connected.length > 0 || keyed) state = "connected";
  else if (!statuses.every(isReadable) || (keyStatus == null && !keysUnread)) state = "checking";
  else if (statuses.includes("unavailable") || keysUnread) state = "unreadable";
  else state = "notConnected";
  // Grok with no image model is a Grok sign-in the welcome has never counted as "not signed in".
  const signedOut = state === "unreadable" || state === "notConnected" ? grok?.status !== "no_image_model" : false;
  return { state, connected, signedOut };
}

/**
 * The period a low-balance notice is shown once for. A plan period is the plan and its billing cycle; with no plan (the operator's
 * beta grants) it is the credits granted so far, so a new grant starts a new period.
 */
function grantPeriodOf(answer: Extract<CreditPlanAnswer, { state: "ready" | "ready-beta" }>): string {
  const { enrollment, balance } = answer.view;
  return enrollment ? `plan:${enrollment.planId}:${enrollment.cycleIndex}` : `grant:${balance.granted}`;
}

function creditsOf(credit: CreditPlanAnswer | null, state: CreditSurfaceState): AccountStatus["credits"] {
  const answer = credit?.state === "ready" || credit?.state === "ready-beta" ? credit : null;
  const accountId = answer?.accountId ?? null;
  if (!answer || (state !== "ready" && state !== "readyBeta")) {
    return { state, balance: null, low: false, pastDue: false, accountId, grantPeriodId: null };
  }
  const { balance } = answer.view;
  const level = balanceLevel(balance);
  return {
    state, balance: balance.available, accountId, grantPeriodId: grantPeriodOf(answer),
    low: level === "low" || (level === "zero" && balance.granted > 0),
    pastDue: state === "ready" && answer.view.enrollment?.status === "past_due",
  };
}

export function accountStatusOf(input: AccountStatusInput): AccountStatus {
  return { image: imageOf(input), credits: creditsOf(input.credit, creditSurfaceStateOf(input.credit)), firstRun: input.firstRun };
}

/** The amount a hint can honestly show: a positive number of credits, rounded up so a price is never read lower than it is. */
const hintAmount = (hint: CreditHint | null): number | null =>
  hint && Number.isFinite(hint.amount) && hint.amount > 0 ? Math.ceil(hint.amount) : null;

/**
 * Whether a credit row can be asked at all. Only `unavailable` closes it (a build with no cloud has nothing to ask); every other state is
 * chosen and answered where the run is confirmed. A development build with a ready lane runs on the development price table, so it is
 * not closed. The one rule behind the row, the "coming soon" chip and the lock on the lane select.
 */
export const creditRowSelectable = (state: CreditSurfaceState, devUi: boolean, laneReady: boolean): boolean =>
  state !== "unavailable" || (devUi && laneReady);

/**
 * One row of the model list. The category comes from the state alone, so every screen that lists models says the same thing:
 * `credit.row.unavailable` ("coming soon") only in `unavailable`, never in `ready`. A row that is only known to start at a price
 * (`provisional`) never gets the firm key. A lane billed through neither the user's account nor credits (a development lane) gets the
 * same "cost unknown" line the form shows (`costLineStateOf`), never the account line. In a development build with no cloud the lane runs on the development price table, so a
 * ready lane is not closed (`creditsRunnable`).
 */
export function creditRowOf(s: CreditStatusInput, lane: LaneEntry, hint: CreditHint | null, devUi: boolean): CreditRowView {
  if (lane.billing === "subscription") return { selectable: true, chip: "account", labelKey: "credit.cost.account" };
  if (lane.billing !== "credits") return { selectable: true, chip: "unknown", labelKey: "cost.line.unknown" };
  const state = s.credits.state === "unavailable" && creditRowSelectable("unavailable", devUi, lane.status === "ready") ? "ready" : s.credits.state;
  const row = (labelKey: string, vars?: Record<string, number>): CreditRowView =>
    vars ? { selectable: true, chip: "credits", labelKey, vars } : { selectable: true, chip: "credits", labelKey };
  switch (state) {
    case "loading": return row("credit.row.loading");
    case "signedOut": return row("credit.row.signedOut");
    case "betaRequired": return row("credit.row.betaRequired");
    case "error": return row("credit.row.error");
    case "unavailable": return { selectable: false, chip: "credits", labelKey: "credit.row.unavailable" };
    default: return readyRowOf(state === "readyBeta", hint, row);
  }
}

function readyRowOf(beta: boolean, hint: CreditHint | null, row: (key: string, vars?: Record<string, number>) => CreditRowView): CreditRowView {
  const n = hintAmount(hint);
  if (n === null || !hint) return row(beta ? "credit.row.readyBetaNoPrice" : "credit.row.readyNoPrice");
  if (hint.basis === "firm") return row(beta ? "credit.row.readyBeta" : "credit.row.ready", { n });
  return row(beta ? "credit.row.readyBetaFrom" : "credit.row.readyFrom", { n });
}

/**
 * The form's cost line. An account model never speaks of credits. A credit model in a ready state shows a price only from a quote that
 * has one: no quote yet is `loading`; a quote without credits, in another unit, or that could not be priced is `error` (never a 0 and
 * never the firm key); a quote that is not known to be firm (`provisional`, or any basis this does not know) is `provisional`.
 */
export function costLineStateOf(s: CreditStatusInput, billing: Billing, quote: QuoteView | null): AccountCostLineView {
  if (billing === "subscription") return { kind: "account", costKey: "credit.cost.account" };
  if (billing !== "credits") return { kind: "unknown", costKey: "cost.line.unknown" };
  switch (s.credits.state) {
    case "loading": return { kind: "loading", costKey: "credit.cost.loading" };
    case "signedOut": return { kind: "signedOut", costKey: "credit.cost.signedOut" };
    case "betaRequired": return { kind: "betaRequired", costKey: "credit.cost.betaRequired" };
    case "error": return { kind: "error", costKey: "credit.cost.error" };
    case "unavailable": return { kind: "unavailable", costKey: "credit.cost.unavailable" };
    default: return quotedCostOf(s.credits.balance, quote);
  }
}

function quotedCostOf(balance: number | null, quote: QuoteView | null): AccountCostLineView {
  if (!quote) return { kind: "loading", costKey: "credit.cost.loading" };
  const credits = quote.credits;
  const priced = !quote.unavailable && quote.billing === "credits" && credits !== null && Number.isFinite(credits) && credits > 0;
  if (!priced || credits === null) return { kind: "error", costKey: "credit.cost.error" };
  const vars: Record<string, number> = balance === null ? { n: Math.ceil(credits) } : { n: Math.ceil(credits), m: balance };
  const firm = quote.basis === "exact" || quote.basis === "upper-bound";
  return firm ? { kind: "firm", costKey: "credit.cost.firm", vars } : { kind: "provisional", costKey: "credit.cost.provisional", vars };
}

/**
 * The one lock every paid entry that has no plan dialog of its own reads (node palette, video node, fal video quote): `paidFeatureLocked`
 * over the surface state. It is not `creditRowSelectable`: a form row is chosen before HeiTuz sign-in because the plan dialog answers at the
 * press and carries the sign-in block (I1), while a video node runs without one, so it stays locked until the credit read is an answer. In a
 * product build that is loading, signed out and failed (and beta-required in every build); `unavailable` (no cloud) is open here as it was before,
 * and the form row closes it. Words come from the row of the same state (`usePaidEntryLock`).
 */
export function paidEntryLock(s: { readonly credits: Pick<AccountStatus["credits"], "state"> }, devUi: boolean): { locked: boolean; reason: CreditSurfaceState | null } {
  const locked = paidFeatureLocked(runStateOfSurface(s.credits.state), devUi);
  return { locked, reason: locked ? s.credits.state : null };
}

/**
 * Whether the first-run welcome opens: nothing is signed in anywhere, the user has not skipped it (or chosen an account) and nothing
 * else is in the way. With no other modal open this is `onboardingOpenOf`.
 */
export function onboardingShouldOpen(s: AccountStatus, c: { settingsOpen: boolean; anyModalOpen: boolean }): boolean {
  if (c.settingsOpen || c.anyModalOpen) return false;
  if (s.firstRun !== "unknown" && s.firstRun !== "notConnected") return false;
  return s.image.signedOut;
}

/**
 * The one line the shell may show (a payment that failed, a low balance, a connection that is missing), or none. Never a "not enough
 * credits" line: that belongs to an attempt to run and is said where the attempt is answered (plan dialog, that run's failure toast).
 * A low-balance notice the user closed stays closed for the whole grant period.
 */
export function shellNoticeOf(s: AccountStatus, dismissed: DismissedNotices): ShellNotice | null {
  const { credits } = s;
  if (credits.pastDue) return { kind: "pastDue" };
  if (credits.low && credits.balance !== null && credits.grantPeriodId !== null && credits.grantPeriodId !== dismissed.lowBalancePeriod) {
    return { kind: "lowBalance", balance: credits.balance, grantPeriodId: credits.grantPeriodId };
  }
  const skipped = s.firstRun === "skippedSession" || s.firstRun === "skippedForever";
  if (skipped && s.image.state === "notConnected") return { kind: "connectNeeded" };
  return null;
}

/**
 * The credit model to offer next to a limit that was reached: another ready credit row of the same purpose that has a price hint, firm
 * hints before provisional ones, then the cheapest, then the list order. Null when there is none. The caller says `basis` out loud.
 */
export function creditAlternativeOf(
  lanes: readonly LaneEntry[], current: LaneEntry, hints: CreditHints,
): { lane: LaneEntry; credits: number; basis: CreditHint["basis"] } | null {
  let best: { lane: LaneEntry; credits: number; basis: CreditHint["basis"] } | null = null;
  const rank = (basis: CreditHint["basis"]): number => (basis === "firm" ? 0 : 1);
  for (const lane of lanes) {
    if (lane.billing !== "credits" || lane.id === current.id || lane.purpose !== current.purpose || lane.status !== "ready") continue;
    const hint = hints[lane.id] ?? null;
    const credits = hintAmount(hint);
    if (credits === null || !hint) continue;
    if (!best || rank(hint.basis) < rank(best.basis) || (rank(hint.basis) === rank(best.basis) && credits < best.credits)) {
      best = { lane, credits, basis: hint.basis };
    }
  }
  return best;
}
