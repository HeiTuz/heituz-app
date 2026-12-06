import { config } from "../../config.js";
import { isLiveCheck } from "../liveProbe.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { abortJob } from "../inflight.js";
import { publishJobEvent } from "../ssePublish.js";
import type { RunCore } from "./core.js";
import type { RunRecord } from "./records.js";
import type { PlannedRun } from "./planning/types.js";
import { cancelRunSteps, RunExecutor, type ExecStepSpec, type ExecutorHooks, type StepRunner } from "./runExecutor.js";
import { composeRunner, imageStepRunner, mpwStepRunner } from "./stepRunner.js";

/**
 * Starts the execution of a committed upstream or dirty run in this process and keeps the executors that are
 * running, so a cancel or an answer to a waiting step can reach them. The run API answers when the plan is
 * stored; everything after that is job events and the ledger.
 */

const executors = new Map<string, RunExecutor>();

export function getRunExecutor(runId: string): RunExecutor | undefined {
  return executors.get(runId);
}

/** The job events of a step that was never sent say why, so a client that follows it is not left waiting. */
const HTTP_STATUS: Record<string, number> = { GENERATION_CANCELED: 499, SPEND_CAP_EXCEEDED: 422, SPEND_ESTIMATE_UNAVAILABLE: 422, CREDIT_ESTIMATE_UNAVAILABLE: 422 };

export const jobEventHooks: ExecutorHooks = {
  onStepNotSubmitted(step, code, message) {
    publishJobEvent(step.jobRequestId, "error", { requestId: step.jobRequestId, code, status: HTTP_STATUS[code] ?? 409, error: message,
      parentNodeId: null, outcome: "failed", notSubmitted: true });
  },
  abortJob(jobRequestId) {
    abortJob(jobRequestId);
  },
};

export function specsOf(planned: PlannedRun): ExecStepSpec[] {
  return planned.steps.filter((step) => step.attemptId !== null).map((step) => ({
    stepId: step.planStep.stepId, attemptId: step.attemptId!, nodeId: step.nodeId, ordinal: step.planStep.ordinal,
    jobRequestId: step.planStep.jobRequestId, kind: step.kind, dependsOn: step.planStep.dependsOn, estimate: step.planStep.estimate,
    billing: step.planStep.lane.billing,
  }));
}

export interface StartRunInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly run: RunRecord;
  readonly planned: PlannedRun;
  readonly concurrency?: number;
  readonly runner?: StepRunner;
  readonly hooks?: ExecutorHooks;
  readonly stopOnFailure?: boolean;
}

export function startPlannedRun(input: StartRunInput): RunExecutor {
  const { ctx, core, run, planned } = input;
  const byStep = new Map(planned.steps.map((step) => [step.planStep.stepId, step] as const));
  const byKey = new Map(planned.steps.map((step) => [step.key, step] as const));
  const runner = input.runner ?? composeRunner(core, imageStepRunner({ ctx, core, runId: run.id, workflow: planned.workflow, planned: byStep }),
    mpwStepRunner({ ctx, core, runId: run.id, byStep, byKey }));
  const executor = new RunExecutor(core, run.id, specsOf(planned), runner, {
    concurrency: isLiveCheck() ? 1 : input.concurrency ?? config.engine.runConcurrency, stopOnFailure: isLiveCheck() || input.stopOnFailure === true,
    spendCap: run.spendCap, hooks: input.hooks ?? jobEventHooks });
  executors.set(run.id, executor);
  void executor.execute().finally(() => { executors.delete(run.id); });
  return executor;
}

/** Stops a run: here if this process runs it, otherwise from the ledger (what was not sent is canceled either way). */
export function cancelRun(core: RunCore, runId: string): void {
  const executor = executors.get(runId);
  if (executor) executor.cancel();
  else cancelRunSteps(core, runId, jobEventHooks);
}

export async function settleRunExecutorsForTests(): Promise<void> {
  await Promise.all([...executors.values()].map((executor) => executor.done));
}
