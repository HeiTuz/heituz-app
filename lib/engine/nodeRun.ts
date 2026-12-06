import type { Response } from "express";
import type { RuntimeContext } from "../runtimeContext.js";
import type { ExecutionProgress, ImageExecutionRequest } from "../providers/execution/types.js";
import type { UpstreamErr } from "../generationErrors.js";
import { prepareImageExecution } from "../providers/execution/index.js";
import { detectImageMimeFromB64 } from "../refs.js";
import { isGenerationCanceledError, makeGenerationCanceledError } from "../generationCancel.js";
import { classifyUpstreamError } from "../errorClassify.js";
import { normalizeGenerationFailure } from "../generationErrors.js";
import { kieTaskMeta, markKieSaved, releaseKieOwner } from "../kie/recoveryStore.js";
import { noteFalSaved } from "../fal/receipt.js";
import { finishJob, isJobCanceled, registerJobAbortController, startJob, updateJobAdmission, listJobs, type StartJobResult } from "../inflight.js";
import { logError, logEvent } from "../logger.js";
import { errInfo } from "../errInfo.js";
import { publish } from "../eventBus.js";
import { publishJobEvent } from "../ssePublish.js";
import { dataUrlFromB64, imageFormatFromMime, writeSse } from "../routeHelpers.js";
import { asUpstream, finalErrorUpstreamLabels, nodeErrorDetails, writeNodeError } from "../nodeHelpers.js";
import { errorEnvelopeFields } from "../errors/envelope.js";
import { upstreamLabelFields } from "../diagnosticLabel.js";
import type { AttemptOutcome, DispatchIo, RunCore, StepDriver } from "./core.js";
import type { PreparedNodeStep } from "./nodeStepPrepare.js";
import type { FalExecutionExtras } from "../fal/types.js";
import { getRun } from "./ledger.js";
import { readImageDimensions } from "../imageDimensions.js";
import type { AttemptRecord } from "./records.js";
import type { ResultToCommit } from "./resultCommit.js";
import { sidecarMetaOf, type SidecarLaneBlocks, type SidecarSource } from "./sidecar.js";

/**
 * Runs one prepared node step through the ledger and answers like the former
 * runNodeGeneration: the same events, the same JSON/SSE bodies, the same error envelopes.
 * What changed is underneath: the attempt row is committed before the provider is called,
 * the result is published atomically, and a failure is settled as failed, unknown or canceled.
 */

export interface NodeRunInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly step: PreparedNodeStep;
  readonly attempt: AttemptRecord;
  /** HTTP response to finish. For an async or run-API submission it is already ended and only events are published. */
  readonly res: Response;
  readonly mode: { readonly async: boolean; readonly stream: boolean };
  /** Re-attach to a provider task that was already accepted instead of submitting. */
  readonly resume: boolean;
  /** Extra fields for the done/error payloads (run and attempt ids). */
  readonly identity?: Record<string, unknown>;
}

interface Captured {
  b64: string;
  usage: unknown;
  webSearchCalls: number;
  revisedPrompt: string | null;
  resultFormat: string;
  elapsed: number;
  meta: Record<string, unknown>;
}

const JPEG_LANES = new Set(["grok", "agy", "grok-api", "gemini-api", "atlascloud", "minimax"]);
const DETECT_FORMAT_LANES = new Set(["grok", "grok-api", "gemini-api", "atlascloud", "minimax", "nai", "fal"]);

type NodeExecutionRequest = Extract<ImageExecutionRequest, { surface: "node" }>;

/** What a fal step needs besides the generic request: the attempt it is, and how to keep its bytes and report its queue. */
function falExtras(step: PreparedNodeStep, attemptId: string, io: DispatchIo): FalExecutionExtras {
  return {
    attemptId, jobRequestId: step.requestId, format: step.format,
    context: { sessionId: step.sessionId, clientNodeId: step.clientNodeId, parentNodeId: step.parentNodeId, refsCount: step.reportedReferenceCount, elementRevisions: step.elementRevisions },
    keep: (b64, ext) => io.keep({ b64, ext, meta: { requestId: step.requestId, nodeId: attemptId, prompt: step.prompt, userPrompt: step.prompt,
      provider: step.provider, model: step.model, format: ext, createdAt: Date.now(), metaIncomplete: true } }),
    onQueue: ({ position }) => {
      const job = listJobs().find((entry) => entry.requestId === step.requestId);
      if (job) updateJobAdmission(step.requestId, { meta: { ...job.meta, fal: { ...(job.meta.fal as object | undefined), queuePosition: position } } });
    },
  };
}

function executionRequest(step: PreparedNodeStep, signal: AbortSignal, emitProgress: boolean, io: DispatchIo, attemptId: string): NodeExecutionRequest {
  const base = {
    surface: "node" as const, provider: step.provider, requestId: step.requestId, signal,
    ...(step.provider === "kie" ? { resumeKieTask: io.resume, kieRecovery: step.kieRecovery ?? { surface: "node" as const, actualPrompt: step.generationPrompt,
      body: { provider: "kie", model: step.model, prompt: step.prompt, quality: step.quality, size: step.size, format: step.format,
        moderation: step.moderation, mode: step.promptMode, n: 1, sessionId: step.sessionId, clientNodeId: step.clientNodeId,
        contextMode: "parent-plus-refs", searchMode: "off", webSearchEnabled: false } } } : {}),
    ...(step.provider === "fal" ? { fal: falExtras(step, attemptId, io) } : {}),
    onAccepted: ({ taskId }: { taskId: string }) => io.accepted(taskId),
    prompt: step.generationPrompt, rawPrompt: step.prompt, references: step.references, sourceImage: step.parentB64,
    contextMode: step.contextMode, searchMode: step.searchMode, partialImages: emitProgress ? 2 : 0,
    options: { model: step.model, imageToolModel: step.imageToolModel, quality: step.quality, size: step.size,
      moderation: step.moderation, mode: step.promptMode, reasoningEffort: step.reasoningEffort, webSearchEnabled: step.webSearchEnabled },
    nai: step.nai,
  };
  return base as NodeExecutionRequest;
}

/**
 * Where a result came from, written into its sidecar: the run, the workflow it was planned from (hash), the template
 * and version when it was a form, and the values the form was run with. A direct run (the classic routes) has no
 * workflow, so only the run id is known.
 */
export function resultOrigin(core: RunCore, attempt: AttemptRecord): Record<string, unknown> {
  const run = getRun(core.db, attempt.runId);
  const provenance = run?.plan.provenance;
  return {
    runId: attempt.runId,
    workflowHash: provenance?.workflowHash ?? null,
    template: provenance?.template ? `${provenance.template.id}@${provenance.template.version}` : null,
    bindings: provenance?.bindings ?? null,
  };
}

function sidecarSource(step: PreparedNodeStep, attempt: AttemptRecord): SidecarSource {
  return {
    nodeId: attempt.outputNodeId, parentNodeId: step.parentNodeId, sessionId: step.sessionId, clientNodeId: step.clientNodeId, requestId: step.requestId,
    provider: step.provider, model: step.model, imageToolModel: step.imageToolModel, reasoningEffort: step.reasoningEffort,
    prompt: step.prompt, generationPrompt: step.generationPrompt, promptMode: step.promptMode, quality: step.quality, size: step.size,
    moderation: step.moderation, webSearchEnabled: step.webSearchEnabled, contextMode: step.contextMode, searchMode: step.searchMode,
    kind: step.parentB64 ? "edit" : "generate", elementIds: step.elementIds, elementRevisions: step.elementRevisions, refsCount: step.reportedReferenceCount,
  };
}

function sidecarMeta(step: PreparedNodeStep, attempt: AttemptRecord, captured: Omit<Captured, "meta" | "b64">, lane: SidecarLaneBlocks, run: Record<string, unknown>): Record<string, unknown> {
  return sidecarMetaOf(sidecarSource(step, attempt), captured, run, lane);
}

function resultFormatOf(step: PreparedNodeStep, b64: string, mime: string | undefined): string {
  if (DETECT_FORMAT_LANES.has(step.provider)) return imageFormatFromMime(mime || detectImageMimeFromB64(b64) || "image/jpeg");
  return JPEG_LANES.has(step.provider) ? "jpeg" : step.format;
}

/** The sidecar's KIE block comes from a side table; failing to read it must not cost the image. */
async function readKieMeta(requestId: string): Promise<unknown> {
  try {
    return await kieTaskMeta(requestId);
  } catch (error) {
    logError("node", "kie_meta_unavailable", error, { requestId });
    return undefined;
  }
}

type ExecutedImage = { b64: string; usage?: unknown; webSearchCalls?: number; revisedPrompt?: string | null; providerMeta?: Record<string, unknown> | undefined };

/**
 * Turns what the provider returned into the result to store. The bytes are paid for, so nothing
 * computed around them may keep them from reaching the commit: if describing them fails, they
 * are committed with a minimal sidecar instead.
 */
async function toCommit(step: PreparedNodeStep, attempt: AttemptRecord, r: ExecutedImage, mime: string | undefined, startedAt: number, run: Record<string, unknown>): Promise<{ commit: ResultToCommit; captured: Captured }> {
  const elapsed = +((Date.now() - startedAt) / 1000).toFixed(1);
  try {
    const partial = { b64: r.b64, usage: r.usage, webSearchCalls: r.webSearchCalls || 0, revisedPrompt: r.revisedPrompt || null,
      resultFormat: resultFormatOf(step, r.b64, mime), elapsed };
    const lane: SidecarLaneBlocks = step.provider === "kie" ? { kie: await readKieMeta(step.requestId) } : (r.providerMeta ?? {});
    const meta = sidecarMeta(step, attempt, partial, lane, run);
    return { commit: { b64: r.b64, ext: partial.resultFormat, meta }, captured: { ...partial, meta } };
  } catch (error) {
    logError("node", "result_meta_failed", error, { requestId: step.requestId });
    const meta = { run, nodeId: attempt.outputNodeId, prompt: step.prompt, provider: step.provider, model: step.model,
      requestId: step.requestId, format: step.format, metaIncomplete: true };
    return { commit: { b64: r.b64, ext: step.format, meta },
      captured: { b64: r.b64, usage: r.usage ?? null, webSearchCalls: 0, revisedPrompt: null, resultFormat: step.format, elapsed, meta } };
  }
}

function createDriver(input: NodeRunInput, emitProgress: boolean, startedAt: number, captured: { value?: Captured }): StepDriver {
  const { step, attempt, res, mode } = input;
  /** Reading the origin must not cost the image: if the ledger cannot say, the sidecar keeps the run id alone. */
  const originOf = (): Record<string, unknown> => {
    try { return resultOrigin(input.core, attempt); } catch (error) {
      logError("node", "result_origin_failed", error, { requestId: step.requestId });
      return { runId: attempt.runId };
    }
  };
  return { async dispatch(io: DispatchIo): Promise<ResultToCommit> {
    const progress: ExecutionProgress | undefined = emitProgress ? { onPartialImage: (partial) => {
      const { requestId } = step;
      if (isJobCanceled(requestId)) return;
      const pd = { requestId, image: dataUrlFromB64(step.format, partial.b64 ?? ""), index: partial.index };
      if (mode.stream) writeSse(res, "partial", pd);
      publish(requestId, "partial", pd);
    } } : undefined;
    const execution = await prepareImageExecution(input.ctx, executionRequest(step, io.signal, emitProgress, io, attempt.id), progress);
    logEvent("node", "attempt", { requestId: step.requestId, attempt: 0, operation: step.operation, sessionId: step.sessionId,
      parentNodeId: step.parentNodeId, clientNodeId: step.clientNodeId, model: step.model, quality: step.quality, size: step.size });
    const { value: r } = await execution.execute();
    if (!r.b64) throw Object.assign(new Error("Empty response (safety refusal)"), { outcome: "failed" as const });
    const prepared = await toCommit(step, attempt, r as ExecutedImage, "mime" in r ? r.mime : undefined, startedAt, originOf());
    captured.value = prepared.captured;
    return prepared.commit;
  } };
}

function donePayload(step: PreparedNodeStep, attempt: AttemptRecord, c: Captured, filename: string, b64: string, identity: Record<string, unknown>) {
  const real = readImageDimensions(Buffer.from(b64, "base64"));
  return {
    ...(real ? { width: real.width, height: real.height } : {}),
    actualPrompt: step.generationPrompt, quality: step.quality, ...(step.provider === "kie" ? { kie: c.meta.kie } : {}),
    nodeId: attempt.outputNodeId, parentNodeId: step.parentNodeId, requestId: step.requestId,
    image: dataUrlFromB64(c.resultFormat, b64), filename, url: `/generated/${filename}`, elapsed: c.elapsed, usage: c.usage,
    webSearchCalls: c.webSearchCalls, webSearchEnabled: step.webSearchEnabled, provider: step.provider, model: step.model,
    ...(step.imageToolModel ? { imageToolModel: step.imageToolModel } : {}), reasoningEffort: step.reasoningEffort,
    size: step.size, format: c.resultFormat, moderation: step.moderation, refsCount: step.reportedReferenceCount,
    contextMode: step.contextMode, searchMode: step.searchMode, warnings: step.qualityWarnings,
    revisedPrompt: c.revisedPrompt, promptMode: step.promptMode, ...identity,
  };
}

export interface FinishFields {
  canceled: boolean;
  status: string;
  httpStatus: number | undefined;
  errorCode: string | undefined;
  meta: Record<string, unknown>;
}

function sendDone(res: Response, mode: NodeRunInput["mode"], requestId: string, payload: Record<string, unknown>): void {
  publishJobEvent(requestId, "done", payload);
  if (res.writableEnded) return;
  if (mode.stream) {
    writeSse(res, "done", payload);
    res.end();
  } else {
    res.json(payload);
  }
}

/** The ledger cannot say the provider produced nothing: unknown, or an accepted task that is only waiting to be looked up. */
const inDoubt = (outcome: Exclude<AttemptOutcome, { state: "succeeded" }>): boolean => outcome.state === "unknown" || outcome.state === "accepted";

function reportDispatchFailure(input: NodeRunInput, outcome: Exclude<AttemptOutcome, { state: "succeeded" }>, finish: FinishFields): void {
  const { step, res } = input;
  const streamResponse = input.mode.stream;
  if (outcome.phase === "commit") {
    // The provider answered and the result could not be stored (yet). Whatever the cancel flag says,
    // that is not a cancellation: the result exists and is kept, so the answer is "outcome unknown".
    reportUnexpected(input, outcome.error, finish, { outcome: "unknown" });
    return;
  }
  const lastErr: UpstreamErr | null = asUpstream(outcome.error);
  const finalErr = normalizeGenerationFailure(lastErr, { safetyMessage: lastErr?.message || "Empty response after generation attempt" });
  finish.status = "error";
  finish.httpStatus = finalErr.status || 500;
  finish.errorCode = finalErr.code || "NODE_GEN_FAILED";
  logEvent("node", "final_error", { requestId: step.requestId, operation: step.operation, finalCode: finish.errorCode,
    ...finalErrorUpstreamLabels(lastErr), errorEventType: lastErr?.eventType, errorEventCount: lastErr?.eventCount,
    diagnosticReason: lastErr?.diagnosticReason, retryKind: lastErr?.retryKind,
    referencesDroppedOnRetry: lastErr?.referencesDroppedOnRetry, attempts: 1,
    outerHttpAlreadyCommitted: res.headersSent, sseErrorSent: streamResponse, ledgerState: outcome.state });
  writeNodeError(res, finish.httpStatus ?? 500, finish.errorCode ?? "NODE_GEN_FAILED", finalErr.message, step.parentNodeId,
    { ...nodeErrorDetails(finalErr, lastErr), ...(inDoubt(outcome) ? { outcome: "unknown" } : {}), ...(input.identity ?? {}) },
    step.requestId);
}

function reportUnexpected(input: NodeRunInput, raw: unknown, finish: FinishFields, extra: Record<string, unknown> = {}): void {
  const { step, res } = input;
  const err = errInfo(raw);
  const ext = (err.raw && typeof err.raw === "object" ? err.raw as Record<string, unknown> : {});
  const code = err.code || classifyUpstreamError(err.message) || "NODE_GEN_FAILED";
  const storedElsewhere = extra.outcome === "unknown";
  if (!storedElsewhere && (isGenerationCanceledError(err.raw) || isJobCanceled(step.requestId))) {
    const canceled = makeGenerationCanceledError();
    finish.canceled = true;
    finish.httpStatus = canceled.status;
    finish.errorCode = canceled.code;
    writeNodeError(res, canceled.status, canceled.code, canceled.message, step.parentNodeId, {}, step.requestId);
    return;
  }
  finish.status = "error";
  finish.httpStatus = err.status || 500;
  finish.errorCode = code;
  logError("node", "error", err.raw, { requestId: step.requestId, code, parentNodeId: step.parentNodeId, sessionId: step.sessionId, clientNodeId: step.clientNodeId });
  // Recover identity from the thrown object itself: copying only pre-attached rawCode/errorClass
  // left MiniMax 402 empty when the adapter throw skipped normalizeGenerationFailure.
  writeNodeError(res, err.status || 500, code, err.message, step.parentNodeId, {
    ...errorEnvelopeFields(err.raw), ...upstreamLabelFields(ext),
    ...(typeof ext.retryAfterMs === "number" && Number.isFinite(ext.retryAfterMs) && ext.retryAfterMs >= 0 ? { retryAfterMs: ext.retryAfterMs } : {}),
    ...extra, ...(input.identity ?? {}),
  }, step.requestId);
}

function logRequest(step: PreparedNodeStep): void {
  const { requestId, operation, sessionId, parentNodeId, clientNodeId, quality, moderation, contextMode, searchMode, webSearchEnabled, prompt } = step;
  logEvent("node", "request", {
    requestId, operation, sessionId, parentNodeId, clientNodeId, quality, model: step.model,
    ...(step.imageToolModel ? { imageToolModel: step.imageToolModel } : {}), size: step.size, moderation,
    refs: step.reportedReferenceCount, referenceBytes: step.referencePayload.referenceBytes,
    referenceMismatchCount: step.referenceMismatchCount, refDetectedMimes: step.referenceDetectedMimes,
    refDeclaredMimes: step.referenceDeclaredMimes, inputImageCount: step.inputImageCount,
    parentImagePresent: Boolean(step.parentB64), contextMode, searchMode, webSearchEnabled,
    promptChars: prompt.length, promptMode: step.promptMode,
  });
}

/**
 * The caller has admitted the job (startJob) and created the run; this takes ownership of the
 * job and finishes it. Never throws: every failure is settled in the ledger and answered.
 */
export async function executeNodeRun(input: NodeRunInput, startedAt: number): Promise<void> {
  const { step, core, attempt, res, mode } = input;
  const cancelController = new AbortController();
  registerJobAbortController(step.requestId, cancelController);
  logRequest(step);
  const { requestId } = step;
  const { async: asyncMode, stream: streamResponse } = mode;
  const emitProgress = streamResponse || asyncMode;
  if (streamResponse) {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    writeSse(res, "phase", { requestId, phase: "streaming" });
    publish(requestId, "phase", { requestId, phase: "streaming", ...(input.identity ?? {}) });
  } else if (asyncMode) {
    publish(requestId, "phase", { requestId, phase: "streaming", ...(input.identity ?? {}) });
  }
  const finish: FinishFields = { canceled: false, status: "completed", httpStatus: undefined, errorCode: undefined, meta: {} };
  const captured: { value?: Captured } = {};
  try {
    const outcome = await core.drive({ attemptId: attempt.id, driver: createDriver(input, emitProgress, startedAt, captured),
      signal: cancelController.signal, isCanceled: () => isJobCanceled(step.requestId),
      generatedDir: input.ctx.config.storage.generatedDir, resume: input.resume });
    if (outcome.state === "succeeded") await finishSucceeded(input, outcome, captured.value!, finish);
    else reportDispatchFailure(input, outcome, finish);
  } catch (error) {
    settleUnexpected(core, attempt.id, error);
    reportUnexpected(input, error, finish);
  } finally {
    finishJob(step.requestId, { canceled: finish.canceled, status: finish.status, httpStatus: finish.httpStatus, errorCode: finish.errorCode, meta: finish.meta });
    if (step.provider === "kie") {
      await releaseKieOwner(step.requestId).catch((error: unknown) => logError("node", "kie_owner_release_failed", error, { requestId: step.requestId }));
    }
  }
}

function settleUnexpected(core: RunCore, attemptId: string, error: unknown): void {
  try {
    core.settleFailure(attemptId, error, false);
  } catch (settleError) {
    logError("engine", "settle_unexpected_failed", settleError, { attemptId });
  }
}

async function finishSucceeded(
  input: NodeRunInput, outcome: Extract<AttemptOutcome, { state: "succeeded" }>, captured: Captured, finish: FinishFields,
): Promise<void> {
  const { step, res, mode } = input;
  const { committed } = outcome;
  if (step.provider === "fal") noteFalSaved(outcome.attempt.id, committed.filename, outcome.attempt.resultSha256);
  if (step.provider === "kie") {
    // The result is stored and the ledger says succeeded; a failing receipt note must not turn that into an error.
    await markKieSaved(step.requestId, committed.filename).catch((error: unknown) => logError("node", "kie_saved_mark_failed", error, { requestId: step.requestId }));
  }
  finish.meta = { nodeId: committed.nodeId, filename: committed.filename, imageChars: captured.b64.length,
    ...(outcome.attempt.reasonCode === "CANCEL_AFTER_RESULT" ? { canceledAfterResult: true } : {}) };
  finish.httpStatus = 200;
  logEvent("node", "saved", { requestId: step.requestId, nodeId: committed.nodeId, filename: committed.filename, imageChars: captured.b64.length });
  sendDone(res, mode, step.requestId, donePayload(step, outcome.attempt, captured, committed.filename, captured.b64, input.identity ?? {}));
}

/** Admits the job into the in-flight registry (concurrency limit, duplicate ids) exactly as the route always did. */
export function startNodeJob(step: PreparedNodeStep, rawPrompt: unknown, options: { respectCanceledTombstone: boolean }): StartJobResult | undefined {
  return startJob({
    respectCanceledTombstone: options.respectCanceledTombstone,
    requestId: step.requestId,
    kind: "node",
    ...(rawPrompt !== undefined ? { prompt: rawPrompt as string } : {}),
    meta: {
      kind: "node", sessionId: step.sessionId, parentNodeId: step.parentNodeId, clientNodeId: step.clientNodeId,
      refsCount: step.referencePayload.refsCount, referenceBytes: step.referencePayload.referenceBytes,
      referenceB64Chars: step.referencePayload.referenceB64Chars,
    },
  });
}

/** The job event of a preparation error. A caller that does not own the job under its id passes publishRefusalJobEvent. */
type PreparationErrorPublisher = (requestId: string, record: Record<string, unknown>) => unknown;

/** Answers an error raised outside the dispatch (before the job started, or while preparing). */
export function reportPreparationError(res: Response, requestId: string, parentNodeId: string | null, raw: unknown,
  publishError: PreparationErrorPublisher = (id, record) => publishJobEvent(id, "error", record)): void {
  const err = errInfo(raw);
  const code = err.code || classifyUpstreamError(err.message) || "NODE_GEN_FAILED";
  if (isGenerationCanceledError(err.raw) || isJobCanceled(requestId)) {
    const canceled = makeGenerationCanceledError();
    writeNodeError(res, canceled.status, canceled.code, canceled.message, parentNodeId, {}, requestId, publishError);
    return;
  }
  const ext = (err.raw && typeof err.raw === "object" ? err.raw as Record<string, unknown> : {});
  logError("node", "error", err.raw, { requestId, code, parentNodeId });
  writeNodeError(res, err.status || 500, code, err.message, parentNodeId,
    { ...errorEnvelopeFields(err.raw), ...upstreamLabelFields(ext),
      ...(typeof ext.retryAfterMs === "number" && Number.isFinite(ext.retryAfterMs) && ext.retryAfterMs >= 0 ? { retryAfterMs: ext.retryAfterMs } : {}) }, requestId, publishError);
}
