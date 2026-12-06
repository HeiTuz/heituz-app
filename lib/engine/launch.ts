import type { Response } from "express";
import type { RuntimeContext } from "../runtimeContext.js";
import { INFLIGHT_RETRY_AFTER_SECONDS, isStartJobFailure, listJobs } from "../inflight.js";
import { writeNodeError } from "../nodeHelpers.js";
import { publishRefusalJobEvent } from "../ssePublish.js";
import type { RunCore } from "./core.js";
import { executeNodeRun, startNodeJob, type NodeRunInput } from "./nodeRun.js";
import type { PreparedNodeStep } from "./nodeStepPrepare.js";
import type { AttemptRecord, RunRecord } from "./records.js";

/**
 * From a committed `planned` attempt to a running job: admit it into the in-flight registry,
 * acknowledge the client, and hand over to executeNodeRun. Used by the legacy node route and
 * the run API alike.
 */
export interface LaunchInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly run: RunRecord;
  readonly attempt: AttemptRecord;
  readonly step: PreparedNodeStep;
  readonly rawPrompt: unknown;
  readonly res: Response;
  readonly mode: NodeRunInput["mode"];
  readonly startedAt: number;
  /** JSON sent with the 202 of an async submission. */
  readonly accepted: Record<string, unknown>;
  readonly identity?: Record<string, unknown>;
  /** Re-attach to an attempt the provider already accepted. */
  readonly resume?: boolean;
  /** The job is already tracked (KIE recovery restores it before running). */
  readonly alreadyTracked?: boolean;
}

export async function launchNodeRun(input: LaunchInput): Promise<void> {
  const { core, attempt, step, res } = input;
  const alreadyTracked = Boolean(input.alreadyTracked) && listJobs().some((job) => job.requestId === step.requestId);
  const started = alreadyTracked ? { ok: true as const } : startNodeJob(step, input.rawPrompt, { respectCanceledTombstone: Boolean(input.resume) });
  if (started && isStartJobFailure(started)) {
    const tooMany = started.code === "TOO_MANY_JOBS";
    core.failBeforeSubmission(attempt.id, Object.assign(new Error(tooMany ? "Too many concurrent generation jobs" : "Request ID already in use"), { code: started.code }));
    if (tooMany) res.setHeader("Retry-After", String(INFLIGHT_RETRY_AFTER_SECONDS));
    writeNodeError(res, tooMany ? 429 : 409, started.code, tooMany ? "Too many concurrent generation jobs" : "Request ID already in use",
      step.parentNodeId, {}, step.requestId, publishRefusalJobEvent);
    return;
  }
  if (input.mode.async) res.status(202).json(input.accepted);
  await core.checkpoint("run-created", attempt.id);
  await executeNodeRun({ ctx: input.ctx, core, step, attempt, res, mode: input.mode, resume: Boolean(input.resume),
    ...(input.identity ? { identity: input.identity } : {}) }, input.startedAt);
}
