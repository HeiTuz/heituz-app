import type { PlanInput } from "../../../shared/index.js";
import { finishJob, isJobCanceled, isStartJobFailure, registerJobAbortController, startJob } from "../../inflight.js";
import { logError } from "../../logger.js";
import { loadParentNodeB64 } from "../../nodeHelpers.js";
import { MpwError, validFinalPrompt } from "../../mpw/service.js";
import { validateMpwReferences, validMpwInput, type MpwReference } from "../../mpw/references.js";
import { withRequestedSize } from "../../sizeNudge.js";
import { publishJobEvent, publishRefusalJobEvent } from "../../ssePublish.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import type { RunCore } from "../core.js";
import { sha256Base64, sha256Text } from "../hash.js";
import { finalizePlannedHashes, getAttempt, textOfStep, transitionAttempt } from "../ledger.js";
import { attemptSnapshot } from "../runPlanner.js";
import type { PlannedStep } from "../planning/types.js";
import { toDataUrl } from "../request/references.js";
import type { ExecStepSpec, StepRunner, SubmitControl } from "../runExecutor.js";
import { computeMpwInputHash, computeMpwRequestHash, mpwStepParams } from "./spec.js";
import { mpwServiceOf } from "./service.js";

/**
 * Runs a prompt step: asks the MPW service for the text, through the ledger. The attempt is committed as `submitting` before
 * the service is called; the text is written with the state, in the one statement that makes the attempt `succeeded`.
 *
 */

export interface MpwRunnerDeps {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly runId: string;
  readonly byStep: ReadonlyMap<string, PlannedStep>;
  readonly byKey: ReadonlyMap<string, PlannedStep>;
}

/**
 * What a failed prompt call is recorded as. A call the user canceled is `canceled`; any other failure is `failed`, with the reason: a prompt call runs on the user's own account
 * and nothing can be looked up afterwards, and the image step behind it only goes on when the text exists. If the answer was
 * lost the call may still have used the account, but asking again is not a second payment for the same thing, so the node is
 * not held for it (the server path that bills credits, P6, will have to hold). The reason is a code and a summary, not the engine's text.
 */
function failureOf(error: unknown, canceled: boolean): { code: string; reason: string } {
  if (canceled) return { code: "GENERATION_CANCELED", reason: "Canceled while the prompt was being written" };
  // What is stored is a code and a fixed summary, never the engine's own message: a CLI that failed can print paths, account names
  // or fragments of the prompt, and the ledger is read by the app and kept.
  const codeOf = (value: unknown): string | null => {
    const code = (value as { code?: unknown } | undefined)?.code;
    return typeof code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : null;
  };
  if (error instanceof MpwError) {
    const underneath = codeOf(error.cause);
    return { code: underneath && error.code === "MPW_FAILED" ? underneath : error.code, reason: `${error.message}${underneath ? ` (${underneath})` : ""}`.slice(0, 480) };
  }
  return { code: codeOf(error) ?? "MPW_FAILED", reason: "The prompt step failed" };
}

async function referencesOf(deps: MpwRunnerDeps, planned: PlannedStep): Promise<{ b64: string[]; list: MpwReference[] }> {
  const mpw = planned.mpw!;
  const b64: string[] = [];
  const list: MpwReference[] = [];
  for (const recipe of mpw.references) {
    const bytes = recipe.b64 ?? await loadParentNodeB64(deps.ctx, recipe.resultNodeId!);
    b64.push(bytes);
    list.push({ dataUrl: toDataUrl(bytes), role: recipe.role, ...(recipe.name ? { name: recipe.name } : {}), ...(recipe.notes ? { notes: recipe.notes } : {}) });
  }
  return { b64, list: validateMpwReferences(list) };
}

export function mpwStepRunner(deps: MpwRunnerDeps): StepRunner {
  const { core } = deps;
  const refuse = (spec: ExecStepSpec, status: number, code: string, message: string): void => {
    core.failBeforeSubmission(spec.attemptId, Object.assign(new Error(message), { code }));
    // Every refusal comes before startJob admits this step: a job running under the id is another request's.
    publishRefusalJobEvent(spec.jobRequestId, { requestId: spec.jobRequestId, code, status, error: message, outcome: "failed", kind: "text" });
  };
  return {
    estimate: (spec) => spec.estimate,
    async run(spec: ExecStepSpec, control?: SubmitControl) {
      const planned = deps.byStep.get(spec.stepId);
      if (!planned?.mpw || getAttempt(core.db, spec.attemptId)?.status !== "planned") return;
      const recipe = planned.mpw;
      const inputText = recipe.inputFrom ? textOfStep(core.db, deps.byKey.get(recipe.inputFrom)!.planStep.stepId) : recipe.staticInput;
      if (inputText === null) { refuse(spec, 409, "MPW_INPUT_UNAVAILABLE", "The text this step starts from is not available"); return; }
      let sent: string;
      let references: Awaited<ReturnType<typeof referencesOf>>;
      try {
        references = await referencesOf(deps, planned);
        sent = withRequestedSize(validMpwInput(inputText, references.list), recipe.outputSize);
      } catch (error) {
        const failure = error as { code?: string; message?: string };
        refuse(spec, 400, failure.code ?? "MPW_INVALID_INPUT", failure.message ?? "The prompt step could not be prepared");
        return;
      }
      if (getAttempt(core.db, spec.attemptId)?.status !== "planned") return;
      if (control && !control.mayProceed()) return;
      if (!planned.planStep.inputsFinal && !finalize(deps, planned, spec, sent, references.b64)) return;

      const started = startJob({ requestId: spec.jobRequestId, kind: "mpw", prompt: sent, meta: { kind: "mpw", clientNodeId: planned.nodeId } });
      if (started && isStartJobFailure(started)) {
        refuse(spec, started.code === "TOO_MANY_JOBS" ? 429 : 409, started.code, started.code === "TOO_MANY_JOBS" ? "Too many concurrent generation jobs" : "Request ID already in use");
        return;
      }
      const controller = new AbortController();
      registerJobAbortController(spec.jobRequestId, controller);
      const canceled = await core.start(spec.attemptId, { signal: controller.signal, isCanceled: () => isJobCanceled(spec.jobRequestId) });
      if (canceled) { finishJob(spec.jobRequestId, { canceled: true, status: "error", httpStatus: 499, errorCode: "GENERATION_CANCELED" }); return; }
      await call(deps, planned, spec, sent, references.list, controller);
    },
  };
}

/** The inputs exist now: the hashes recorded for the attempt are the ones that name what is really asked. False when the step must not go on. */
function finalize(deps: MpwRunnerDeps, planned: PlannedStep, spec: ExecStepSpec, sent: string, referenceBytes: readonly string[]): boolean {
  const recipe = planned.mpw!;
  const inputs: PlanInput[] = [{ port: "prompt", index: 0, type: "text", sha256: sha256Text(sent), fromNode: null, fromPort: null },
    ...referenceBytes.map((bytes, index) => ({ port: "refs", index, type: "image" as const, sha256: sha256Base64(bytes), fromNode: null, fromPort: null }))];
  const params = mpwStepParams({ engine: recipe.engine, model: recipe.model, outputSize: recipe.outputSize, references: recipe.references, target: recipe.target, variation: recipe.variation });
  const inputHash = computeMpwInputHash(params, inputs);
  const requestHash = computeMpwRequestHash(params, inputs, planned.planStep.lane);
  const final = { ...planned.planStep, inputHash, requestHash, inputs, inputsFinal: true };
  const snapshot = attemptSnapshot(final, { schema: "imggen2.mpw-step/1", engine: recipe.engine, model: recipe.model, outputSize: recipe.outputSize ?? null, consumer: recipe.consumer }, params);
  if (!finalizePlannedHashes(deps.core.db, spec.attemptId, { inputHash, requestHash, requestSnapshot: snapshot })) {
    logError("engine", "final_hash_not_recorded", new Error("The attempt was no longer planned"), { runId: deps.runId, nodeId: planned.nodeId });
    return false;
  }
  return true;
}

async function call(deps: MpwRunnerDeps, planned: PlannedStep, spec: ExecStepSpec, sent: string, references: MpwReference[], controller: AbortController): Promise<void> {
  const { ctx, core } = deps;
  const recipe = planned.mpw!;
  const jobId = spec.jobRequestId;
  try {
    const final = await mpwServiceOf(ctx).prepare(sent, true, { engine: recipe.engine, model: recipe.model }, controller.signal, references.length ? references : undefined, { target: recipe.target, variation: recipe.variation });
    const text = validFinalPrompt(withRequestedSize(validFinalPrompt(final), recipe.outputSize));
    const done = transitionAttempt(core.db, { attemptId: spec.attemptId, from: ["submitting"], to: "succeeded",
      patch: { resultText: text, resultSha256: sha256Text(text), resultBytes: Buffer.byteLength(text), stage: "committed" } });
    if (!done) throw Object.assign(new Error("The attempt left its in-flight state before the text was recorded"), { code: "ATTEMPT_NOT_COMMITTABLE" });
    finishJob(jobId, { status: "completed", httpStatus: 200, meta: { kind: "text" } });
    publishJobEvent(jobId, "done", { requestId: jobId, kind: "text", text, nodeId: planned.nodeId, engine: recipe.engine, model: recipe.model });
  } catch (error) {
    const canceled = isJobCanceled(jobId) || controller.signal.aborted;
    const failure = failureOf(error, canceled);
    // A cancel is a cancel: a text call leaves nothing to look up and nothing in doubt, so the attempt (and the run) end `canceled`.
    transitionAttempt(core.db, { attemptId: spec.attemptId, from: ["submitting"], to: canceled ? "canceled" : "failed",
      patch: { reasonCode: failure.code, reason: failure.reason, stage: canceled ? "canceled-during-call" : "settled" } });
    finishJob(jobId, { status: "error", httpStatus: canceled ? 499 : 502, errorCode: failure.code, canceled });
    publishJobEvent(jobId, "error", { requestId: jobId, code: failure.code, status: canceled ? 499 : 502, kind: "text", nodeId: planned.nodeId, error: failure.reason, outcome: "failed" });
  }
}
