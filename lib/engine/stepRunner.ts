import type { Response } from "express";
import type { Workflow } from "../../shared/index.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { writeNodeError } from "../nodeHelpers.js";
import { publishRefusalJobEvent } from "../ssePublish.js";
import type { NodeGenerateBody } from "../nodeHelpers.js";
import { logError } from "../logger.js";
import type { RunCore } from "./core.js";
import { estimateStep } from "./estimate.js";
import { DIRECT_SCOPE, finalizePlannedHashes, getAttempt, getRun, textOfStep } from "./ledger.js";
import { holdsOfFinalIntent } from "./holds.js";
import { launchNodeRun } from "./launch.js";
import { mpwStepRunner } from "./mpw/stepRunner.js";
import { prepareNodeStep, type PrepareOutcome, type PreparedNodeStep } from "./nodeStepPrepare.js";
import { computeRequestHash, hashStep } from "./plan.js";
import type { PlannedStep } from "./planning/types.js";
import { finalImagePrompt } from "./request/imageBody.js";
import { attemptSnapshot } from "./runPlanner.js";
import type { ExecStepSpec, StepRunner, SubmitControl } from "./runExecutor.js";

/**
 * The runner for the steps of a run. An image step is prepared from the real files right before it is sent, the provisional
 * hashes of a step that reads an earlier step's result are replaced, and the attempt is handed to the same single-node
 * execution (`launchNodeRun`) every node run has always used. That is also where the job events, the in-flight registry and
 * the result commit come from, so a step behaves like a node run. A prompt step goes to the prompt runner.
 */

/** A response that is already finished: the run API answered long ago, and a step only publishes job events. */
export function finishedResponse(): Response {
  const done = { writableEnded: true, destroyed: true, headersSent: true,
    status: () => done, json: () => done, setHeader: () => done, write: () => true, end: () => done, writeHead: () => done };
  return done as unknown as Response;
}

export interface StepRunnerDeps {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly runId: string;
  readonly workflow: Workflow;
  readonly planned: ReadonlyMap<string, PlannedStep>;
}

/** The input's bytes exist now: the hashes recorded for the attempt are the ones that name what is really sent. */
function finalizeHashes(deps: StepRunnerDeps, planned: PlannedStep, step: PreparedNodeStep): string {
  const image = planned.image!;
  const hashes = hashStep(step, planned.nodeId, deps.workflow, { refSources: image.refSources });
  const intentHash = image.promptWish === null ? hashes.inputHash
    : hashStep(step, planned.nodeId, deps.workflow, { refSources: image.refSources, promptPending: image.promptWish }).inputHash;
  const requestHash = computeRequestHash(hashes.params, hashes.inputs, planned.planStep.lane);
  const final = { ...planned.planStep, inputHash: hashes.inputHash, requestHash, intentHash, inputs: hashes.inputs, inputsFinal: true };
  const client = image.parts.snapshotFor(step.prompt, image.mpw) as unknown as Record<string, unknown>;
  const recorded = finalizePlannedHashes(deps.core.db, planned.attemptId!, {
    inputHash: hashes.inputHash, requestHash, intentHash, requestSnapshot: attemptSnapshot(final, client, hashes.params) });
  if (!recorded) logError("engine", "final_hash_not_recorded", new Error("The attempt was no longer planned"), { runId: deps.runId, nodeId: planned.nodeId });
  return intentHash;
}

export function imageStepRunner(deps: StepRunnerDeps): StepRunner {
  const { ctx, core, runId } = deps;
  const refuse = (spec: ExecStepSpec, status: number, code: string, message: string): void => {
    core.failBeforeSubmission(spec.attemptId, Object.assign(new Error(message), { code }));
    writeNodeError(finishedResponse(), status, code, message, null, { outcome: "failed" }, spec.jobRequestId, publishRefusalJobEvent);
  };
  const byKey = new Map([...deps.planned.values()].map((step) => [step.key, step] as const));
  /** The request the step sends, with the prompt it ends up with: the one known at plan time, or what the prompt step wrote. */
  const requestOf = (planned: PlannedStep, jobRequestId: string): NodeGenerateBody | null => {
    const image = planned.image!;
    let prompt = image.staticPrompt;
    if (prompt === null) {
      const writer = image.promptFrom ? byKey.get(image.promptFrom) : undefined;
      const text = writer ? textOfStep(core.db, writer.planStep.stepId) : null;
      if (text === null) return null;
      prompt = finalImagePrompt(text, image.parts.outputSize);
    }
    return { ...image.body, prompt, requestId: jobRequestId } as NodeGenerateBody;
  };
  return {
    estimate(spec) {
      const planned = deps.planned.get(spec.stepId)!;
      const prepared = planned.image!.prepared;
      return estimateStep(ctx, planned.planStep.lane, { model: prepared.model, size: prepared.size, quality: prepared.quality, inputImages: prepared.inputImageCount, promptChars: prepared.generationPrompt.length });
    },
    async run(spec, control) {
      const planned = deps.planned.get(spec.stepId);
      const run = getRun(core.db, runId);
      if (!planned?.image || getAttempt(core.db, spec.attemptId)?.status !== "planned" || !run) return;
      const body = requestOf(planned, spec.jobRequestId);
      if (!body) { refuse(spec, 409, "STEP_PROMPT_UNAVAILABLE", "The prompt this step needs has not been written"); return; }
      let outcome: PrepareOutcome;
      try {
        outcome = await prepareNodeStep(ctx, body, { requestId: spec.jobRequestId, verifiedParents: planned.image.verifiedParents });
      } catch (error) {
        const failure = error as Error & { code?: string; status?: number };
        refuse(spec, failure.status ?? 500, failure.code ?? "STEP_PREPARATION_FAILED", failure.message || "The step could not be prepared");
        return;
      }
      if (outcome.ok === false) {
        const { status, body: rejected } = outcome.rejection;
        const detail = rejected.error as { code?: string; message?: string } | undefined;
        refuse(spec, status, detail?.code ?? "STEP_REJECTED", detail?.message ?? "The step was rejected");
        return;
      }
      // The run may have been canceled while the files were read: look again, right before the job is admitted.
      if (getAttempt(core.db, spec.attemptId)?.status !== "planned") return;
      // The files were read just now, which takes time: the run may have stopped submitting meanwhile (a sibling in doubt).
      if (control && !control.mayProceed()) return;
      if (!planned.planStep.inputsFinal) {
        const intentHash = finalizeHashes(deps, planned, outcome.step);
        // The wish is final now: an earlier attempt in doubt from exactly this blocks the call, unless the user named one of them
        // when the run was submitted (the attempt carries that decision: it is the accepted "generate anew" of the whole wish).
        const doubts = holdsOfFinalIntent(core.db, run.sessionId ?? DIRECT_SCOPE, intentHash, getAttempt(core.db, spec.attemptId)?.supersedes ?? null, runId);
        if (doubts.length > 0) {
          refuse(spec, 409, "RUN_STEP_UNCERTAIN", "An earlier identical request may have finished and been billed; look at it again, or generate anew explicitly");
          return;
        }
      }
      await launchNodeRun({ ctx, core, run, attempt: getAttempt(core.db, spec.attemptId)!, step: outcome.step, rawPrompt: body.prompt,
        res: finishedResponse(), mode: { async: true, stream: false }, startedAt: Date.now(), accepted: {},
        identity: { runId, attemptId: spec.attemptId, stepId: spec.stepId } });
    },
  };
}

/** The composite runner: a step that waits for the user never reaches a provider; a prompt step goes to the prompt runner. */
export function composeRunner(core: RunCore, image: StepRunner, mpw?: StepRunner): StepRunner {
  return {
    estimate: (spec: ExecStepSpec) => (spec.kind === "mpw" ? (mpw?.estimate?.(spec) ?? spec.estimate) : (image.estimate?.(spec) ?? spec.estimate)),
    async run(spec, control?: SubmitControl) {
      if (spec.kind === "gate") { await core.awaitUser(spec.attemptId); return; }
      if (spec.kind === "mpw") { await mpw?.run(spec, control); return; }
      await image.run(spec, control);
    },
  };
}

export { mpwStepRunner };
