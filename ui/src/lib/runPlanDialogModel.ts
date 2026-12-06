import type { BillingKind } from "../../../shared/capability/schema";
import type { AccountCountModel } from "./accountCountConsent";
import type { PlannedStepView, RunPlanView } from "./api-runs";
import type { ClassicHold } from "./classicHold";
import type { DismissDialogModel } from "./holdDismissDialogModel";
import { isDevQuoteSource } from "./devQuote";
import type { ManageDialogModel, NameOutcome } from "./manageDialogModel";
import { presentationOf, type PlanPresentation } from "./runPlanPresentation";
import type { ReviewDialogModel } from "./reviewDialogModel";

/**
 * What the app's plan dialog is asked to show, as plain data. The dialog turns it into words (so a language switch needs no
 * new model) and the caller reads the numbers back in tests. Two variants: "generate anew" (the explicit decision to spend
 * again) and "plan" (what a run will do and what it may cost, before it starts).
 */

const PROMPT_LIMIT = 200;

/** The explicit decision to generate again over requests whose earlier attempts may have been billed. */
export interface AnewDialogModel {
  readonly variant: "anew";
  /** What the request asked for, clipped; empty when the request recorded none. */
  readonly prompt: string;
  /** Exactly the attempts the decision will name (the end of each chain), and so exactly the images it will ask for. */
  readonly attemptIds: readonly string[];
  readonly count: number;
  /** The newest attempt in doubt, for the line that says which request this is. */
  readonly provider: string;
  readonly model: string;
  /** Null when the screen does not know when the request was made (a node held by the ledger keeps no time). */
  readonly createdAt: number | null;
  /** What the decision will send, one row per setting (the same rows the plan dialog lists). Empty when the app does not know. */
  readonly settings?: readonly PlanSettingsRow[];
  /** Who pays for the model the decision would send to; null when the app does not know. Credits get a chip and a line. */
  readonly billing?: BillingKind | null;
}

/** One node a run on the canvas is about to send, as the user knows it. */
export interface ExecuteDialogRow {
  readonly nodeId: string;
  readonly provider: string;
  readonly model: string;
  readonly size: string;
  /** References the node itself carries (connected inputs follow the workflow). */
  readonly refs: number;
  /** The start of the node's prompt, clipped. */
  readonly prompt: string;
}

/**
 * The confirmation before generating on the canvas without a server plan (a node's own Generate, regenerate, new variation,
 * and the selected-nodes run). It lists what will be sent; the cost is not known to the app, and the dialog says so.
 */
export interface ExecuteDialogModel {
  readonly variant: "execute";
  readonly count: number;
  readonly quality: string;
  readonly rows: readonly ExecuteDialogRow[];
}

/**
 * A question that is not about cost: what happens to the user's own input. `replaceDraft`: starting from a result replaces the
 * prompt and the images in the form. `reattach`: a request made with uploaded images cannot be sent again from its record, so
 * the form is opened with its values and the images have to be attached again. `applyPreset`: a style preset's prompt (and ratio)
 * replaces the prompt in the form; the images stay.
 */
export interface NoticeDialogModel {
  readonly variant: "notice";
  readonly kind: "replaceDraft" | "reattach" | "applyPreset";
  /** Uploaded images to attach again (`reattach`). */
  readonly count: number;
  readonly prompt: string;
  readonly settings: readonly PlanSettingsRow[];
}

/** What asks the user "generate anew?", and the question that sends a request back to the form; true is a yes. */
export type AnewAsk = (model: AnewDialogModel | NoticeDialogModel) => Promise<boolean>;

export type ConfirmDialogModel = AnewDialogModel | ExecuteDialogModel | PlanDialogModel | NoticeDialogModel | ManageDialogModel | ReviewDialogModel | AccountCountModel | DismissDialogModel;

/** What a yes can carry back: the plan's choices, or the name that was typed. */
export type DialogOutcome = PlanDialogOutcome | NameOutcome;

/** The anew dialog over a node whose earlier attempt is in doubt: one attempt, the node's own prompt and model. */
export function nodeAnewDialogModel(attemptId: string, prompt: string, provider: string, model: string, settings: readonly PlanSettingsRow[] = []): AnewDialogModel {
  return { variant: "anew", prompt: prompt.slice(0, PROMPT_LIMIT), attemptIds: [attemptId], count: 1, provider, model, createdAt: null, settings };
}

/** The anew dialog over the holds a single decision names (`holdsToDecideOver`). */
export function anewDialogModel(
  holds: readonly ClassicHold[], prompt: string, settings: readonly PlanSettingsRow[] = [], billing: BillingKind | null = null,
): AnewDialogModel {
  const newest = holds.reduce((best, hold) => (hold.createdAt >= best.createdAt ? hold : best), holds[0]!);
  const attemptIds = holds.map((hold) => hold.attemptId);
  return {
    variant: "anew", prompt: prompt.slice(0, PROMPT_LIMIT), attemptIds, count: attemptIds.length,
    provider: newest.provider, model: newest.model, createdAt: newest.createdAt, settings, billing,
  };
}

export type PlanRowKind = "mpw" | "image" | "review";
/** `held`: the step would run, but something it reads is in doubt, so this plan cannot be confirmed yet. */
export type PlanRowAction = "run" | "reuse" | "unchanged" | "held";
/**
 * `credits-unpriced`: a credit step has no price. A server plan never has one (the server refuses to plan it), but the plan the "continue"
 * dialog builds from the ledger (reviewDialogModel.ts) can, so the check stays. `held`: something it reads is in doubt. `signInRequired`: the plan spends credits
 * and the user is not signed in to HeiTuz. `noPlan`: signed in, nothing left and no credit plan has ever paid out. `insufficientCredits`:
 * the quote is more than the balance. `overRunCap`: the credits of this run are more than the ceiling the user set for one run
 * (decision 23; credits only, a subscription image is not counted). `accountOffline`: an account the plan sends through reports ready:false
 * (signed out or expired); the user signs in again from the connections settings. `creditsUnknown`: the credit state could not be read,
 * so a credit step stays blocked until another read answers. `consentRequired`: the server said the current terms are not agreed to
 * (consentCurrent: false); the dialog only offers the way to the consent sheet.
 */
export type PlanBlocked = null | "credits-unpriced" | "held" | "signInRequired" | "noPlan" | "insufficientCredits" | "overRunCap" | "accountOffline" | "creditsUnknown" | "creditBetaRequired" | "creditSoon" | "consentRequired";

/** A signed-in user's credits as the plan answer gives them (the server sends this from P6a; before that the dialog gets none). */
export interface PlanBalance {
  readonly creditPending?: boolean;
  readonly creditAccess?: boolean;
  readonly available: number;
  /** The next credits to lapse: how many and when (ms since the epoch). */
  readonly nextExpiry: { readonly at: number; readonly amount: number } | null;
  /** Null: the user has no plan record at all. */
  readonly plan: { readonly active: boolean; readonly everGranted: boolean; readonly nextGrantAt: number | null } | null;
  /**
   * The two ways out of "not enough" (decision 20): adding credits, and moving to the next plan up. Each opens the web payment page.
   * Absent: the dialog offers only the way to the plan block of the settings.
   */
  readonly exits?: { readonly addCredits: boolean; readonly upgradePlanId: string | null };
  /** Credits have been granted before, so a balance of zero is "used up", not "no plan". */
  readonly hasGrants?: boolean;
  /** The operator grants credits: "no plan" and every payment exit would be untrue here. */
  readonly beta?: boolean;
  /** The read failed: the numbers here mean nothing and no verdict is given from them. */
  readonly unknown?: boolean;
  /** The server said the current terms are not agreed to (creditConsentMissing). Absent is "not known", so nothing is blocked. */
  readonly consentMissing?: boolean;
}

/** What one step is expected to use, in the unit the server estimated it in. `unavailable` is "no price", never zero. */
export interface PlanRowEstimate {
  readonly kind: "images" | "credits" | "text" | "review" | "unavailable";
  readonly n: number;
  /** A credit price that is only the provider's example for a token-billed image: shown as an estimate, never as a quote. */
  readonly provisional?: boolean;
}

export interface PlanRowLane {
  readonly provider: string;
  readonly model: string;
  readonly billing: string;
}

export interface PlanDialogRow {
  readonly nodeId: string;
  readonly label: string;
  /** Null for a node the plan leaves alone: the server does not say what kind it is. */
  readonly kind: PlanRowKind | null;
  readonly lane: PlanRowLane | null;
  readonly action: PlanRowAction;
  readonly estimate: PlanRowEstimate | null;
}

export interface PlanSettingsRow {
  readonly label: string;
  readonly value: string;
}

/** The plan dialog over a server plan (dry run). The numbers are the server's; this only sorts them into what the screen says. */
export interface PlanDialogModel {
  readonly variant: "plan";
  /** Which canvas run the plan is for, when the screen says so in a lead line. Null for a run that is not one of the two. */
  readonly lead: "upstream" | "dirty" | null;
  /** "changed": the server's plan was no longer the one shown, and this is the plan asked for again. */
  readonly notice: "changed" | null;
  readonly planHash: string;
  readonly counts: { readonly run: number; readonly reuse: number; readonly unchanged: number; readonly held: number };
  readonly rows: readonly PlanDialogRow[];
  /** Per-unit totals of the steps that will be sent. Images and text are the user's own subscription; credits are the server's quote. */
  readonly totals: { readonly images: number; readonly text: number; readonly credits: number; readonly creditsDevQuote: boolean; readonly creditsUpperBound: boolean; readonly unavailable: number };
  /** A credit step is in the plan and every credit price is firm: the user sets a ceiling, and it cannot be lower than the quote. */
  readonly needsSpendCap: boolean;
  /**
   * A credit step has only a provisional price (the provider's example for a token-billed image; the real bill can be higher). The
   * server cannot check a ceiling against it and refuses one, so no ceiling is asked for or sent: the user confirms the estimate instead.
   */
  readonly provisional: boolean;
  /**
   * The ceiling a yes sends for a plan at firm credit prices: what the server compares (images and credits, one each), so it is the credit
   * quote for a credit-only plan and one more per own-account image on a mixed one. The user sets nothing: the confirm button is the approval
   * of this ceiling, and the screen shows `totals.credits` (credits only) as "up to". Not sent for a provisional price.
   */
  readonly spendCapDefault: number;
  /** The same number: there is no lower ceiling a user could pick (the models of video and layers nodes still set it). */
  readonly spendCapMin: number;
  /** How the dialog is drawn (lib/runPlanPresentation.ts); what a yes sends back does not depend on it. A model built by hand without it is drawn in full. */
  readonly presentation?: PlanPresentation;
  readonly blocked: PlanBlocked;
  readonly offlineAccounts: readonly ("chatgpt" | "grok")[];
  /** The plan sends at least one step billed in credits (the one-line policy notice goes with it, for every such model alike). */
  readonly spendsCredits: boolean;
  /** The balance after this run, when it covers the quote. Null when no balance is known: nothing is shown, never a zero. */
  readonly balance: { readonly have: number; readonly after: number } | null;
  /** What is missing, when the balance does not cover the quote; also what the user can be told about when more credits come. */
  readonly shortfall: { readonly need: number; readonly have: number; readonly balance: PlanBalance } | null;
  /** The run's credits against the per-run ceiling, when the run is over it (then `blocked` is `overRunCap`). */
  readonly overRunCap: { readonly cap: number; readonly need: number } | null;
  /** The "do not ask again while the app is open" box is offered only for a single, priced, subscription image. */
  readonly allowDontAsk: boolean;
  /** Same key, same setup: (kind, provider, model, billing) of every step that runs. Null when the box is not offered. */
  readonly dontAskKey: string | null;
  readonly warnings: readonly string[];
  readonly settings: readonly PlanSettingsRow[];
  /** Development builds only: the plan's hash (12 characters) and the template it came from. */
  readonly info: { readonly planHash: string; readonly template: string | null } | null;
}

/** What the dialog sends back with a yes. */
export interface PlanDialogOutcome {
  readonly spendCap: number | null;
  readonly dontAsk: boolean;
}

export interface PlanDialogContext {
  /** The name the user knows a node by. */
  readonly labelOf: (nodeId: string) => string;
  /** Kind of a node the plan leaves unchanged (the plan names only its id). */
  readonly kindOf?: (nodeId: string) => PlanRowKind | null;
  /** Nodes whose own result is in doubt: a step that reads them is held. */
  readonly heldNodeIds?: readonly string[];
  readonly settings?: readonly PlanSettingsRow[];
  readonly warnings?: readonly string[];
  readonly template?: { readonly id: string; readonly version: number } | null;
  readonly showPlanInfo?: boolean;
  /** "Run up to this node" or "run what changed": the dialog says which in a line above the counts. */
  readonly lead?: "upstream" | "dirty" | undefined;
  /** This plan replaces one the server refused as changed (409 PLAN_CHANGED); the dialog says so. */
  readonly changed?: boolean;
  /** Whether the user is signed in to HeiTuz. Only a plan that spends credits looks at it; undefined means nothing is known. */
  readonly signedIn?: boolean;
  /** The user's credits from the plan answer. Null or missing: no source exists (before P6a), and the dialog says nothing about a balance. */
  readonly balance?: PlanBalance | null;
  /** The per-run credit ceiling the user set (or the default of 10% of the monthly grant). Null or missing: no ceiling. */
  readonly runCap?: number | null;
}

function stepKind(step: PlannedStepView): PlanRowKind {
  if (step.nodeType.startsWith("mpw.")) return "mpw";
  return step.nodeType.includes("review") ? "review" : "image";
}

function rowEstimate(step: PlannedStepView, kind: PlanRowKind): PlanRowEstimate {
  if (kind === "review") return { kind: "review", n: 0 };
  const { unit, amount, basis } = step.estimate;
  if (amount === null || unit === null) return { kind: "unavailable", n: 1 };
  return unit === "credits" && basis === "provisional" ? { kind: unit, n: amount, provisional: true } : { kind: unit, n: amount };
}

function stepRow(step: PlannedStepView, ctx: PlanDialogContext, held: ReadonlySet<string>): PlanDialogRow {
  const kind = stepKind(step);
  const action: PlanRowAction = step.disposition === "reuse" ? "reuse" : held.has(step.nodeId) ? "held" : "run";
  return {
    nodeId: step.nodeId, label: ctx.labelOf(step.nodeId), kind, lane: { provider: step.lane.provider, model: step.lane.model, billing: step.lane.billing },
    action, estimate: action === "run" ? rowEstimate(step, kind) : null,
  };
}

const sendsToProvider = (step: PlannedStepView): boolean => step.disposition === "run";
const unpricedCredits = (step: PlannedStepView): boolean => sendsToProvider(step) && step.lane.billing === "credits" && step.estimate.amount === null;

/** Whether the "do not ask again" box is offered: one priced subscription image (plus the prompt call), nothing in doubt, nothing to spend. */
function dontAskKeyOf(plan: RunPlanView, rows: readonly PlanDialogRow[], blocked: PlanBlocked): string | null {
  const { byUnit, unavailableSteps } = plan.summary.estimate;
  const running = plan.steps.filter(sendsToProvider);
  const single = rows.filter((row) => row.action === "run" && row.kind === "image").length === 1 && byUnit.images === 1;
  const subscriptionOnly = running.every((step) => step.lane.billing === "subscription");
  if (blocked !== null || !single || !subscriptionOnly || byUnit.credits || unavailableSteps !== 0 || rows.some((row) => row.kind === "review")) return null;
  return running.map((step) => `${stepKind(step)}:${step.lane.provider}:${step.lane.model}:${step.lane.billing}`).sort().join("|");
}

/** Steps the server could not price, less a review step: it spends nothing, so "no price" would be a false alarm there. */
function unpricedSteps(plan: RunPlanView, rows: readonly PlanDialogRow[]): number {
  const review = plan.steps.filter((step, index) => sendsToProvider(step) && step.estimate.amount === null && rows[index]?.kind === "review").length;
  return Math.max(0, plan.summary.estimate.unavailableSteps - review);
}

type CreditsVerdict = Pick<PlanDialogModel, "balance" | "shortfall"> & { blocked: PlanBlocked };
const NO_VERDICT: CreditsVerdict = { blocked: null, balance: null, shortfall: null };

/** The plan's credit steps against the user's credits. Without a source for either, no verdict is given and nothing is shown. */
function creditsVerdict(spends: boolean, need: number, ctx: Pick<PlanDialogContext, "signedIn" | "balance">): CreditsVerdict {
  const none = NO_VERDICT;
  if (!spends) return none;
  if (ctx.balance?.creditPending) return { ...none, blocked: "creditSoon" };
  if (ctx.signedIn === false) return { ...none, blocked: "signInRequired" };
  const have = ctx.balance;
  if (!have) return none;
  if (have.creditAccess === false) return { ...none, blocked: "creditBetaRequired" };
  if (have.unknown) return { ...none, blocked: "creditsUnknown" };
  // Before the balance: credits that cannot be spent without agreeing are not offered as "not enough" with a way to buy more.
  if (have.consentMissing) return { ...none, blocked: "consentRequired" };
  if (have.available >= need) return { ...none, balance: { have: have.available, after: have.available - need } };
  const neverPaid = have.available === 0 && !have.plan?.active && !have.plan?.everGranted && !have.hasGrants && !have.beta;
  return { blocked: neverPaid ? "noPlan" : "insufficientCredits", balance: null, shortfall: { need, have: have.available, balance: have } };
}

function offlineAccountsOf(plan: RunPlanView): ("chatgpt" | "grok")[] {
  return (plan.accounts ?? []).filter((entry) => entry.ready === false).map((entry) => entry.account).filter((account, index, all) => all.indexOf(account) === index);
}

function blockedBeforeCredits(plan: RunPlanView, rows: readonly PlanDialogRow[]): PlanBlocked {
  if (rows.some((row) => row.action === "held")) return "held";
  if (offlineAccountsOf(plan).length > 0) return "accountOffline";
  return plan.steps.some(unpricedCredits) ? "credits-unpriced" : null;
}

/** The plan dialog's model for a server plan (a dry run). Pure: the same plan and context give the same words and numbers. */
export function planDialogModel(plan: RunPlanView, ctx: PlanDialogContext): PlanDialogModel {
  const held = new Set(ctx.heldNodeIds ?? []);
  const rows: PlanDialogRow[] = [
    ...plan.steps.map((step) => stepRow(step, ctx, held)),
    ...plan.unchanged.map((entry): PlanDialogRow => ({
      nodeId: entry.nodeId, label: ctx.labelOf(entry.nodeId), kind: ctx.kindOf?.(entry.nodeId) ?? null, lane: null, action: "unchanged", estimate: null,
    })),
  ];
  const { byUnit, spend } = plan.summary.estimate;
  const count = (action: PlanRowAction): number => rows.filter((row) => row.action === action).length;
  const spendsCredits = plan.steps.some((step) => sendsToProvider(step) && step.lane.billing === "credits");
  // A plan stopped for a reason of its own gets no balance line: a quote that leaves out the unpriced step would show a false "after".
  const stopped = blockedBeforeCredits(plan, rows);
  const credits = stopped ? NO_VERDICT : creditsVerdict(spendsCredits, byUnit.credits ?? 0, ctx);
  const need = byUnit.credits ?? 0;
  const overRunCap = spendsCredits && !stopped && !credits.blocked && ctx.runCap != null && need > ctx.runCap ? { cap: ctx.runCap, need } : null;
  const blocked = stopped ?? credits.blocked ?? (overRunCap ? "overRunCap" : null);
  const dontAskKey = dontAskKeyOf(plan, rows, blocked);
  const provisional = spendsCredits && (plan.summary.estimate.provisionalSteps ?? 0) > 0;
  const model: PlanDialogModel = {
    variant: "plan", lead: ctx.lead ?? null, notice: ctx.changed ? "changed" : null, planHash: plan.planHash,
    counts: { run: count("run"), reuse: count("reuse"), unchanged: count("unchanged"), held: count("held") },
    rows,
    totals: {
      images: byUnit.images ?? 0, text: byUnit.text ?? 0, credits: byUnit.credits ?? 0, unavailable: unpricedSteps(plan, rows),
      creditsDevQuote: plan.steps.some((step) => sendsToProvider(step) && step.estimate.unit === "credits" && isDevQuoteSource(step.estimate.source)),
      // 잠정 가격은 시작일 뿐이라 '이 금액 이하'로 말하지 않는다.
      creditsUpperBound: !provisional && plan.steps.some((step) => sendsToProvider(step) && step.estimate.unit === "credits" && step.estimate.basis === "upper-bound"),
    },
    needsSpendCap: spendsCredits && !provisional, provisional,
    spendCapMin: spend, spendCapDefault: spend, presentation: "full",
    blocked, offlineAccounts: offlineAccountsOf(plan), spendsCredits, balance: credits.balance, shortfall: credits.shortfall, overRunCap, allowDontAsk: dontAskKey !== null, dontAskKey,
    warnings: ctx.warnings ?? [], settings: ctx.settings ?? [],
    info: ctx.showPlanInfo ? { planHash: plan.planHash.slice(0, 12), template: ctx.template ? `${ctx.template.id}@${ctx.template.version}` : null } : null,
  };
  return { ...model, presentation: presentationOf(model) };
}

/** The dialog's own second look: after a sign-in or another read, the same plan against what the credit plan says now. */
export function withCreditContext(model: PlanDialogModel, ctx: Pick<PlanDialogContext, "signedIn" | "balance" | "runCap">): PlanDialogModel {
  const need = model.totals.credits;
  const credits = creditsVerdict(model.spendsCredits, need, ctx);
  const overRunCap = !credits.blocked && ctx.runCap != null && need > ctx.runCap ? { cap: ctx.runCap, need } : null;
  return { ...model, ...credits, overRunCap, blocked: credits.blocked ?? (overRunCap ? "overRunCap" : null) };
}

/**
 * What a yes sends back, or null while the run cannot be confirmed: something blocks the plan, or a plan with a provisional price has not
 * had its estimate acknowledged (it sends no ceiling at all). The ceiling is the plan's own (`spendCapDefault`) and is sent only for a plan
 * that spends credits at firm prices: the confirm button is the approval of it, and there is no field to type another. The "don't ask again"
 * box is kept only where it is offered.
 */
export function planOutcome(model: PlanDialogModel, dontAsk: boolean, provisionalAck = false): PlanDialogOutcome | null {
  if (model.blocked !== null || (model.provisional && !provisionalAck)) return null;
  return { spendCap: model.needsSpendCap ? model.spendCapDefault : null, dontAsk: model.allowDontAsk && dontAsk };
}
