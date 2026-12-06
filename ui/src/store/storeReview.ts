import { listRunsInStates } from "../lib/api-template-runs";
import { getRunByRequestId, postStepRespond, type RunView, type StepDecision } from "../lib/api-runs";
import { FORM_NODES } from "../lib/basicImageForm";
import { askConfirm } from "../lib/confirmQueue";
import { capabilityForSelection } from "../lib/modelCapabilitySelectors";
import { isWaitingForAnswer, continueDialogModel, rejectDialogModel, type ContinueContext, type ReviewDialogModel } from "../lib/reviewDialogModel";
import { awaitingStepOf, recentRestartedRun, reviewSubjectOf, waitingReviewsOf, type ReviewSubject } from "../lib/reviewHold";
import { t } from "../i18n";
import { useFormRunStore, type FormRunState } from "./formRunState";
import type { StoreGet } from "./storeTypes";

/**
 * Answering a review step ("continue" or "stop"). The question comes first (continue shows what the rest of the run will send and
 * may cost; stop says what it skips), and the answer is posted once: the buttons are off from the moment the question opens until the
 * server has answered, and a second press for the same step does nothing even if it gets past the buttons. What happens next is read from
 * the ledger; the bar and the sheet only show the state, there is no confirmation toast.
 */

/** What asks the question and brings back the user's yes. */
export type ReviewAsk = (model: ReviewDialogModel) => Promise<boolean>;

/** The user's credits, for the "continue" question. There is no source before the credit server exists (P6a), and then nothing is judged. */
export type ReviewContext = Pick<ContinueContext, "signedIn" | "balance">;

/** Steps whose question is open or whose answer is on its way. A press while one is listed here is dropped. */
const answering = new Set<string>();

const patch = (change: Partial<FormRunState>): void => useFormRunStore.setState(change);

function markResponding(key: string, on: boolean): void {
  const rest = useFormRunStore.getState().responding.filter((entry) => entry !== key);
  patch({ responding: on ? [...rest, key] : rest });
}

/** The runs that wait for the user, kept for the sheet and the rail. Unchanged lists are not written again. */
export function setWaitingReviews(runs: readonly RunView[]): void {
  const reviews = waitingReviewsOf(runs);
  if (JSON.stringify(reviews) !== JSON.stringify(useFormRunStore.getState().reviews)) patch({ reviews });
}

/**
 * A run this window is following has just been read: when it reached a review step (or left it) the list changes without waiting for
 * the next full refresh, which only runs on boot, a resync and the end of a follow (a run waiting for an answer is still being followed).
 */
export function noteRunReview(run: RunView): void {
  const current = useFormRunStore.getState().reviews;
  const subject = awaitingStepOf(run) ? reviewSubjectOf(run) : null;
  const known = current.find((entry) => entry.runId === run.runId);
  if (subject ? known?.key === subject.key : !known) return;
  patch({ reviews: [...current.filter((entry) => entry.runId !== run.runId), ...(subject ? [subject] : [])] });
}

/** Runs the user put away from the step bar, so a later read does not bring their restart notice back. */
const putAway = new Set<string>();
export const notePutAway = (runId: string): void => { putAway.add(runId); };

/**
 * A run canceled by the app's restart is over (failed), so no list of waiting runs holds it, and a window opened after the restart
 * has no run in memory. The step bar is where the notice belongs, so when it is empty it is given the run the restart just canceled.
 */
export async function showRestartedReview(now: number = Date.now()): Promise<void> {
  if (useFormRunStore.getState().run !== null) return;
  const runs = (await listRunsInStates(["failed", "canceled"], 20)).filter((run) => !putAway.has(run.runId));
  const restarted = recentRestartedRun(runs, now);
  if (restarted && useFormRunStore.getState().run === null) patch({ run: restarted });
}

const labelOfStep = (step: RunView["steps"][number]): string =>
  t(step.nodeId === FORM_NODES.mpw ? "runPlan.kind.mpw" : step.nodeType.includes("review") ? "runPlan.kind.review" : "runPlan.kind.image");

/** The step no longer waits: the run as the ledger has it now (null when the ledger has no such run). */
interface NoLongerWaiting { readonly run: RunView | null }

/** The question for this answer. "Continue" is built from the run as the ledger has it now, never from what the row showed a while ago. */
async function questionFor(subject: ReviewSubject, decision: StepDecision, get: StoreGet, context: ReviewContext): Promise<ReviewDialogModel | NoLongerWaiting> {
  if (decision === "reject") return rejectDialogModel();
  const run = await getRunByRequestId(subject.requestId);
  if (!isWaitingForAnswer(run)) return { run: run ?? null };
  return continueDialogModel(run as RunView, { labelOf: labelOfStep, billingOf: billingOfLane(get), ...context });
}

/** Who pays for a lane, as the capability list says; null while the list is not loaded or the lane is not in it. */
const billingOfLane = (get: StoreGet) => (provider: string, model: string): string | null => {
  const state = get();
  return state.modelCapabilities ? capabilityForSelection(state.modelCapabilities, { provider, model, imageToolModel: undefined }, state.provider)?.billing ?? null : null;
};

const errorCodeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** The ledger has the final word after an answer: the bar shows the run as it is now, and the list of waiting runs is read again. */
async function settleAfterAnswer(subject: ReviewSubject, answered: RunView | null, get: StoreGet): Promise<void> {
  const shown = useFormRunStore.getState().run;
  if (answered && shown?.requestId === answered.requestId) patch({ run: answered });
  patch({ reviews: useFormRunStore.getState().reviews.filter((entry) => entry.key !== subject.key) });
  await get().refreshTemplateHolds();
}

/**
 * Asks the question and, on a yes, posts the answer once. A no (cancel, Escape, a click outside) sends nothing. A step that is no
 * longer waiting (someone answered it, or the run ended) is said so, nothing is posted, and its row leaves the lists.
 */
export async function respondToReviewImpl(
  subject: ReviewSubject, decision: StepDecision, get: StoreGet, ask: ReviewAsk = askConfirm, context: ReviewContext = {},
): Promise<void> {
  if (subject.restarted || answering.has(subject.key)) return;
  answering.add(subject.key);
  markResponding(subject.key, true);
  try {
    const question = await questionFor(subject, decision, get, context);
    if ("run" in question) {
      // Someone else answered, or the run ended: say so, and take the row (and the bar's memory of the wait) from the ledger's word.
      get().showToast(t("review.alreadyAnswered"), true);
      await settleAfterAnswer(subject, question.run, get);
      return;
    }
    if (!await ask(question)) return;
    const answer = await postStepRespond(subject.runId, subject.stepId, decision);
    await settleAfterAnswer(subject, answer.run, get);
  } catch (error) {
    get().showToast(t(errorCodeOf(error) === "STEP_NOT_AWAITING_USER" ? "review.alreadyAnswered" : "review.failed"), true);
    await get().refreshTemplateHolds();
  } finally {
    answering.delete(subject.key);
    markResponding(subject.key, false);
  }
}
