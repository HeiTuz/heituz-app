import type { RunView, StepView } from "../../../shared/run/view";
import type { PlannedStepView, RunPlanView } from "./api-runs";
import { awaitingStepOf } from "./reviewHold";
import { planDialogModel, type PlanBalance, type PlanDialogModel } from "./runPlanDialogModel";

/**
 * The two questions asked before a review step is answered. "Continue" shows what the rest of the run will send and what it may
 * cost (the same table and totals as a plan, for the steps that have not been sent) and is the only one that can spend; "stop" is a
 * short confirmation with no cost block, because rejecting sends nothing. Pure: the same run and context give the same words and numbers.
 */

export interface ReviewDialogModel {
  readonly variant: "review";
  readonly decision: "approve" | "reject";
  /** The steps that run after the answer, as a plan. Null for "stop". */
  readonly plan: PlanDialogModel | null;
}

export interface ContinueContext {
  /** The name the user knows a step by. */
  readonly labelOf: (step: StepView) => string;
  /** Who pays for a lane, from the capability list; null when it is not known (then the estimate decides, and an unpriced step counts as credits). */
  readonly billingOf?: (provider: string, model: string) => string | null;
  /** Whether the user is signed in to HeiTuz, and their credits. Missing: no source, so the dialog judges nothing (never a zero). */
  readonly signedIn?: boolean | undefined;
  readonly balance?: PlanBalance | null | undefined;
}

export const rejectDialogModel = (): ReviewDialogModel => ({ variant: "review", decision: "reject", plan: null });

/** The steps "continue" would send: the ones the ledger has planned and not yet sent, other than the review step itself. */
export const remainingStepsOf = (run: RunView): StepView[] => run.steps.filter((step) => step.state === "planned");

/**
 * Who pays for a step. The capability list is asked first. Without an entry, the estimate speaks: only a priced image or text call
 * is the user's own account (the server prices nothing else that way). A step with no price and no known lane is read as credits,
 * so that "continue" stays off ("no price") instead of opening as an account step; a review step spends nothing.
 */
function laneBilling(step: StepView, ctx: ContinueContext): string {
  const attempt = step.attempts.at(-1);
  const known = attempt ? ctx.billingOf?.(attempt.provider, attempt.model) ?? null : null;
  if (known) return known;
  if (step.nodeType.includes("review")) return "subscription";
  const { unit, amount } = step.estimate ?? { unit: null, amount: null };
  return amount !== null && (unit === "images" || unit === "text") ? "subscription" : "credits";
}

function plannedOf(step: StepView, ctx: ContinueContext): PlannedStepView {
  const attempt = step.attempts.at(-1);
  return {
    stepId: step.stepId, ordinal: step.ordinal, nodeId: step.nodeId, nodeType: step.nodeType, requestId: step.requestId ?? "", attemptId: attempt?.attemptId ?? null,
    disposition: step.disposition, dependsOn: [...step.dependsOn], inputsFinal: true, inputHash: step.inputHash,
    estimate: step.estimate ?? { unit: null, amount: null, source: "none" },
    lane: { provider: attempt?.provider ?? "", model: attempt?.model ?? "", billing: laneBilling(step, ctx) }, reuse: step.reuse, inputs: [],
  };
}

function summaryOf(steps: readonly PlannedStepView[]): RunPlanView["summary"] {
  const sending = steps.filter((step) => step.disposition === "run");
  const byUnit: Record<string, number> = {};
  for (const step of sending) {
    const { unit, amount } = step.estimate;
    if (unit !== null && amount !== null) byUnit[unit] = (byUnit[unit] ?? 0) + amount;
  }
  const provisionalSteps = sending.filter((step) => step.estimate.basis === "provisional").length;
  return {
    run: sending.length, reuse: steps.length - sending.length, unchanged: 0,
    estimate: {
      byUnit, spend: (byUnit.images ?? 0) + (byUnit.credits ?? 0), unavailableSteps: sending.filter((step) => step.estimate.amount === null).length,
      ...(provisionalSteps > 0 ? { provisionalSteps } : {}),
    },
  };
}

/**
 * The question before "continue": what is left of the run and what it may use. A credits step the balance does not cover blocks
 * the answer (the dialog's confirm button stays off), the same verdict a plan gets. The run's spend ceiling was set when it was
 * started, so none is asked for here.
 */
export function continueDialogModel(run: RunView, ctx: ContinueContext): ReviewDialogModel {
  const steps = remainingStepsOf(run).map((step) => plannedOf(step, ctx));
  const labels = new Map(run.steps.map((step) => [step.nodeId, ctx.labelOf(step)]));
  const plan: RunPlanView = { requestId: run.requestId, mode: "upstream", planHash: run.planHash, summary: summaryOf(steps), unchanged: [], spendCap: run.spendCap, steps };
  const model = planDialogModel(plan, {
    labelOf: (nodeId) => labels.get(nodeId) ?? nodeId, heldNodeIds: [],
    ...(ctx.signedIn === undefined ? {} : { signedIn: ctx.signedIn }), ...(ctx.balance === undefined ? {} : { balance: ctx.balance }),
  });
  return { variant: "review", decision: "approve", plan: { ...model, needsSpendCap: false, allowDontAsk: false, dontAskKey: null } };
}

/** Whether the run still has a step to answer; the question is not asked over a step someone else already answered. */
export const isWaitingForAnswer = (run: RunView | null): boolean => run !== null && awaitingStepOf(run) !== undefined;
