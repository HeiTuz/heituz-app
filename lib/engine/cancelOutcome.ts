import type Database from "better-sqlite3";
import { attemptOfJobRequest, listAttempts } from "./ledger.js";
import { isReconcilable } from "./runView.js";
import type { AttemptRecord } from "./records.js";

/**
 * What a cancel did to the work behind a job, for the answer to `DELETE /api/inflight/:id`.
 *
 * The cancel itself is immediate (the job is marked canceled and its request aborted); what the ledger makes of the attempts
 * follows a moment later, when each driver notices the abort. The client that pressed "cancel" must not be told "it is
 * canceled" while the attempt is about to become unknown: once a request has been submitted, the provider may have done
 * the work, and the node or composer has to show "result needs checking" at once, not after the next failed generate.
 *
 *   canceled    nothing had been submitted; nothing can have been billed
 *   unknown     something was submitted: the outcome is in doubt (the attempt is, or is about to be, unknown or parked)
 *   succeeded   the provider's answer arrived before the cancel did; the result was kept
 */

export interface CancelOutcome {
  readonly runId: string;
  readonly outcome: "canceled" | "unknown" | "succeeded";
  /** False when the attempts had not all settled by the time the answer had to be given; the outcome is then the one they are heading for. */
  readonly settled: boolean;
  /** The attempts in doubt, with what "look again" needs. */
  readonly holds: ReadonlyArray<{ attemptId: string; requestId: string | null; state: string; stage: string | null; reasonCode: string | null; reconcilable: boolean }>;
}

const OPEN = new Set(["planned", "submitting", "accepted", "awaiting_user"]);

function inDoubt(attempt: AttemptRecord): boolean {
  if (attempt.status === "unknown") return true;
  return (attempt.status === "accepted" || attempt.status === "submitting") && (attempt.stage === "resume-pending" || attempt.stage === "commit-failed");
}

/** An open attempt that has been submitted will end unknown (or succeed with a result already on its way) after a cancel. */
function headingForDoubt(attempt: AttemptRecord): boolean {
  return OPEN.has(attempt.status) && attempt.submittedAt !== null && !inDoubt(attempt);
}

function attemptsOf(db: Database.Database, jobId: string): AttemptRecord[] {
  const found = attemptOfJobRequest(db, jobId);
  return found ? listAttempts(db, { runId: found.run.id }) : [];
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Looks at the attempts behind a job until they have settled (or `waitMs` has passed) and says what the cancel came to.
 * Null when the job has no run in the ledger (a job that never reached it, or a different kind of job).
 */
export async function describeCancel(db: Database.Database, jobId: string, waitMs = 2000): Promise<CancelOutcome | null> {
  const first = attemptOfJobRequest(db, jobId);
  if (!first) return null;
  const deadline = Date.now() + waitMs;
  let attempts = attemptsOf(db, jobId);
  while (attempts.some((attempt) => OPEN.has(attempt.status) && !inDoubt(attempt)) && Date.now() < deadline) {
    await sleep(20);
    attempts = attemptsOf(db, jobId);
  }
  const unsettled = attempts.some((attempt) => OPEN.has(attempt.status) && !inDoubt(attempt));
  const doubts = attempts.filter((attempt) => inDoubt(attempt) || headingForDoubt(attempt));
  const outcome = doubts.length > 0 ? "unknown" : attempts.some((attempt) => attempt.status === "succeeded") ? "succeeded" : "canceled";
  return {
    runId: first.run.id, outcome, settled: !unsettled,
    holds: doubts.map((attempt) => ({ attemptId: attempt.id, requestId: attemptOfJobRequestId(db, attempt), state: attempt.status === "submitting" || attempt.status === "accepted" ? "unknown" : attempt.status,
      stage: attempt.stage, reasonCode: attempt.reasonCode ?? (headingForDoubt(attempt) ? "CANCELED_AFTER_SUBMIT" : null), reconcilable: isReconcilable(attempt) })),
  };
}

function attemptOfJobRequestId(db: Database.Database, attempt: AttemptRecord): string | null {
  const row = db.prepare(`SELECT COALESCE(s.job_request_id, r.request_id) AS id FROM run_steps s JOIN runs r ON r.id = s.run_id WHERE s.id = ?`).get(attempt.stepId) as { id: string } | undefined;
  return row?.id ?? null;
}
