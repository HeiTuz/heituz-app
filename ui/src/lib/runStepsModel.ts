import type { RunView, StepView } from "../../../shared/run/view";
import { FORM_NODES } from "./basicImageForm";
import { stepOutcome } from "./nodeRunPlan";
import { USER_REJECTED_CODE } from "./reviewHold";

/**
 * What the create form's step bar says about a run, as a pure function of the ledger's view of it. The bar has two rows, the
 * prompt step (MPW) and the image step, and each is in one state and states one thing about cost once it has settled.
 *
 * Cost is only ever said as far as the ledger knows it:
 *  - a step in doubt says "check whether it was billed"; it never says 0 or confirmed,
 *  - a credits step says an estimate, because the run view carries no settled credit amount; one in doubt says
 *    its credits may be on temporary hold (`runCreditOutcome`, which the line under the form states with the balance),
 *  - a step that failed, was skipped or has not finished says nothing about cost.
 */

export type RunStepId = "mpw" | "image" | "review";
export type RunStepState = "waiting" | "running" | "done" | "skipped" | "bypassed" | "failed" | "unknown" | "dismissed" | "awaiting" | "canceled";
export type RunStepChargeKind = "subscription" | "text" | "creditsEstimated" | "reused" | "bypassed" | "unknown";

export interface RunStepCharge {
  readonly kind: RunStepChargeKind;
  /** Images, text calls or credits, for the kinds that count something. */
  readonly n?: number;
}

export interface RunStepRow {
  readonly id: RunStepId;
  readonly state: RunStepState;
  readonly charge: RunStepCharge | null;
  /** What the prompt step wrote, for the folded "show the refined prompt". Never part of an export or of image metadata. */
  readonly refinedPrompt: string | null;
}

const PROMPT_STEP_TYPE = "mpw.enhance";
const REVIEW_STEP_TYPE = "review";

/** The step took the result of an earlier succeeded attempt instead of calling anything. */
export const stepWasReused = (step: StepView): boolean => step.disposition === "reuse" || step.reuse.applied || step.reusedFromAttemptId !== null;

/** The prompt step is off for this run when the bindings say so: a template plan has no prompt step at all then. */
export function mpwBypassed(run: RunView): boolean {
  return run.provenance?.bindings?.mpwEnabled === false;
}

const promptStepOf = (run: RunView): StepView | undefined => run.steps.find((step) => step.nodeType === PROMPT_STEP_TYPE || step.nodeId === FORM_NODES.mpw);
const reviewStepOf = (run: RunView): StepView | undefined => run.steps.find((step) => step.nodeType.includes(REVIEW_STEP_TYPE));
const imageStepOf = (run: RunView): StepView | undefined =>
  run.steps.find((step) => step.nodeId === FORM_NODES.image) ?? run.steps.find((step) => step !== promptStepOf(run) && step !== reviewStepOf(run));

/** The state of a step that has not settled: nothing sent yet, working, or waiting for the user's decision. */
function movingState(step: StepView): RunStepState {
  if (step.state === "awaiting_user") return "awaiting";
  return step.state === "submitting" || step.state === "accepted" ? "running" : "waiting";
}

function stateOf(step: StepView | undefined): RunStepState {
  if (!step) return "waiting";
  switch (stepOutcome(step)) {
    case "done": return "done";
    case "doubt": return "unknown";
    case "dismissed": return "dismissed";
    case "failed": return "failed";
    case "skipped": return "skipped";
    case "canceled": return "canceled";
    case "working": return movingState(step);
  }
}

const succeededCount = (step: StepView): number => step.attempts.filter((attempt) => attempt.state === "succeeded").length;

/** The images the step's own attempt made (a multi-image call lists them all; a single one lists its result). */
function imagesMade(step: StepView): number {
  const attempt = step.attempts.filter((entry) => entry.state === "succeeded").at(-1);
  return Math.max(1, attempt?.results.length ?? 0);
}

/** What a succeeded step used, in the unit its estimate was made in. A unit the ledger cannot name is not guessed. */
function usedBy(step: StepView, prompt: boolean): RunStepCharge | null {
  if (stepWasReused(step)) return { kind: "reused" };
  if (prompt) return { kind: "text", n: Math.max(1, succeededCount(step)) };
  const estimate = step.estimate;
  if (estimate?.unit === "images") return { kind: "subscription", n: imagesMade(step) };
  if (estimate?.unit === "credits" && estimate.amount !== null) return { kind: "creditsEstimated", n: estimate.amount };
  return null;
}

function chargeOf(state: RunStepState, step: StepView | undefined, prompt: boolean): RunStepCharge | null {
  if (state === "bypassed") return { kind: "bypassed" };
  // A dismissed step is still a request that may have been billed: closing it from the list does not say what it cost.
  if (state === "unknown" || state === "dismissed") return { kind: "unknown" };
  return state === "done" && step ? usedBy(step, prompt) : null;
}

const refinedOf = (state: RunStepState, step: StepView | undefined): string | null => {
  const text = state === "done" ? step?.resultText?.trim() : "";
  return text ? text : null;
};

function promptRow(run: RunView): RunStepRow {
  if (mpwBypassed(run)) return { id: "mpw", state: "bypassed", charge: { kind: "bypassed" }, refinedPrompt: null };
  const step = promptStepOf(run);
  const state = stateOf(step);
  return { id: "mpw", state, charge: chargeOf(state, step, true), refinedPrompt: refinedOf(state, step) };
}

function imageRow(run: RunView): RunStepRow {
  const step = imageStepOf(run);
  const state = stateOf(step);
  return { id: "image", state, charge: chargeOf(state, step, false), refinedPrompt: null };
}

/** The review step's row, for a run that has one. The user's "stop" is the user's own choice, so it reads as stopped, not as a failure. */
function reviewRow(run: RunView): RunStepRow | null {
  const step = reviewStepOf(run);
  if (!step) return null;
  const stopped = step.state === "failed" && step.attempts.at(-1)?.reasonCode === USER_REJECTED_CODE;
  return { id: "review", state: stopped ? "canceled" : stateOf(step), charge: null, refinedPrompt: null };
}

/** The rows of the bar, prompt step first, the image step, and the review step when the run has one. A run not seen yet is two waiting rows. */
export function runStepRows(run: RunView): readonly RunStepRow[] {
  const review = reviewRow(run);
  return review ? [promptRow(run), imageRow(run), review] : [promptRow(run), imageRow(run)];
}

/**
 * What a run said about credits, for the line under the form after it: the credits an image step that finished is estimated to have used, or `held`
 * for a credit step in doubt (its credits may still be on temporary hold until the result is checked). A step that failed, was skipped or was
 * reused says nothing about cost, and neither does a run of the user's own account.
 */
export type RunCreditOutcome = { readonly kind: "used"; readonly n: number } | { readonly kind: "held" };

export function runCreditOutcome(run: RunView): RunCreditOutcome | null {
  const step = imageStepOf(run);
  if (!step || step.estimate?.unit !== "credits") return null;
  const state = stateOf(step);
  if (state === "unknown" || state === "dismissed") return { kind: "held" };
  const charge = state === "done" ? usedBy(step, false) : null;
  return charge?.kind === "creditsEstimated" ? { kind: "used", n: charge.n ?? 0 } : null;
}

/** How a prompt node of the graph reads after a run: the chip it wears, or none. */
export type PromptNodeChip = "run" | "reused" | "bypassed";

export interface PromptNodeChipSource {
  readonly mpwEnabled?: boolean;
  readonly authModelNode?: boolean;
  readonly workflowPhase?: "preparing" | "ready" | "error" | "canceled";
  readonly workflowOrigin?: "run" | "reused";
}

/** Off wins (the node passes its input through), then what the last run did with it. A node that has not finished wears none. */
export function promptNodeChip(data: PromptNodeChipSource): PromptNodeChip | null {
  if (data.mpwEnabled === false && !data.authModelNode) return "bypassed";
  if (data.workflowPhase !== "ready") return null;
  return data.workflowOrigin === "reused" ? "reused" : "run";
}
