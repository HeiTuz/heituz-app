import { join } from "node:path";
import { backgroundPlannerConstraint, type BackgroundPreset } from "../../backgroundPresets.js";
import { publish } from "../../eventBus.js";
import { attachCancelTether, registerTail, type CancelTether } from "../../detachedTransport.js";
import { makeGenerationCanceledError } from "../../generationCancel.js";
import { generateImageThumbnailFromBuffer } from "../../imageThumb.js";
import { isJobCanceled, setJobPhase } from "../../inflight.js";
import { logError, logEvent } from "../../logger.js";
import { readNaiOptions } from "../../naiOptions.js";
import { prepareImageExecution, type ExecutionReference, type ImageExecutionRequest, type SingleImageExecutionResult } from "../../providers/execution/index.js";
import type { KieRecovery } from "../../kie/taskStore.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { CANCELED_AFTER_SUBMIT_CODE } from "../classify.js";
import type { AttemptOutcome, RunCore } from "../core.js";
import { getAttempt } from "../ledger.js";
import { runBatchRequest, startBatch } from "./batchAttempts.js";
import { driveClassicAttempt } from "./drive.js";
import { toGeneratedImage, type GeneratedImage, type GenerateResultContext } from "./generateResult.js";
import { keepProviderBytes } from "./keep.js";
import { openLaneGate } from "./laneGate.js";
import { classicOutputOptions } from "./outputOptions.js";
import { dataUrlFromB64 } from "../../routeHelpers.js";

/**
 * How /api/generate takes its attempts from `planned` to a settled outcome: each is started (committed as "submitting")
 * before the provider is touched, the call is prepared once for all of them, and each attempt then runs through the
 * ledger. Whatever fails here is settled on the attempt, so none is left open.
 */

type ClassicRequest = Extract<ImageExecutionRequest, { surface: "classic" }>;
type ClassicAttempt = AttemptOutcome["attempt"];
/** One call to the prepared execution: what the provider returned for one image. */
type Render = () => Promise<SingleImageExecutionResult>;

export interface ClassicAttemptsInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly attempts: readonly ClassicAttempt[];
  readonly requestId: string;
  /** The job's cancel signal. */
  readonly signal: AbortSignal;
  readonly generatedDir: string;
  /** The request resumes a task the provider already accepted (KIE) instead of submitting. */
  readonly resuming: boolean;
  readonly kieRecovery: KieRecovery | undefined;
  readonly idempotencyKey: string | null;
  readonly asyncMode: boolean;
  readonly provider: ClassicRequest["provider"];
  /** The format the client asked for, as sent. */
  readonly format: unknown;
  readonly references: ExecutionReference[];
  readonly providerUrl: string | null;
  readonly backgroundPreset: BackgroundPreset | null | undefined;
  readonly startTime: number;
  readonly result: GenerateResultContext;
}

export interface ClassicAttemptsResult {
  readonly outcomes: AttemptOutcome[];
  /** The finished image of every attempt that succeeded, by attempt id. */
  readonly generated: Map<string, GeneratedImage>;
}

export async function runClassicAttempts(input: ClassicAttemptsInput): Promise<ClassicAttemptsResult> {
  const generated = new Map<string, GeneratedImage>();
  const { canceledAtStart, live, batchId } = await startClassicAttempts(input);
  const liveOutcomes = live.length > 0 ? await executeClassicAttempts(input, live, generated, batchId) : [];
  return { outcomes: [...canceledAtStart, ...liveOutcomes], generated };
}

/** Every attempt is committed as "submitting" before the provider is touched, and only then is the call prepared: a lane that plans first (a search, a prompt plan) reaches out during preparation, and that is already a request. */
async function startClassicAttempts(input: ClassicAttemptsInput): Promise<{ canceledAtStart: AttemptOutcome[]; live: ClassicAttempt[]; batchId: string | null }> {
  // A job that asks for all its images in one request (imageLane.batchN) starts them together; see batchAttempts.ts.
  const batchId = await startBatch(input);
  if (batchId) return { canceledAtStart: [], live: [...input.attempts], batchId };
  const canceledAtStart: AttemptOutcome[] = [];
  const live: ClassicAttempt[] = [];
  for (const attempt of input.attempts) {
    const canceled = input.resuming ? null : await input.core.start(attempt.id, { signal: input.signal, isCanceled: () => isJobCanceled(input.requestId) });
    if (canceled) canceledAtStart.push(canceled); else live.push(attempt);
  }
  return { canceledAtStart, live, batchId: null };
}

/**
 * The attempts run under the job's cancel tether (detachedTransport.ts): a cancel cuts them until their image request is sent. A cancel
 * that comes while it is on the wire answers the caller at once, with the attempts still open in the ledger, and the request carries
 * on to its deadline in the background: if the image arrives it is stored (the attempt succeeds, marked as arriving after the cancel),
 * if not the attempt is settled unknown. Until it ends the request is a tail, counted against the concurrent job limit.
 */
function executeClassicAttempts(input: ClassicAttemptsInput, live: ClassicAttempt[], generated: Map<string, GeneratedImage>, batchId: string | null): Promise<AttemptOutcome[]> {
  const tether = attachCancelTether(input.signal);
  const tracked: Tracked = { running: new Map(), settled: new Map() };
  return detachOnCancel(input, live, tether, runPrepared(input, live, generated, batchId, tracked), generated, tracked);
}

/** The attempts as they run: each one's promise, and its outcome once it has one. */
interface Tracked {
  readonly running: Map<string, Promise<AttemptOutcome>>;
  readonly settled: Map<string, AttemptOutcome>;
}

function track(tracked: Tracked, attemptId: string, run: Promise<AttemptOutcome>): Promise<AttemptOutcome> {
  tracked.running.set(attemptId, run);
  void run.then((outcome) => { tracked.settled.set(attemptId, outcome); });
  return run;
}

function detachOnCancel(input: ClassicAttemptsInput, live: ClassicAttempt[], tether: CancelTether, run: Promise<AttemptOutcome[]>,
  generated: Map<string, GeneratedImage>, tracked: Tracked): Promise<AttemptOutcome[]> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      // Nothing on the wire: the attempts end by themselves, at once.
      if (!tether.detached) return;
      const reported = Promise.all(live.map((attempt) => answerFor(input.core, attempt.id, tracked))).then((answered) => {
        resolve(answered);
        return new Set(answered.filter((outcome) => outcome.state === "succeeded").map((outcome) => outcome.attempt.id));
      });
      registerTail(Promise.all([run, reported]).then(([outcomes, done]) => keepTail(input, outcomes, generated, done))
        .catch((error: unknown) => logError("generate", "tail_failed", error, { requestId: input.requestId })));
    };
    input.signal.addEventListener("abort", onAbort, { once: true });
    run.then(resolve, reject).finally(() => input.signal.removeEventListener("abort", onAbort));
  });
}

/**
 * What the canceled job's caller is told about one attempt. An image already stored stays the answer's, including one the ledger has
 * committed whose attempt is only finishing up. An attempt still waiting for its request is in doubt, as after any cancel past submission.
 */
async function answerFor(core: RunCore, attemptId: string, tracked: Tracked): Promise<AttemptOutcome> {
  const done = tracked.settled.get(attemptId);
  if (done) return done;
  const status = getAttempt(core.db, attemptId)!.status;
  const finishing = tracked.running.get(attemptId);
  return finishing && status !== "submitting" && status !== "accepted" ? finishing : stillOpen(core, attemptId);
}

function stillOpen(core: RunCore, attemptId: string): AttemptOutcome {
  return { state: "unknown", attempt: getAttempt(core.db, attemptId)!, error: makeGenerationCanceledError(), phase: "dispatch",
    classified: { state: "unknown", code: CANCELED_AFTER_SUBMIT_CODE, reason: "The user canceled after the request was sent; its result is still being received", resumable: false } };
}

/** The route has answered by now, so what it does after a result (the thumbnail) is done here, for the attempts it did not report. */
async function keepTail(input: ClassicAttemptsInput, outcomes: AttemptOutcome[], generated: Map<string, GeneratedImage>, reported: Set<string>): Promise<void> {
  for (const outcome of outcomes) {
    const image = generated.get(outcome.attempt.id);
    if (outcome.state === "succeeded" && image && !reported.has(outcome.attempt.id)) {
      generateImageThumbnailFromBuffer(Buffer.from(image.commit.b64, "base64"), join(input.generatedDir, outcome.committed.filename)).catch(() => {});
    }
  }
  logEvent("generate", "tail_settled", { requestId: input.requestId, states: outcomes.map((outcome) => outcome.state) });
}

/** One prepared execution serves every image of the request: lanes that plan once share that work across the n calls. */
async function runPrepared(input: ClassicAttemptsInput, live: ClassicAttempt[], generated: Map<string, GeneratedImage>, batchId: string | null,
  tracked: Tracked): Promise<AttemptOutcome[]> {
  try {
    const execution = await prepareImageExecution(input.ctx, classicRequest(input), {
      onPartialImage: (partial) => { if (input.asyncMode && partial.b64 && !input.signal.aborted) publish(input.requestId, "partial", { requestId: input.requestId, image: dataUrlFromB64(input.format === "jpeg" || input.format === "webp" ? input.format : "png", partial.b64), index: partial.index }); },
      onQueue: (info) => {
        const phase = info.running ? "streaming" : "queued";
        setJobPhase(input.requestId, phase);
        if (input.asyncMode) {
          publish(input.requestId, "phase", { requestId: input.requestId, phase, queuePosition: info.position });
        }
      },
    });
    // A render that would send while the account's lane is cooling down (or this job already hit its limit) is refused here, unsent.
    const gate = openLaneGate(input.ctx, input.provider);
    const { executeBatch } = execution;
    if (batchId && executeBatch) {
      const storeOne = (attempt: ClassicAttempt, image: Render) => runOneAttempt(input, image, attempt, generated, tracked);
      return await runBatchRequest({ job: input, batchId, attempts: live, storeOne }, () => gate.guard(() => executeBatch(live.length)));
    }
    const render = async () => (await gate.guard(() => execution.execute())).value;
    return await Promise.all(live.map((attempt) => runOneAttempt(input, render, attempt, generated, tracked)));
  } catch (preparationError) {
    return live.map((attempt) => input.core.settleFailure(attempt.id, preparationError, isJobCanceled(input.requestId)));
  }
}

function runOneAttempt(input: ClassicAttemptsInput, render: Render, attempt: ClassicAttempt, generated: Map<string, GeneratedImage>, tracked: Tracked): Promise<AttemptOutcome> {
  return track(tracked, attempt.id, driveOneAttempt(input, render, attempt, generated));
}

async function driveOneAttempt(input: ClassicAttemptsInput, render: Render, attempt: ClassicAttempt, generated: Map<string, GeneratedImage>): Promise<AttemptOutcome> {
  const { core, requestId, result } = input;
  try {
    return await driveClassicAttempt({
      core, attempt, requestId, signal: input.signal, generatedDir: input.generatedDir, resume: input.resuming, started: !input.resuming,
      dispatch: async (io) => {
        const value = await render();
        await keepProviderBytes(io, { b64: value.b64, kind: "classic", requestId, prompt: result.prompt, provider: result.activeProvider, model: result.imageModel,
          mime: (value as { mime?: string }).mime });
        const image = await toGeneratedImage(result, value, input.attempts.indexOf(attempt), input.startTime);
        generated.set(attempt.id, image);
        return image.commit;
      },
    });
  } catch (driverError) {
    return settleDriverFailure(core, attempt.id, driverError, requestId);
  }
}

/** The driver itself failed (not the provider): the attempt is settled from what the ledger knows, so it never stays open. */
function settleDriverFailure(core: RunCore, attemptId: string, reason: unknown, requestId: string): AttemptOutcome {
  logError("generate", "attempt_driver_failed", reason, { requestId, attemptId });
  return core.settleFailure(attemptId, reason, false);
}

function classicRequest(input: ClassicAttemptsInput): ClassicRequest {
  const { provider, result } = input;
  const body = result.body;
  return {
    surface: "classic", provider, requestId: input.requestId,
    onAccepted: ({ taskId }) => { if (input.attempts.length === 1) input.core.markAccepted(input.attempts[0]!.id, taskId); },
    ...(provider === "kie" ? { resumeKieTask: input.resuming, kieRecovery: input.kieRecovery ?? kieCheckpoint(input) } : {}),
    signal: input.signal, prompt: result.generationPrompt, rawPrompt: result.prompt,
    references: input.references, providerUrl: input.providerUrl,
    options: { model: result.imageModel, imageToolModel: result.imageToolModel, quality: result.quality, size: result.effectiveSize,
      moderation: result.moderation, mode: result.promptMode, reasoningEffort: result.reasoningEffort, webSearchEnabled: result.webSearchEnabled },
    background: result.backgroundParams, ...(provider === "oauth" ? classicOutputOptions(body) : {}),
    backgroundConstraint: input.backgroundPreset ? backgroundPlannerConstraint(input.backgroundPreset) : undefined,
    nai: provider === "nai" ? readNaiOptions(body) : {},
    comfy: {
      ...(typeof body.seed === "number" ? { seed: body.seed } : {}),
      ...(body.comfyParams && typeof body.comfyParams === "object"
        ? { params: body.comfyParams as Record<string, number | string | boolean> }
        : {}),
    },
  };
}

/** What a KIE request is checkpointed with when it is not itself a resumption. */
function kieCheckpoint(input: ClassicAttemptsInput): KieRecovery {
  const { result } = input;
  return { actualPrompt: result.generationPrompt, idempotencyKey: input.idempotencyKey,
    body: { provider: "kie", model: result.imageModel, prompt: result.prompt, quality: result.quality, size: result.effectiveSize,
      format: input.format, moderation: result.moderation, mode: result.promptMode, n: 1, sessionId: result.sessionId, clientNodeId: result.clientNodeId,
      composerPrompt: result.composerPrompt, composerInsertedPrompts: result.composerInsertedPrompts, webSearchEnabled: false } };
}
