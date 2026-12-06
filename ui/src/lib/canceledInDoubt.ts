import { cancelInflight, type CancelOutcome } from "./api-inflight";
import { JOB_TRACKING_TIMEOUT_MESSAGE } from "./errorCodes";

/**
 * A cancel that came after the request was submitted is not "canceled": the provider may have done the work. The server
 * says so in its answer to the cancel (the ledger turned the attempt into unknown); this turns that answer into the error
 * the generate call ends with, so the screen shows "result needs checking" at once instead of its usual idle state.
 */
export type CanceledInDoubtError = Error & { code: "CANCELED_AFTER_SUBMIT"; outcome: "unknown"; runId: string; attemptId?: string; cancel: CancelOutcome };

export function isCanceledInDoubt(error: unknown): error is CanceledInDoubtError {
  return error instanceof Error && (error as { code?: unknown }).code === "CANCELED_AFTER_SUBMIT";
}

/**
 * Cancels the job and answers with the error the aborted call should end with: `fallback` (a plain abort) unless the
 * ledger says the request had been submitted.
 */
export async function cancelAndExplain(requestId: string, fallback: Error): Promise<Error> {
  try {
    const answer = await cancelInflight(requestId);
    const cancel = answer.cancel;
    if (cancel?.outcome !== "unknown") return fallback;
    const error = new Error(JOB_TRACKING_TIMEOUT_MESSAGE) as CanceledInDoubtError;
    error.code = "CANCELED_AFTER_SUBMIT";
    error.outcome = "unknown";
    error.runId = cancel.runId;
    const hold = cancel.holds[0];
    if (hold) error.attemptId = hold.attemptId;
    error.cancel = cancel;
    return error;
  } catch {
    return fallback;
  }
}
