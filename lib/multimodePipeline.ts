import { mkdir, readFile } from "fs/promises";
import { join } from "path";
import { randomBytes } from "crypto";
import type { Request, Response } from "express";
import { summarizeReferencePayload, validateAndNormalizeRefs } from "./refs.js";
import { generateImageThumbnailFromBuffer } from "./imageThumb.js";
import { classifyUpstreamError } from "./errorClassify.js";
import { normalizeOAuthParams } from "./oauthNormalize.js";
import { resolveProviderOptions } from "./providerOptions.js";
import { prepareImageExecution } from "./providers/execution/index.js";
import { checkImageExecutionAdmission } from "./providers/execution/admission.js";
import { readNaiOptions } from "./naiOptions.js";
import { startJob, finishJob, registerJobAbortController, isJobCanceled, isStartJobFailure, INFLIGHT_RETRY_AFTER_SECONDS } from "./inflight.js";
import { isGenerationCanceledError, makeGenerationCanceledError } from "./generationCancel.js";
import { logEvent, logError } from "./logger.js";
import { normalizeComposerInsertedPrompts, normalizeComposerPrompt, } from "./composerSnapshot.js";
import { errInfo } from "./errInfo.js";
import type { RuntimeContext } from "./runtimeContext.js";
import { validateModeration, writeSse } from "./routeHelpers.js";
import { publish } from "./eventBus.js";
import { publishJobEvent, publishRefusalJobEvent } from "./ssePublish.js";
import { normalizeMaxImages, sequenceStatus, type MultimodeRouteItem } from "./multimodeHelpers.js";
import { normalizeBodyRequestId, validateBoundedCount, validateGenerationPrompt } from "./generationInputValidation.js";
import { getElementById } from "./assetsStore.js";
import { compileElements, ELEMENT_CAPACITY_DEFAULTS, resolveElementRefPath, type ElementDefinition, type ExistingReferenceInput } from "./elementCompiler.js";
import { errorEnvelopeFields } from "./errors/envelope.js";
import { upstreamLabelFields } from "./diagnosticLabel.js";
import { getProviderSurfaceSupport } from "./providers/derive.js";
import type { ExecutionImage, SequenceImageExecutionResult } from "./providers/execution/types.js";
import { getRunCore } from "./engine/service.js";
import { pinLane } from "./engine/lanePin.js";
import { submitClassicRun } from "./engine/classic/submit.js";
import { supersedesIdsOf } from "./engine/classic/intent.js";
import { classicPlanInputs } from "./engine/classic/inputs.js";
import { IdempotencyKeyInvalid, readIdempotencyKey } from "./engine/classic/idempotencyKey.js";
import { conflictAnswer, isSettledRun, replayAnswer, uncertainAnswer } from "./engine/classic/respond.js";
import { doubtFields, driveClassicAttempt, isInDoubt } from "./engine/classic/drive.js";
import { mergeSequence, sequenceNote, toMultimodeItem, type MultimodeItem, type MultimodeResultContext } from "./engine/classic/multimodeResult.js";
import type { AttemptOutcome } from "./engine/core.js";
import { classifyDispatchError } from "./engine/classify.js";

async function resolveMultimodeElements(
  elementIds: string[], references: string[], activeProvider: string, requestId: string | undefined, generatedDir: string,
) {
  let notesFragment = "";
  const resolvedRefs: string[] = [];
  let appliedIds: string[] = [];
  try {
    const elements = new Map<string, ElementDefinition>();
    for (const id of elementIds) {
      const record = getElementById(id);
      if (!record?.metadata) continue;
      const meta = typeof record.metadata === "string" ? JSON.parse(record.metadata) : record.metadata;
      elements.set(id, { id, name: meta.name ?? record.name, kind: meta.elementKind ?? "character", refs: Array.isArray(meta.refs) ? meta.refs : [], notes: meta.notes, defaultStrength: meta.defaultStrength, createdAt: record.createdAt ?? 0, updatedAt: record.updatedAt ?? 0 });
    }
    const provider = activeProvider === "grok" || activeProvider === "grok-api" ? "grok"
      : activeProvider === "gemini-api" ? "gemini" : "gpt";
    const capacity = ELEMENT_CAPACITY_DEFAULTS[provider]?.image ?? { maxTotalRefs: 6, maxRefsPerElement: 6 };
    const compiled = compileElements({ elementIds, elements, existingRefs: references.map((path): ExistingReferenceInput => ({ source: "composer", path })), provider, mode: "image", capacity, missingPolicy: "collect" });
    notesFragment = compiled.notesFragment;
    appliedIds = compiled.elementIds;
    for (const slot of compiled.referenceSlots) {
      try {
        // Stored element refs are generated-dir-relative; resolve against the storage folder, not the process cwd.
        const refPath = resolveElementRefPath(generatedDir, slot.path);
        if (!refPath) throw new Error("ELEMENT_REF_OUTSIDE_STORAGE");
        const buffer = await readFile(refPath);
        const mime = slot.path.endsWith(".png") ? "image/png" : "image/jpeg";
        resolvedRefs.push(`data:${mime};base64,${buffer.toString("base64")}`);
      } catch {
        logEvent("multimode", "element_ref_read_failed", { requestId, path: slot.path, elementId: slot.elementId });
      }
    }
  } catch (error) {
    logEvent("multimode", "element_compile_failed", { requestId, error: errInfo(error) });
  }
  return { notesFragment, resolvedRefs, appliedIds };
}
function dualEmitMultimode(res: Response, requestId: string, event: string, data: unknown) {
  if (!res.writableEnded) writeSse(res, event, data);
  if (event === "done" || event === "error") {
    // #151 stage 2: terminal events carry the canonical envelope.
    publishJobEvent(requestId, event, data as Record<string, unknown>);
  } else {
    publish(requestId, event, data as Record<string, unknown>);
  }
}

function respondMultimodeValidationError(
  res: Response,
  requestId: string,
  asyncMode: boolean,
  status: number,
  payload: Record<string, unknown>,
) {
  // #151 stage 2: terminal failure carries the canonical envelope. Every
  // caller refuses before this request owns its job.
  publishRefusalJobEvent(requestId, payload);
  if (asyncMode && !res.headersSent) {
    return res.status(status).json(payload);
  }
  if (!res.writableEnded) {
    writeSse(res, "error", payload);
    res.end();
  }
}
export async function runMultimodePipeline(req: Request, res: Response, ctx: RuntimeContext) {
    const requestId = normalizeBodyRequestId(req.body?.requestId, req.id);
    const asyncMode = req.body?.async === true;
    const promptError = validateGenerationPrompt(req.body?.prompt);
    if (promptError) return res.status(400).json(promptError);
    const maxAllowedImages = Math.max(1, Math.trunc(Number(ctx.config.limits.maxGeneratedImages) || 1));
    const maxImagesResult = validateBoundedCount(req.body?.maxImages, 1, maxAllowedImages, "maxImages");
    if ("error" in maxImagesResult) return res.status(400).json(maxImagesResult);
    let finishStatus = "completed";
    let finishHttpStatus = 200;
    let finishErrorCode;
    let finishMeta = {};
    let finishCanceled = false;
    let jobOwned = false;
    const cancelController = new AbortController();
    let plannedAttempt: { id: string } | null = null;
    if (!asyncMode) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();
    }
    try {
      const {
        prompt,
        quality: rawQuality = "medium",
        size = "1024x1024",
        format = "png",
        moderation = "low",
        provider = "auto",
        references = [],
        mode: promptMode = "auto",
        model: rawModel,
        imageToolModel: rawImageToolModel,
        reasoningEffort: rawReasoningEffort,
        webSearchEnabled: rawWebSearchEnabled = true,
      } = req.body;
      const composerPrompt = normalizeComposerPrompt(req.body?.composerPrompt);
      const composerInsertedPrompts = normalizeComposerInsertedPrompts(
        req.body?.composerInsertedPrompts,
      );
      const maxImages = normalizeMaxImages(maxImagesResult.value, maxAllowedImages);
      const normalizedPromptMode = promptMode === "direct" ? "direct" : "auto";
      const { quality, warnings: qualityWarnings } = normalizeOAuthParams({ provider, quality: rawQuality, imageToolModel: rawImageToolModel });
      // Multimode has no comfy dispatch in this unit. Without this guard the
      // request would reach generateViaResponses and bill OAuth for an image
      // the user asked ComfyUI to make — silently, with no error to trace.
      // Removed in wp7 when this surface gains a real comfy branch.
      if (getProviderSurfaceSupport(provider, "multimode")?.supported === false) {
        const code = provider === "kie" ? (ctx.kieApiKey?.trim() ? "KIE_SURFACE_UNSUPPORTED" : "KIE_NOT_CONFIGURED") : provider === "fal" ? "FAL_SURFACE_UNSUPPORTED" : "COMFY_SURFACE_UNSUPPORTED";
        const message = provider === "kie" ? (ctx.kieApiKey?.trim() ? "KIE currently supports classic text-to-image only" : "KIE server API key missing")
          : provider === "fal" ? "The fal lane runs from forms and graph nodes only" : "provider 'comfy' is not supported on this surface yet";
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = code;
        return respondMultimodeValidationError(res, requestId, asyncMode, 400, {
          error: message,
          code,
          status: 400,
          requestId,
        });
      }
      const providerOptions = resolveProviderOptions(ctx, {
        provider,
        rawModel,
        rawImageToolModel,
        rawReasoningEffort,
        rawSize: size,
        rawWebSearchEnabled,
      });
      if (providerOptions.error !== undefined) {
        finishStatus = "error";
        finishHttpStatus = providerOptions.status;
        finishErrorCode = providerOptions.code;
        return respondMultimodeValidationError(res, requestId, asyncMode, providerOptions.status, {
          error: providerOptions.error,
          code: providerOptions.code,
          status: providerOptions.status,
          requestId,
        });
      }
      const imageModel = providerOptions.model;
      const imageToolModel = providerOptions.imageToolModel;
      const reasoningEffort = providerOptions.reasoningEffort;
      const effectiveSize = providerOptions.size;
      const webSearchEnabled = providerOptions.webSearchEnabled;
      const activeProvider = providerOptions.provider;
      // --- Element injection ---
      const rawElementIds: string[] = Array.isArray(req.body?.elementIds)
       ? req.body.elementIds.filter((id: unknown) => typeof id === "string" && id)
      : [];
     const elementResult = rawElementIds.length > 0
        ? await resolveMultimodeElements(rawElementIds, references as string[], activeProvider as string, requestId as string, ctx.config.storage.generatedDir)
        : { notesFragment: "", resolvedRefs: [] as string[], appliedIds: [] as string[] };
      const { notesFragment: elementNotesFragment, resolvedRefs: elementResolvedRefs, appliedIds: appliedElementIds } = elementResult;
      const mergedReferences = [...references, ...elementResolvedRefs];
      const generationPrompt = prompt + (elementNotesFragment ? `\n${elementNotesFragment}` : "");
      const moderationCheck = validateModeration(ctx, moderation);
      if (moderationCheck.error) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "INVALID_MODERATION";
        return respondMultimodeValidationError(res, requestId, asyncMode, 400, {
          error: moderationCheck.error,
          code: finishErrorCode,
          status: 400,
          requestId,
        });
      }
      const refCheckResult = validateAndNormalizeRefs(mergedReferences);
      if (refCheckResult.error) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = refCheckResult.code;
        return respondMultimodeValidationError(res, requestId, asyncMode, 400, {
          error: refCheckResult.error,
          code: refCheckResult.code,
          status: 400,
          requestId,
        });
      }
      const refCheck = refCheckResult as Extract<typeof refCheckResult, { refs: string[] }>;
      const admission = checkImageExecutionAdmission(ctx, {
        provider: activeProvider, surface: "multimode", referenceCount: refCheck.refs.length,
      });
      if (admission) {
        finishStatus = "error";
        finishHttpStatus = admission.status;
        finishErrorCode = admission.code;
        return respondMultimodeValidationError(res, requestId, asyncMode, admission.status, {
          error: admission.message, code: admission.code, status: admission.status, requestId,
        });
      }
      const incomingProviderUrl = typeof req.body?.providerUrl === "string" && req.body.providerUrl.startsWith("http") ? req.body.providerUrl : null;
      const referencePayload = summarizeReferencePayload(mergedReferences);
      // --- The ledger: who is asking, and is it already known? Nothing is sent before this. ---
      const core = getRunCore();
      let idempotencyKey: string | null;
      try {
        idempotencyKey = readIdempotencyKey(req.get("idempotency-key"), req.body?.idempotencyKey);
      } catch (keyError: unknown) {
        if (!(keyError instanceof IdempotencyKeyInvalid)) throw keyError;
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "IDEMPOTENCY_KEY_INVALID";
        return respondMultimodeValidationError(res, requestId, asyncMode, 400, { error: keyError.message, code: finishErrorCode, status: 400, requestId });
      }
      const submitted = await submitClassicRun({
        ctx, core, surface: "multimode", body: req.body, requestId, idempotencyKey,
        sessionId: typeof req.body?.sessionId === "string" ? req.body.sessionId : null, count: 1,
        lane: pinLane(ctx, { provider: activeProvider, model: imageModel, imageToolModel }),
        params: { provider: activeProvider, model: imageModel, imageToolModel: imageToolModel ?? null, reasoningEffort: reasoningEffort ?? null,
          size: effectiveSize, quality, format: String(format), moderation, mode: normalizedPromptMode, webSearchEnabled, prompt: generationPrompt },
        inputs: classicPlanInputs({ prompt: generationPrompt, references: refCheck.refDetails.map((detail) => detail.b64) }),
        size: effectiveSize, supersedes: supersedesIdsOf(req.body),
        clientSnapshot: { surface: "multimode", prompt, provider: activeProvider, model: imageModel, size: effectiveSize, quality, maxImages },
      });
      if (submitted.kind !== "created") {
        finishStatus = "error";
        if (submitted.kind === "duplicate" && !submitted.conflict) {
          const answer = isSettledRun(submitted.run) ? await replayAnswer(core.db, ctx, submitted.run)
            : { status: 202, body: { requestId: submitted.run.requestId, idempotentReplay: true, deduplicated: true, state: submitted.run.status } };
          finishStatus = "completed";
          finishHttpStatus = answer.status;
          return answerMultimodeRepeat(res, requestId, asyncMode, answer);
        }
        const answer = submitted.kind === "uncertain" ? uncertainAnswer(submitted, requestId) : conflictAnswer(submitted, requestId);
        finishHttpStatus = answer.status;
        finishErrorCode = String(answer.body.code);
        return respondMultimodeValidationError(res, requestId, asyncMode, answer.status, answer.body);
      }
      const attempt = submitted.attempts[0]!;
      plannedAttempt = attempt;
      const started = startJob({
        requestId,
        kind: "multimode",
        prompt,
        meta: {
          kind: "multimode",
          quality,
          model: imageModel,
          ...(imageToolModel ? { imageToolModel } : {}),
          size: effectiveSize,
          maxImages,
          refsCount: referencePayload.refsCount,
          referenceBytes: referencePayload.referenceBytes,
          referenceB64Chars: referencePayload.referenceB64Chars,
          composerPrompt,
          composerInsertedPrompts,
        },
      });
      if (started && isStartJobFailure(started)) {
        core.failBeforeSubmission(attempt.id, Object.assign(new Error("The request was not admitted"), { code: started.code }));
        plannedAttempt = null;
        finishStatus = "error";
        finishHttpStatus = started.code === "TOO_MANY_JOBS" ? 429 : 409;
        finishErrorCode = started.code;
        if (started.code === "TOO_MANY_JOBS") {
          res.setHeader("Retry-After", String(INFLIGHT_RETRY_AFTER_SECONDS));
        }
        return respondMultimodeValidationError(res, requestId, asyncMode, finishHttpStatus, {
          error: started.code === "TOO_MANY_JOBS"
            ? "Too many concurrent generation jobs"
            : "Request ID already in use",
          code: started.code,
          status: finishHttpStatus,
          requestId,
        });
      }
      jobOwned = true;
      registerJobAbortController(requestId, cancelController);
      if (asyncMode) res.status(202).json({ requestId });
      logEvent("multimode", "request", { requestId, quality, model: imageModel, size: effectiveSize, moderation, maxImages, refs: refCheck.refs.length, referenceBytes: referencePayload.referenceBytes, promptChars: typeof prompt === "string" ? prompt.length : 0, webSearchEnabled, });
      const startTime = Date.now();
      const mimeMap: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
      const mmFormat = activeProvider === "grok" || activeProvider === "agy" || activeProvider === "grok-api" || activeProvider === "gemini-api" || activeProvider === "atlascloud" || activeProvider === "minimax" ? "jpeg" : String(format);
      const mime = mimeMap[mmFormat] || "image/png";
      const sequenceId = `seq_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
      const generatedDir = ctx.config.storage.generatedDir;
      await mkdir(generatedDir, { recursive: true });
      const resultContext: MultimodeResultContext = {
        body: req.body, version: ctx.packageVersion, requestId, prompt, activeProvider, imageModel, imageToolModel, quality, effectiveSize, moderation,
        promptMode: normalizedPromptMode, composerPrompt, composerInsertedPrompts, webSearchEnabled, refsCount: refCheck.refs.length,
        appliedElementIds: appliedElementIds, mime, format: mmFormat, maxImages, sequenceId,
      };
      dualEmitMultimode(res, requestId, "phase", { phase: "streaming", requestId, sequenceId, maxImages });
      // Every image is published the moment it arrives (the call may be cut off after any of them). `given` is what the
      // attempt's publication was handed, in order; that order is also the order of the files in the ledger.
      const arrived = new Map<number, ExecutionImage>();
      const given: Array<{ item: MultimodeItem; filename: string | null }> = [];
      const images: MultimodeRouteItem[] = [];
      const routeItem = (item: MultimodeItem, filename: string, returned: number): MultimodeRouteItem => ({
        image: item.dataUrl, filename, createdAt: item.createdAt, ...(item.providerUrl ? { providerUrl: item.providerUrl } : {}),
        revisedPrompt: item.revisedPrompt, sequenceId, sequenceIndex: item.index + 1, sequenceTotalRequested: maxImages,
        sequenceTotalReturned: returned, sequenceStatus: sequenceStatus(returned, maxImages),
      });
      let produced: { extraIgnored: number; usage: Record<string, number> | null; webSearchCalls: number; interrupted: unknown } | undefined;
      plannedAttempt = null;
      const outcome: AttemptOutcome = await driveClassicAttempt({
        core, attempt, requestId, signal: cancelController.signal, generatedDir,
        dispatch: async (io) => {
          let value: SequenceImageExecutionResult | undefined;
          let interrupted: unknown;
          try {
            const execution = await prepareImageExecution(ctx, {
              surface: "multimode", provider: activeProvider, requestId, onAccepted: ({ taskId }) => io.accepted(taskId),
              signal: io.signal, prompt: generationPrompt, rawPrompt: prompt,
              references: refCheck.refDetails, providerUrl: incomingProviderUrl, maxImages,
              options: { model: imageModel, imageToolModel, quality, size: effectiveSize, moderation,
                mode: normalizedPromptMode, reasoningEffort, webSearchEnabled },
              nai: activeProvider === "nai" ? readNaiOptions(req.body) : {},
            }, {
              onPartialImage: (partial) => {
                if (isJobCanceled(requestId)) return;
                const pd = { image: `data:${mime};base64,${partial.b64}`, requestId, sequenceId, index: partial.index };
                if (!res.writableEnded && !res.destroyed) writeSse(res, "partial", pd);
                publish(requestId, "partial", pd);
              },
              onFinalImage: async (image, index) => {
                if (arrived.has(index) || !image.b64) return;
                arrived.set(index, image);
                const built = toMultimodeItem(resultContext, { index, image }, arrived.size, { usage: null, webSearchCalls: 0 });
                const file = await io.publish(built.result);
                given.push({ item: built.item, filename: file?.filename ?? null });
                if (file) {
                  const routed = routeItem(built.item, file.filename, arrived.size);
                  images.push(routed);
                  dualEmitMultimode(res, requestId, "image", routed);
                }
              },
            });
            ({ value } = await execution.execute());
          } catch (streamError) {
            // The stream ended badly. Whatever arrived before that is the result; only a call with nothing fails by what its error says.
            if (arrived.size === 0) throw streamError;
            interrupted = streamError;
          }
          const sequence = mergeSequence(new Map(), value).filter((entry) => !arrived.has(entry.index));
          if (arrived.size === 0 && sequence.length === 0) throw emptySequenceError(value, { sequenceId, maxImages, requestId });
          const totalReturned = arrived.size + sequence.length;
          const totals = { usage: value?.usage || null, webSearchCalls: value?.webSearchCalls || 0 };
          const remaining = sequence.map((entry) => {
            arrived.set(entry.index, entry.image);
            const built = toMultimodeItem(resultContext, entry, value?.images.length ?? totalReturned, totals);
            given.push({ item: built.item, filename: null });
            return built.result;
          });
          produced = { extraIgnored: value?.extraIgnored || 0, ...totals, interrupted };
          const note = sequenceNote(maxImages, totalReturned, interrupted);
          return { b64: "", ext: "png", meta: {}, progressive: { remaining }, ...(note ? { note } : {}) };
        },
      }).catch((driverError: unknown) => core.settleFailure(attempt.id, driverError, false));
      if (outcome.state !== "succeeded") {
        throw new OutcomeFailure(outcome.error, isInDoubt(outcome) ? doubtFields(outcome) : {});
      }
      // The files, in the order they were handed to the ledger. What was published as it arrived has been announced; the rest is now.
      const names = [outcome.committed.filename, ...outcome.committed.extras.map((extra) => extra.filename)];
      given.forEach((entry, position) => {
        generateImageThumbnailFromBuffer(Buffer.from(entry.item.dataUrl.split(",")[1] ?? "", "base64"), join(generatedDir, names[position]!)).catch(() => {});
        if (entry.filename !== null) return;
        const routed = routeItem(entry.item, names[position]!, given.length);
        images.push(routed);
        dualEmitMultimode(res, requestId, "image", routed);
      });
      const returned = images.length;
      const status = sequenceStatus(returned, maxImages);
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      finishMeta = {
        sequenceId,
        filenames: images.map((image) => image.filename),
        imageCount: returned,
        maxImages, usage: produced!.usage, webSearchCalls: produced!.webSearchCalls,
        status,
        composerPrompt,
        composerInsertedPrompts,
      };
      finishHttpStatus = produced!.interrupted ? 206 : 200;
      const interruption = produced!.interrupted ? errInfo(produced!.interrupted) : null;
      if (interruption) finishMeta = { ...finishMeta, partialErrorCode: interruption.code || "MULTIMODE_INTERRUPTED" };
      dualEmitMultimode(res, requestId, "done", {
        ok: true,
        ...(interruption ? { partial: true } : {}),
        requestId,
        sequenceId,
        requested: maxImages,
        returned,
        status,
        elapsed,
        images,
        provider: activeProvider,
        quality,
        size: effectiveSize,
        moderation,
        model: imageModel,
        ...(imageToolModel ? { imageToolModel } : {}),
        usage: produced!.usage,
        webSearchCalls: produced!.webSearchCalls,
        webSearchEnabled,
        warnings: qualityWarnings,
        extraIgnored: produced!.extraIgnored,
        promptMode: normalizedPromptMode,
        runId: outcome.attempt.runId,
        ...(interruption ? { warning: { code: interruption.code || "MULTIMODE_INTERRUPTED",
          message: interruption.code === "RESPONSES_IMAGE_TIMEOUT" ? "The provider timed out after returning partial multimode results."
            : "The provider ended the sequence early; the images that arrived are kept." } } : {}),
      });
      logEvent("multimode", "saved", { requestId, sequenceId, imageCount: returned, maxImages, status, elapsedMs: Date.now() - startTime, });
    } catch (thrown) {
      const failure = thrown instanceof OutcomeFailure ? thrown : null;
      const doubt = failure?.doubt ?? {};
      if (doubt.outcome) finishMeta = { outcome: "unknown", runId: doubt.runId, attemptId: doubt.attemptId };
      const err = errInfo(failure ? failure.raw : thrown);
      const ext = (err.raw && typeof err.raw === "object" ? err.raw as Record<string, unknown> : {});
      const fallbackCode = err.code || classifyUpstreamError(err.message);
      if (isGenerationCanceledError(err.raw) || isJobCanceled(requestId)) {
        const canceled = makeGenerationCanceledError();
        finishCanceled = true;
        finishHttpStatus = canceled.status;
        finishErrorCode = canceled.code;
        dualEmitMultimode(res, requestId, "error", { error: canceled.message, code: canceled.code, status: canceled.status, requestId, ...doubt });
        return;
      }
      finishStatus = "error";
      finishHttpStatus = err.status || 500;
      const errorCode = fallbackCode || "MULTIMODE_GENERATE_FAILED";
      // The job is tracked under the code the UI reads as "result needs checking, no retry"; the answer keeps the real one.
      finishErrorCode = doubt.outcome ? "JOB_TRACKING_TIMEOUT" : errorCode;
      logError("multimode", "error", err.raw, { requestId, code: finishErrorCode });
      dualEmitMultimode(res, requestId, "error", { error: err.message, code: errorCode, status: finishHttpStatus, requestId, ...upstreamLabelFields(ext), ...errorEnvelopeFields(err.raw), ...(ext.sequenceId ? { sequenceId: ext.sequenceId, requested: ext.requested, returned: 0 } : {}), ...doubt });
    } finally {
      if (jobOwned) finishJob(requestId, {
        canceled: finishCanceled,
        status: finishStatus,
        httpStatus: finishHttpStatus,
        errorCode: finishErrorCode,
        meta: finishMeta,
      });
      if (plannedAttempt) {
        try {
          getRunCore().failBeforeSubmission(plannedAttempt.id, new Error("The request ended before this attempt was sent"));
        } catch (settleError) {
          logError("multimode", "planned_attempt_not_closed", settleError, { requestId, attemptId: plannedAttempt.id });
        }
      }
      if (!res.writableEnded) res.end();
    }
}

/** A failed or in-doubt attempt, carried to the one place that turns errors into the response, with what the ledger says about it. */
class OutcomeFailure extends Error {
  constructor(readonly raw: unknown, readonly doubt: Record<string, unknown>) { super(raw instanceof Error ? raw.message : String(raw)); }
}

/**
 * The call returned and no image came with it. The route has always answered that with a 422 of its own, carrying the
 * representative error's code; the ledger asks one more thing of it: was the provider refusing, or may it have worked?
 * An error that says it was refused (or no error at all: the provider simply answered with nothing) is a definite
 * failure; a timeout or a dropped connection is in doubt.
 */
function emptySequenceError(value: SequenceImageExecutionResult | undefined, context: { sequenceId: string; maxImages: number; requestId: string }): Error {
  const representative = errInfo(value?.error);
  const verdict = value?.error
    ? classifyDispatchError(value.error, { canceled: false, hasTaskId: false, supportsReconcile: false, submitted: true }).state : "failed";
  return Object.assign(new Error("No image data returned from the multimode stream"), {
    status: 422, code: representative.code || "EMPTY_RESPONSE", outcome: verdict === "unknown" ? "unknown" as const : "failed" as const,
    sequenceId: context.sequenceId, requested: context.maxImages, ...errorEnvelopeFields(value?.error),
  });
}

/** A repeat of a request the ledger already has, answered over whichever channel this one uses. */
function answerMultimodeRepeat(res: Response, requestId: string, asyncMode: boolean, answer: { status: number; body: Record<string, unknown> }) {
  const ok = answer.body.ok === true;
  const data = { ...answer.body, requestId };
  // A repeat while the run is still working must not end that run's channel.
  if (ok) publishJobEvent(requestId, "done", data);
  else publishRefusalJobEvent(requestId, data);
  if (asyncMode && !res.headersSent) return res.status(answer.status).json(answer.body);
  if (!res.writableEnded) {
    writeSse(res, ok ? "done" : "error", data);
    res.end();
  }
}
