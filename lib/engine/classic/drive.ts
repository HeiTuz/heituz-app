import { isJobCanceled } from "../../inflight.js";
import type { AttemptOutcome, DispatchIo, RunCore } from "../core.js";
import type { AttemptRecord } from "../records.js";
import type { ResultToCommit } from "../resultCommit.js";

/**
 * Runs one classic attempt through the ledger. The caller supplies what the attempt does with the provider
 * (`dispatch`: call it, post-process what came back, return the files to publish); the ledger side - `submitting` is
 * committed before the first byte leaves, the result is published atomically, every failure is settled as failed,
 * unknown or canceled - is the engine's.
 */

export interface ClassicDriveInput {
  readonly core: RunCore;
  readonly attempt: AttemptRecord;
  /** The job the request is tracked under (the cancel flag is read from it). */
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly generatedDir: string;
  /** Re-attach to a task the provider already accepted (KIE) instead of submitting. */
  readonly resume?: boolean | undefined;
  /** The attempt was already started (`core.start`), because the call needed preparing between starting and sending. */
  readonly started?: boolean | undefined;
  readonly dispatch: (io: DispatchIo) => Promise<ResultToCommit>;
}

export function driveClassicAttempt(input: ClassicDriveInput): Promise<AttemptOutcome> {
  return input.core.drive({ attemptId: input.attempt.id, driver: { dispatch: input.dispatch }, signal: input.signal,
    isCanceled: () => isJobCanceled(input.requestId), generatedDir: input.generatedDir, resume: Boolean(input.resume), started: Boolean(input.started) });
}

/** The ledger cannot say the provider produced nothing: unknown, an accepted task only waiting to be looked up, or a result received and not yet stored. */
export function isInDoubt(outcome: AttemptOutcome): boolean {
  return outcome.state === "unknown" || outcome.state === "accepted" || outcome.state === "commit-pending";
}

/** What an error payload says about an attempt whose outcome is in doubt: which attempt, so the client can look again. */
export function doubtFields(outcome: AttemptOutcome): Record<string, unknown> {
  return {
    outcome: "unknown", runId: outcome.attempt.runId, attemptId: outcome.attempt.id, state: outcome.attempt.status,
    intentKey: typeof outcome.attempt.requestSnapshot.nodeId === "string" ? outcome.attempt.requestSnapshot.nodeId : null,
    stage: outcome.attempt.stage, reasonCode: outcome.attempt.reasonCode,
  };
}
