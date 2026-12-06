import type { RunView, StepView } from "../../../shared/run/view";

/**
 * A step that waits for the user's decision (a review step, `awaiting_user` in the ledger), as the screens that list what needs
 * the user's attention know it. Nothing is in flight while it waits and nothing was sent for it: the user answers "continue"
 * or "stop", or cancels the run. A run the app restarted while it waited is canceled by recovery and cannot be revived: the same
 * attempt is never brought back, the work has to be planned again, and the row says so.
 */

/** The reason code recovery gives the canceled attempt of a review step that was waiting when the app stopped. */
export const REVIEW_RESTARTED_CODE = "ENGINE_RESTARTED_WHILE_AWAITING_USER";

/** The reason code of a review step the user stopped. */
export const USER_REJECTED_CODE = "USER_REJECTED";

export interface ReviewSubject {
  /** `runId:stepId`, the key of the row and of the "an answer is on its way" guard. */
  readonly key: string;
  readonly runId: string;
  readonly requestId: string;
  readonly stepId: string;
  readonly attemptId: string;
  /** The create form's template run, or a run of the graph; it picks the label of the sheet's entry. */
  readonly source: "create" | "node";
  /** The user's own prompt of a form run, to name the request by; null when the run has none. */
  readonly prompt: string | null;
  /** The app restarted while the step waited: the run was canceled and the row only says so. */
  readonly restarted: boolean;
}

const attemptOf = (step: StepView) => step.attempts.at(-1);

/** The step of a run that waits for the user's decision, if any. */
export const awaitingStepOf = (run: RunView): StepView | undefined => run.steps.find((step) => step.state === "awaiting_user");

/** The step of a run whose wait was cut off by an app restart, if any. */
export const restartedStepOf = (run: RunView): StepView | undefined =>
  run.steps.find((step) => step.state === "canceled" && attemptOf(step)?.reasonCode === REVIEW_RESTARTED_CODE);

function promptOf(run: RunView): string | null {
  const prompt = run.provenance?.bindings?.prompt;
  return typeof prompt === "string" && prompt ? prompt.slice(0, 500) : null;
}

/** What the screens show for the run's review step (waiting, or cut off by a restart); null for a run with neither. */
export function reviewSubjectOf(run: RunView): ReviewSubject | null {
  const waiting = awaitingStepOf(run);
  const step = waiting ?? restartedStepOf(run);
  if (!step) return null;
  return {
    key: `${run.runId}:${step.stepId}`, runId: run.runId, requestId: run.requestId, stepId: step.stepId, attemptId: attemptOf(step)?.attemptId ?? "",
    source: run.source === "template" ? "create" : "node", prompt: promptOf(run), restarted: waiting === undefined,
  };
}

/** The runs that wait for the user, newest first as the ledger lists them. A run that is over is not listed. */
export function waitingReviewsOf(runs: readonly RunView[]): ReviewSubject[] {
  return runs.flatMap((run) => {
    const subject = awaitingStepOf(run) ? reviewSubjectOf(run) : null;
    return subject ? [subject] : [];
  });
}

/** How long after the cancel a restarted review is still new: recovery runs when the app starts, so only a fresh one is the restart's. */
export const RESTART_NOTICE_MS = 10 * 60_000;

/**
 * The newest run of the create form whose review wait an app restart cut off a moment ago, for the step bar to say so after the app
 * is opened again. The bar is the form's: a graph run cut off the same way is not shown there, the form cannot plan it again.
 */
export function recentRestartedRun(runs: readonly RunView[], now: number): RunView | null {
  const fresh = runs.filter((run) => run.source === "template" && restartedStepOf(run) !== undefined && now - run.updatedAt <= RESTART_NOTICE_MS);
  return fresh.reduce<RunView | null>((newest, run) => (newest === null || run.updatedAt > newest.updatedAt ? run : newest), null);
}

/** Whether the user stopped the run at its review step (their own choice, not a failure of the run). */
export const stoppedByUser = (run: RunView): boolean =>
  run.steps.some((step) => step.state === "failed" && attemptOf(step)?.reasonCode === USER_REJECTED_CODE);
