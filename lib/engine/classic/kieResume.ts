import { createDbKieTaskStore } from "../../kie/dbTaskStore.js";
import { isTerminalAttemptState } from "../../../shared/index.js";
import { finishJob } from "../../inflight.js";
import { logEvent } from "../../logger.js";
import type { RunCore } from "../core.js";
import { attemptOfJobRequest, getAttempt } from "../ledger.js";
import type { AttemptRecord, RunRecord } from "../records.js";
import { submitClassicRun, type ClassicSubmitInput } from "./submit.js";

/**
 * Re-attaches a classic KIE job whose task the provider already accepted. KIE keeps its own receipt (written before
 * createTask is called) and its client resumes with GET-only queries, so nothing here can submit again. The ledger
 * either has the run already (the app stopped mid-flight) or does not (a receipt from before the ledger existed); in
 * the second case the run is created directly in the accepted state from that receipt.
 */

export type ClassicResume = { readonly run: RunRecord; readonly attempt: AttemptRecord } | "settled" | "unavailable";

async function receiptTaskId(requestId: string): Promise<string | null> {
  return (await createDbKieTaskStore().read(requestId))?.taskId ?? null;
}

async function adopt(core: RunCore, requestId: string, run: RunRecord, attempt: AttemptRecord): Promise<ClassicResume> {
  if (isTerminalAttemptState(attempt.status)) {
    logEvent("engine", "kie_resume_skipped", { requestId, runId: run.id, state: attempt.status });
    // The ledger already settled this attempt; tell the registry the same thing so the restored job does not linger.
    finishJob(requestId, attempt.status === "succeeded"
      ? { status: "completed", httpStatus: 200 }
      : { canceled: attempt.status === "canceled", status: "error", httpStatus: attempt.status === "unknown" ? 409 : 500, errorCode: attempt.reasonCode ?? "ENGINE_RECOVERED" });
    return "settled";
  }
  const taskId = attempt.providerTaskId ?? await receiptTaskId(requestId);
  if (!taskId) return "unavailable";
  core.adopt(attempt.id);
  if (attempt.status === "submitting") core.markAccepted(attempt.id, taskId);
  return { run, attempt: getAttempt(core.db, attempt.id)! };
}

async function createFromReceipt(core: RunCore, requestId: string, submit: ClassicSubmitInput): Promise<ClassicResume> {
  const taskId = await receiptTaskId(requestId);
  if (!taskId) return "unavailable";
  const outcome = await submitClassicRun({ ...submit, adoptsAcceptedTask: true });
  if (outcome.kind !== "created") return "unavailable";
  const attempt = outcome.attempts[0]!;
  core.beginSubmission(attempt.id);
  core.markAccepted(attempt.id, taskId);
  return { run: outcome.run, attempt: getAttempt(core.db, attempt.id)! };
}

export async function resumeClassicKie(core: RunCore, requestId: string, submit: ClassicSubmitInput): Promise<ClassicResume> {
  const existing = attemptOfJobRequest(core.db, requestId);
  if (existing?.attempt) return adopt(core, requestId, existing.run, existing.attempt);
  return createFromReceipt(core, requestId, submit);
}
