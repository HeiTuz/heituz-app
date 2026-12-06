import type { Response } from "express";
import type { RuntimeContext } from "../runtimeContext.js";
import type { KieRecovery } from "../kie/taskStore.js";
import { createDbKieTaskStore } from "../kie/dbTaskStore.js";
import { isTerminalAttemptState } from "../../shared/index.js";
import { finishJob } from "../inflight.js";
import { logEvent } from "../logger.js";
import type { NodeGenerateBody } from "../nodeHelpers.js";
import type { RunCore } from "./core.js";
import { attemptOfJobRequest, getAttempt, latestAttemptOfRun } from "./ledger.js";
import { launchNodeRun } from "./launch.js";
import type { NodeRunInput } from "./nodeRun.js";
import { prepareNodeStep } from "./nodeStepPrepare.js";
import { submitNodeRun } from "./submit.js";
import type { AttemptRecord, RunRecord } from "./records.js";
import { writeNodeError } from "../nodeHelpers.js";

/**
 * Re-attaches a KIE node job whose task the provider already accepted. KIE keeps its own
 * receipt (written before createTask is called), and its client resumes with GET-only
 * queries, so nothing here can submit again. The ledger either already has the run (the app
 * stopped mid-flight) or does not (a receipt written before the ledger existed); in the
 * second case the run is created directly in the accepted state from that receipt.
 */
export interface KieResumeInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly body: NodeGenerateBody;
  readonly requestId: string;
  readonly kieRecovery: KieRecovery;
  readonly res: Response;
  readonly mode: NodeRunInput["mode"];
  readonly startedAt: number;
}

async function receiptTaskId(requestId: string): Promise<string | null> {
  return (await createDbKieTaskStore().read(requestId))?.taskId ?? null;
}

async function adoptExisting(input: KieResumeInput, run: RunRecord, attempt: AttemptRecord | null): Promise<AttemptRecord | null> {
  if (!attempt || isTerminalAttemptState(attempt.status)) {
    logEvent("engine", "kie_resume_skipped", { requestId: input.requestId, runId: run.id, state: attempt?.status ?? "none" });
    // The ledger already settled this attempt; tell the registry the same thing so the restored job does not linger.
    if (attempt) finishJob(input.requestId, attempt.status === "succeeded"
      ? { status: "completed", httpStatus: 200 }
      : { canceled: attempt.status === "canceled", status: "error", httpStatus: attempt.status === "unknown" ? 409 : 500, errorCode: attempt.reasonCode ?? "ENGINE_RECOVERED" });
    return null;
  }
  const taskId = attempt.providerTaskId ?? await receiptTaskId(input.requestId);
  if (!taskId) return null;
  input.core.adopt(attempt.id);
  if (attempt.status === "submitting") input.core.markAccepted(attempt.id, taskId);
  return getAttempt(input.core.db, attempt.id);
}

async function createFromReceipt(input: KieResumeInput): Promise<{ run: RunRecord; attempt: AttemptRecord } | "rejected" | null> {
  const taskId = await receiptTaskId(input.requestId);
  if (!taskId) return null;
  const outcome = await submitNodeRun({ ctx: input.ctx, core: input.core, body: input.body, requestId: input.requestId, graph: null, kieRecovery: input.kieRecovery, adoptsAcceptedTask: true });
  if (outcome.kind !== "created" || !outcome.attempt) return "rejected";
  input.core.beginSubmission(outcome.attempt.id);
  input.core.markAccepted(outcome.attempt.id, taskId);
  return { run: outcome.run, attempt: latestAttemptOfRun(input.core.db, outcome.run.id)! };
}

export async function resumeKieNodeRun(input: KieResumeInput): Promise<void> {
  const { ctx, body, requestId, kieRecovery } = input;
  // The id is a job id: the run's own request id, or the id of one step of a run of several steps.
  const existing = attemptOfJobRequest(input.core.db, requestId);
  let resolved: { run: RunRecord; attempt: AttemptRecord } | null = null;
  if (existing) {
    const attempt = await adoptExisting(input, existing.run, existing.attempt);
    if (attempt) resolved = { run: existing.run, attempt };
  } else {
    const created = await createFromReceipt(input);
    if (created === "rejected") {
      writeNodeError(input.res, 409, "KIE_RECOVERY_UNAVAILABLE", "The saved request can no longer be resumed", null, {}, requestId);
      return;
    }
    resolved = created;
  }
  if (!resolved) return;
  const prepared = await prepareNodeStep(ctx, body, { requestId, kieRecovery });
  if (prepared.ok === false) {
    writeNodeError(input.res, prepared.rejection.status, "KIE_RECOVERY_UNAVAILABLE", "The saved request can no longer be resumed", null, {}, requestId);
    return;
  }
  await launchNodeRun({ ctx, core: input.core, run: resolved.run, attempt: resolved.attempt, step: prepared.step, rawPrompt: body.prompt,
    res: input.res, mode: input.mode, startedAt: input.startedAt, accepted: { requestId }, resume: true, alreadyTracked: true });
}
