import type { KieRecovery } from "./kie/taskStore.js";
import { markKieSaved, releaseKieOwner } from "./kie/recoveryStore.js";
import { getJobPhase, listJobs } from "./inflight.js";
import { mkdir, readFile } from "fs/promises";
import { isAbsolute, join } from "path";
import { randomBytes } from "crypto";
import type { Request, Response } from "express";
import { summarizeReferencePayload, validateAndNormalizeRefs } from "./refs.js";
import { generateImageThumbnailFromBuffer } from "./imageThumb.js";
import { classifyUpstreamError } from "./errorClassify.js";
import { appendGenerationRequestLog } from "./generationRequestLog.js";
import { normalizeOAuthParams } from "./oauthNormalize.js";
import { resolveProviderOptions } from "./providerOptions.js";
import { checkImageExecutionAdmission } from "./providers/execution/admission.js";
import { startJob, finishJob, registerJobAbortController, isJobCanceled, isStartJobFailure, setJobPhase, INFLIGHT_RETRY_AFTER_SECONDS, } from "./inflight.js";
import { isGenerationCanceledError, makeGenerationCanceledError } from "./generationCancel.js";
import { logEvent, logError } from "./logger.js";
import { normalizeComposerInsertedPrompts, normalizeComposerPrompt, } from "./composerSnapshot.js";
import { errInfo } from "./errInfo.js";
import { type RuntimeContext } from "./runtimeContext.js";
import { STORYBOARD_PREFIX } from "./storyboardPrefix.js";
import { parseBackgroundPreset, backgroundPromptSuffix } from "./backgroundPresets.js";
import { sizeNudgeSuffix } from "./sizeNudge.js";
import { resolveImageBackgroundParams, validateTransparentFormat, validateTransparentProvider } from "./imageBackgroundParam.js";
import { validateModeration, upstreamErrorFields } from "./routeHelpers.js";
import { publish } from "./eventBus.js";
import { publishJobEvent } from "./ssePublish.js";
import { normalizeBodyRequestId, validateBoundedCount, validateGenerationPrompt } from "./generationInputValidation.js";
import { getElementById } from "./assetsStore.js";
import { compileElements, ELEMENT_CAPACITY_DEFAULTS, type ElementDefinition, type ExistingReferenceInput } from "./elementCompiler.js";
import { deriveReferenceLimit, getProviderSurfaceSupport } from "./providers/derive.js";
import { getRunCore } from "./engine/service.js";
import { pinLane } from "./engine/lanePin.js";
import { submitClassicRun, type ClassicSubmitInput } from "./engine/classic/submit.js";
import { supersedesIdsOf } from "./engine/classic/intent.js";
import { classicGenerateParams, classicPlanInputs, legacyClassicGenerateParams } from "./engine/classic/inputs.js";
import { IdempotencyKeyInvalid, readIdempotencyKey } from "./engine/classic/idempotencyKey.js";
import { conflictAnswer, isSettledRun, replayAnswer, uncertainAnswer } from "./engine/classic/respond.js";
import { doubtFields, isInDoubt } from "./engine/classic/drive.js";
import { resumeClassicKie } from "./engine/classic/kieResume.js";
import type { GenerateResultContext } from "./engine/classic/generateResult.js";
import { runClassicAttempts } from "./engine/classic/runAttempts.js";
import type { AttemptOutcome } from "./engine/core.js";
export async function runGeneratePipeline(req: Request, res: Response, ctx: RuntimeContext, internal: { kieRecovery?: KieRecovery } = {}) {
    const requestId = normalizeBodyRequestId(req.body?.requestId, req.id);
    const asyncMode = req.body?.async === true;
    let idempotencyKey: string | null;
    // Attempts committed as `planned` that have not been handed to the provider yet; anything left here when the
    // request ends is closed as "not sent" (see the finally block).
    let plannedAttempts: Array<{ id: string }> = [];
    let finishStatus = "completed";
    let finishHttpStatus: number | undefined;
    let finishErrorCode: string | undefined;
    let finishErrorMessage: string | undefined;
    let finishMeta: Record<string, unknown> = {};
    let finishCanceled = false;
    let jobOwned = false;
    const cancelController = new AbortController();
    const fail = (status: number, payload: Record<string, unknown>) => {
      finishStatus = "error";
      finishHttpStatus = status;
      // An outcome in doubt is tracked under the code the UI already reads as "result needs checking, no retry".
      finishErrorCode = payload.outcome === "unknown" ? "JOB_TRACKING_TIMEOUT" : typeof payload.code === "string" ? payload.code : finishErrorCode;
      // The human-readable reason for the request log (260819): producers put
      // it in payload.error, other shapes in payload.message.
      finishErrorMessage = typeof payload.error === "string" ? payload.error
        : typeof payload.message === "string" ? payload.message
        : finishErrorMessage;
      if (asyncMode && res.headersSent) {
        // #151 stage 2: terminal failure carries the canonical envelope.
        publishJobEvent(requestId, "error", { ...payload, status, requestId });
        return;
      }
      return res.status(status).json(payload);
    };
    const succeed = (payload: Record<string, unknown>) => {
      if (asyncMode) {
        publishJobEvent(requestId, "done", payload);
        return;
      }
      res.json(payload);
    };
    try {
      // The key a client names its request with is read first, so a malformed one is refused before any work. What it
      // means is decided by the ledger (a repeat is answered from the run it names, see engine/classic/submit.ts).
      try {
        idempotencyKey = readIdempotencyKey(req.get("idempotency-key"), req.body?.idempotencyKey);
      } catch (keyError: unknown) {
        if (!(keyError instanceof IdempotencyKeyInvalid)) throw keyError;
        return res.status(400).json({ error: keyError.message, code: "IDEMPOTENCY_KEY_INVALID", requestId });
      }
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : null;
      const clientNodeId = typeof req.body?.clientNodeId === "string" ? req.body.clientNodeId : null;
      const {
        prompt,
        quality: rawQuality = "medium",
        size = "1024x1024",
        format = "png",
        moderation = "low",
        provider = "auto",
        n = 1,
        references = [],
        mode: promptMode = "auto",
        model: rawModel,
        imageToolModel: rawImageToolModel,
        reasoningEffort: rawReasoningEffort,
        webSearchEnabled: rawWebSearchEnabled = true,
      } = req.body;
      const promptError = validateGenerationPrompt(prompt);
      if (promptError) return fail(400, promptError);

      const maxGeneratedImages = Math.max(
        1,
        Math.trunc(Number(ctx.config.limits.maxGeneratedImages) || 1),
      );
      const countResult = validateBoundedCount(n, 1, maxGeneratedImages, "n");
      if ("error" in countResult) return fail(400, countResult);
      const count = countResult.value;
      if (provider === "kie" && count !== 1) return fail(400, { error: "KIE currently supports one image per request", code: "KIE_COUNT_UNSUPPORTED" });
      // The fal lane resumes through the node runner's receipt and look-up; this route would have to run its whole pipeline again to resume.
      if (provider === "fal") return fail(400, { error: "The fal lane runs from forms and graph nodes only", code: "FAL_SURFACE_UNSUPPORTED" });
      const storyboardActive = req.body?.storyboard === true;
      const storyboardPrefix = storyboardActive ? STORYBOARD_PREFIX : "";
      const backgroundParse = parseBackgroundPreset(req.body?.backgroundPreset);
      if ("error" in backgroundParse) {
        return fail(400, { error: backgroundParse.error, code: backgroundParse.code });
      }
      const backgroundPreset = backgroundParse.preset;
      // `format` is the canonical request field (default "png"). Validating
      // req.body.outputFormat instead would let format:"jpeg" slip past and
      // then get transcoded to JPEG on save, destroying the alpha channel.
      const formatConflict = validateTransparentFormat(backgroundPreset, format);
      if (formatConflict) {
        return fail(400, { error: formatConflict.error, code: formatConflict.code });
      }
      // Atlas Cloud talks to the gpt-image-2 API directly and accepts the
      // forced value; the OAuth proxy does not (see lib/imageBackgroundParam.ts).
      const composerPrompt = normalizeComposerPrompt(req.body?.composerPrompt);
      const composerInsertedPrompts = normalizeComposerInsertedPrompts(
        req.body?.composerInsertedPrompts,
      );
      const { quality, warnings: qualityWarnings } = normalizeOAuthParams({ provider, quality: rawQuality, imageToolModel: rawImageToolModel });
      const providerOptions = resolveProviderOptions(ctx, {
        provider,
        rawModel,
        rawImageToolModel,
        rawReasoningEffort,
        rawSize: size,
        rawWebSearchEnabled,
      });
      if (providerOptions.error !== undefined) {
        return fail(providerOptions.status, { error: providerOptions.error, code: providerOptions.code });
      }
      const imageModel = providerOptions.model;
      const imageToolModel = providerOptions.imageToolModel;
      const reasoningEffort = providerOptions.reasoningEffort;
      const effectiveSize = providerOptions.size;
      const webSearchEnabled = providerOptions.webSearchEnabled;
      const activeProvider = providerOptions.provider;
      // Resolved AFTER provider resolution on purpose: the raw request `provider`
      // defaults to "auto", so only `activeProvider` names the lane that will
      // actually run. Atlas Cloud and GPT OAuth (the Codex Images API since the
      // native client, lib/oauthImages.ts) render with gpt-image-2 and accept a
      // forced transparent background; verified 2026-09-25 with a real alpha PNG.
      const backgroundParams = resolveImageBackgroundParams({
        preset: backgroundPreset,
        supportsForcedTransparent: activeProvider === "atlascloud" || activeProvider === "oauth",
        requestedFormat: typeof format === "string" ? format : undefined,
      });
      // Grok/Gemini/Agy/MiniMax have no background parameter and their branches
      // force JPEG, so a transparent request there would return an opaque image
      // recorded as a cutout. Refuse instead of billing for a wrong result.
      const providerConflict = validateTransparentProvider(backgroundPreset, activeProvider);
      if (providerConflict) {
        return fail(400, { error: providerConflict.error, code: providerConflict.code });
      }

      // --- Element injection (after provider resolution) ---
      const rawElementIds: string[] = Array.isArray(req.body?.elementIds)
        ? req.body.elementIds.filter((id: unknown) => typeof id === "string" && id)
        : [];
      let elementNotesFragment = "";
      const elementResolvedRefs: string[] = [];
      let appliedElementIds: string[] = [];
      let elementDroppedRefs: Array<{ path: string; reason: string; elementId?: string }> = [];
      let elementRefReadFailures: Array<{ path: string; elementId?: string }> = [];
      if (rawElementIds.length > 0) {
        try {
          const elementMap = new Map<string, ElementDefinition>();
          for (const eid of rawElementIds) {
            const record = getElementById(eid);
            if (record?.metadata) {
              const meta = typeof record.metadata === "string" ? JSON.parse(record.metadata) : record.metadata;
              elementMap.set(eid, {
                id: eid,
                name: meta.name ?? record.name,
                kind: meta.elementKind ?? "character",
                refs: Array.isArray(meta.refs) ? meta.refs : [],
                notes: meta.notes,
                defaultStrength: meta.defaultStrength,
                createdAt: record.createdAt ?? 0,
                updatedAt: record.updatedAt ?? 0,
              });
            }
          }
          const providerKey = (activeProvider === "grok" || activeProvider === "grok-api") ? "grok"
            : activeProvider === "gemini-api" ? "gemini"
            : activeProvider === "agy" ? "gpt" : "gpt";
          const modeKey = "image" as const;
          const capacity = ELEMENT_CAPACITY_DEFAULTS[providerKey]?.[modeKey] ?? { maxTotalRefs: 6, maxRefsPerElement: 6 };
          const compiled = compileElements({
            elementIds: rawElementIds,
            elements: elementMap,
            existingRefs: references.map((r: string): ExistingReferenceInput => ({ source: "composer", path: r })),
            provider: providerKey,
            mode: modeKey,
            capacity,
            missingPolicy: "collect",
          });
          elementNotesFragment = compiled.notesFragment;
          appliedElementIds = compiled.elementIds;
          elementDroppedRefs = compiled.droppedRefs;
          elementRefReadFailures = [];
          for (const slot of compiled.referenceSlots) {
            try {
              // Element refs are generated-dir-relative filenames; only
              // absolute paths bypass the join (070 QA: cwd-relative resolve
              // in the compiler silently dropped every ref).
              const refPath = isAbsolute(slot.path) ? slot.path : join(ctx.config.storage.generatedDir, slot.path);
              const buf = await readFile(refPath);
              const mime = slot.path.endsWith(".png") ? "image/png" : "image/jpeg";
              elementResolvedRefs.push(`data:${mime};base64,${buf.toString("base64")}`);
            } catch {
              elementRefReadFailures.push({ path: slot.path, elementId: slot.elementId });
              logEvent("generate", "element_ref_read_failed", { requestId, path: slot.path, elementId: slot.elementId });
            }
          }
        } catch (e) {
          logEvent("generate", "element_compile_failed", { requestId, error: errInfo(e) });
        }
      }
      const mergedReferences = [...references, ...elementResolvedRefs];

      const normalizedPromptMode = promptMode === "direct" ? "direct" : "auto";
      const elementSuffix = elementNotesFragment ? `\n${elementNotesFragment}` : "";
      // Restating the size in the prompt measurably improves the odds on lanes
      // that treat `size` as a hint (#173). Opt out with sizeNudge: false when
      // the extra sentence would fight the prompt.
      const sizeNudge = req.body?.sizeNudge === false ? null : sizeNudgeSuffix(req.body?.size);
      const generationPrompt = internal.kieRecovery?.actualPrompt ?? (storyboardPrefix + prompt + elementSuffix
        + (backgroundPreset ? ` ${backgroundPromptSuffix(backgroundPreset, "image")}` : "")
        + (sizeNudge ? ` ${sizeNudge}` : ""));
      const moderationCheck = validateModeration(ctx, moderation);
      if (moderationCheck.error) return fail(400, { error: moderationCheck.error });
      const referencePayload = summarizeReferencePayload(mergedReferences as string[]);
      const refCheckResult = validateAndNormalizeRefs(mergedReferences as string[]);
      if (refCheckResult.error) {
        return fail(400, { error: refCheckResult.error, code: refCheckResult.code });
      }
      const refCheck = refCheckResult as Extract<typeof refCheckResult, { refs: string[] }>;
      const incomingProviderUrl = typeof req.body?.providerUrl === "string" && req.body.providerUrl.startsWith("http")
        ? req.body.providerUrl
        : null;
      const providerRefCount = activeProvider === "grok" || activeProvider === "grok-api"
        ? refCheck.refs.length + (incomingProviderUrl ? 1 : 0)
        : refCheck.refs.length;
      const providerReferenceLimit = deriveReferenceLimit(activeProvider, "edit");
      if ((activeProvider === "grok" || activeProvider === "agy" || activeProvider === "grok-api" || activeProvider === "gemini-api") && providerRefCount > providerReferenceLimit!) {
        return fail(400, {
          error: `${activeProvider === "agy" ? "Agy" : "Grok"} image editing supports up to ${providerReferenceLimit} reference images`,
          code: activeProvider === "agy" ? "AGY_REF_TOO_MANY" : "GROK_REF_TOO_MANY",
          requestId,
        });
      }
      if (activeProvider === "atlascloud" && providerRefCount > providerReferenceLimit!) {
        return fail(400, {
          error: `Atlas Cloud image editing supports up to ${providerReferenceLimit} reference images`,
          code: "ATLASCLOUD_REF_TOO_MANY",
          requestId,
        });
      }
      if (activeProvider === "minimax" && providerRefCount > providerReferenceLimit!) {
        return fail(400, {
          error: `MiniMax image editing supports up to ${providerReferenceLimit} subject reference`,
          code: "MINIMAX_REF_TOO_MANY",
          requestId,
        });
      }
      // Refuse loudly rather than dropping the input: lib/naiImageAdapter.ts is
      // text-to-image only, so a reference passed here would be ignored and the
      // user would get an unrelated image back believing they had edited one.
      if (getProviderSurfaceSupport(activeProvider ?? "", "generate")?.references === false && providerRefCount > 0) {
        return fail(400, {
          error: activeProvider === "kie" ? "KIE text-to-image does not accept reference images" : "NovelAI image generation does not accept reference images yet",
          code: activeProvider === "kie" ? "KIE_REF_UNSUPPORTED" : "NAI_REF_UNSUPPORTED",
          requestId,
        });
      }
      const admission = checkImageExecutionAdmission(ctx, {
        provider: activeProvider, surface: "classic", referenceCount: providerRefCount,
      });
      if (admission) {
        return fail(admission.status, { error: admission.message, code: admission.code, requestId });
      }
      // --- The ledger: who is asking, and is it already known? Nothing is sent before this. ---
      const core = getRunCore();
      const generatedDir = ctx.config.storage.generatedDir;
      const submitInput: ClassicSubmitInput = {
        ctx, core, surface: "generate", body: req.body, requestId, idempotencyKey, sessionId, count,
        lane: pinLane(ctx, { provider: activeProvider, model: imageModel, imageToolModel }),
        params: classicGenerateParams({ provider: activeProvider, model: imageModel, imageToolModel, reasoningEffort, size: effectiveSize, quality,
          format: String(format), moderation, webSearchEnabled, promptMode: normalizedPromptMode, prompt: generationPrompt, elementIds: appliedElementIds,
          backgroundPreset, storyboard: storyboardActive }),
        legacyParams: legacyClassicGenerateParams({ provider: activeProvider, model: imageModel, imageToolModel, reasoningEffort, size: effectiveSize, quality,
          format: String(format), moderation, promptMode: normalizedPromptMode, webSearchEnabled, backgroundPreset, storyboard: storyboardActive, prompt: generationPrompt }),
        inputs: classicPlanInputs({ prompt: generationPrompt, references: refCheck.refDetails.map((detail) => detail.b64) }),
        size: effectiveSize, supersedes: supersedesIdsOf(req.body),
        clientSnapshot: { surface: "generate", prompt, provider: activeProvider, model: imageModel, size: effectiveSize, quality, count },
      };
      let attempts: AttemptOutcome["attempt"][] = [];
      if (internal.kieRecovery) {
        const resumed = await resumeClassicKie(core, requestId, submitInput);
        if (resumed === "settled") return;
        if (resumed === "unavailable") return fail(409, { error: "The saved request can no longer be resumed", code: "KIE_RECOVERY_UNAVAILABLE", requestId });
        attempts = [resumed.attempt];
      } else {
        const outcome = await submitClassicRun(submitInput);
        if (outcome.kind === "duplicate" && !outcome.conflict) return await answerRepeat(ctx, res, requestId, asyncMode, outcome.run);
        if (outcome.kind === "duplicate" || outcome.kind === "id-conflict") {
          const answer = conflictAnswer(outcome, requestId);
          return fail(answer.status, answer.body);
        }
        if (outcome.kind === "uncertain") {
          const answer = uncertainAnswer(outcome, requestId);
          return fail(answer.status, answer.body);
        }
        attempts = outcome.attempts;
      }
      plannedAttempts = attempts.filter((attempt) => attempt.status === "planned");
      const started = internal.kieRecovery && listJobs().some(job => job.requestId === requestId)
        ? { ok: true as const } : startJob({
        respectCanceledTombstone: !!internal.kieRecovery,
        requestId,
        kind: "classic",
        prompt,
        meta: {
          kind: "classic",
          sessionId,
          parentNodeId: null,
          clientNodeId,
          quality,
          model: imageModel,
          ...(imageToolModel ? { imageToolModel } : {}),
          size: effectiveSize,
          n: count,
          refsCount: providerRefCount,
          referenceBytes: referencePayload.referenceBytes,
          referenceB64Chars: referencePayload.referenceB64Chars,
          composerPrompt,
          composerInsertedPrompts,
        },
      });
      if (started && isStartJobFailure(started)) {
        for (const planned of plannedAttempts) core.failBeforeSubmission(planned.id, Object.assign(new Error("The request was not admitted"), { code: started.code }));
        plannedAttempts = [];
        const status = started.code === "TOO_MANY_JOBS" ? 429 : 409;
        if (started.code === "TOO_MANY_JOBS") {
          res.setHeader("Retry-After", String(INFLIGHT_RETRY_AFTER_SECONDS));
        }
        return fail(status, {
          error: started.code === "TOO_MANY_JOBS"
            ? "Too many concurrent generation jobs"
            : "Request ID already in use",
          code: started.code,
          requestId,
        });
      }
      jobOwned = true;
      registerJobAbortController(requestId, cancelController);
      if (asyncMode) {
        res.status(202).json({ requestId, async: true });
      }
      setJobPhase(requestId, "streaming");
      if (asyncMode) publish(requestId, "phase", { requestId, phase: "streaming" });
      const client = req.get("x-imggen2-client") || "ui";
      const referenceDiagnostics = refCheck.referenceDiagnostics || [];
      const referenceMismatchCount = referenceDiagnostics.filter((ref) => ref.warnings?.includes("mime_mismatch")).length;
      logEvent("generate", "request", {
        requestId,
        client,
        provider: activeProvider,
        quality,
        model: imageModel,
        ...(imageToolModel ? { imageToolModel } : {}),
        size: effectiveSize,
        moderation,
        n: count,
        refs: providerRefCount,
        referenceBytes: referencePayload.referenceBytes,
        referenceMismatchCount,
        refDetectedMimes: [...new Set(referenceDiagnostics.map((ref) => ref.detectedMime).filter(Boolean))].join(","),
        refDeclaredMimes: [...new Set(referenceDiagnostics.map((ref) => ref.declaredMime).filter(Boolean))].join(","),
        sessionId,
        clientNodeId,
        promptChars: typeof prompt === "string" ? prompt.length : 0,
        promptMode: normalizedPromptMode,
        webSearchEnabled,
      });
      const startTime = Date.now();
      const mimeMap: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
      const providerForcesJpeg = activeProvider === "grok" || activeProvider === "agy" || activeProvider === "grok-api" || activeProvider === "gemini-api" || activeProvider === "atlascloud" || activeProvider === "minimax";
      // An alpha-bearing result must never be persisted through a lossy opaque
      // format: embedImageMetadata re-encodes with sharp.toFormat(), so a JPEG
      // here silently flattens the transparency we just asked for.
      const effectiveFormat = backgroundParams
        ? (backgroundParams.outputFormat ?? "png")
        : (providerForcesJpeg ? "jpeg" : String(format));
      const mime = mimeMap[effectiveFormat] || "image/png";
      await mkdir(generatedDir, { recursive: true });
      const resultContext: GenerateResultContext = {
        body: req.body, version: ctx.packageVersion, requestId, sessionId, clientNodeId, prompt, generationPrompt, activeProvider, imageModel, imageToolModel,
        quality, effectiveSize, moderation, reasoningEffort, promptMode: normalizedPromptMode, composerPrompt, composerInsertedPrompts, webSearchEnabled,
        providerRefCount, backgroundPreset, backgroundParams, mime, effectiveFormat,
        elements: { applied: appliedElementIds, dropped: elementDroppedRefs, readFailures: elementRefReadFailures },
      };
      plannedAttempts = [];
      const { outcomes, generated } = await runClassicAttempts({
        ctx, core, attempts, requestId, signal: cancelController.signal, generatedDir, resuming: Boolean(internal.kieRecovery),
        kieRecovery: internal.kieRecovery, idempotencyKey, asyncMode, provider: activeProvider, format, references: refCheck.refDetails,
        providerUrl: incomingProviderUrl, backgroundPreset, startTime, result: resultContext,
      });
      const images: Array<{ image: string; filename: string; revisedPrompt: string | null; providerUrl?: string | undefined; createdAt: number }> = [];
      let totalUsage: Record<string, number> | null = null;
      let totalWebSearchCalls = 0;
      let firstRetryMeta: Record<string, unknown> | null = null;
      const unresolved: Array<Record<string, unknown>> = [];
      for (const entry of outcomes) {
        const image = generated.get(entry.attempt.id);
        if (entry.state !== "succeeded" || !image) {
          unresolved.push({ attemptId: entry.attempt.id, state: entry.state, code: entry.attempt.reasonCode });
          continue;
        }
        const filename = entry.committed.filename;
        if (activeProvider === "kie") await markKieSaved(requestId, filename);
        generateImageThumbnailFromBuffer(Buffer.from(image.commit.b64, "base64"), join(generatedDir, filename)).catch(() => {});
        images.push({ image: image.dataUrl, filename, revisedPrompt: image.revisedPrompt,
          ...(image.providerUrl ? { providerUrl: image.providerUrl } : {}), createdAt: image.createdAt });
        firstRetryMeta ??= image.retryMeta;
        if (image.usage) {
          if (!totalUsage) totalUsage = { ...image.usage };
          else for (const [key, amount] of Object.entries(image.usage)) if (typeof amount === "number") totalUsage[key] = (totalUsage[key] || 0) + amount;
        }
        totalWebSearchCalls = activeProvider === "grok" || activeProvider === "grok-api"
          ? Math.max(totalWebSearchCalls, image.webSearchCalls) : totalWebSearchCalls + image.webSearchCalls;
      }
      if (images.length === 0) {
        const failures = outcomes.filter((entry): entry is Exclude<AttemptOutcome, { state: "succeeded" }> => entry.state !== "succeeded");
        const worst = failures.find(isInDoubt) ?? failures[0];
        const doubt = worst && isInDoubt(worst) ? doubtFields(worst) : {};
        if (isJobCanceled(requestId) || (worst && isGenerationCanceledError(worst.error))) {
          const gone = makeGenerationCanceledError();
          finishCanceled = true;
          if (doubt.outcome) finishMeta = { outcome: "unknown", runId: doubt.runId, attemptId: doubt.attemptId };
          return fail(gone.status, { error: gone.message, code: gone.code, requestId, ...doubt });
        }
        if (doubt.outcome) finishMeta = { outcome: "unknown", runId: doubt.runId, attemptId: doubt.attemptId };
        const firstErr = worst?.error as { code?: string; status?: number; message?: string } | undefined;
        if (firstErr?.code) {
          return fail(firstErr.status || 500, {
            error: firstErr.message,
            code: firstErr.code,
            ...upstreamErrorFields(firstErr as Record<string, unknown>),
            requestId,
            ...doubt,
          });
        }
        return fail(500, { error: "All generation attempts failed", code: "GENERATE_ALL_FAILED", requestId, ...doubt });
      }
      const elapsed = +((Date.now() - startTime) / 1000).toFixed(1);
      const firstRevised = images[0]?.revisedPrompt || null;
      const extra = {
        usage: totalUsage,
        provider: activeProvider,
        reasoningEffort,
        webSearchCalls: totalWebSearchCalls,
        quality,
        size: effectiveSize,
        moderation,
        model: imageModel,
        ...(imageToolModel ? { imageToolModel } : {}),
        warnings: qualityWarnings,
        revisedPrompt: firstRevised,
        ...(activeProvider === "kie" ? { actualPrompt: generationPrompt } : {}),
        promptMode: normalizedPromptMode,
        webSearchEnabled,
        ...(firstRetryMeta || {}),
        // Some of the images asked for did not arrive: the ones that did are kept, and these say what became of the rest.
        ...(unresolved.length > 0 ? { partial: true, unresolved } : {}),
        runId: submitRunId(attempts),
      };
      const firstImage = images[0];
      if (count === 1 && firstImage) {
        finishHttpStatus = 200;
        finishMeta = { filenames: [firstImage.filename], imageCount: 1, usage: totalUsage, webSearchCalls: totalWebSearchCalls };
        logEvent("generate", "saved", { requestId, imageCount: 1, elapsedMs: Date.now() - startTime, filename: firstImage.filename, });
        succeed({
          image: firstImage.image,
          elapsed,
          filename: firstImage.filename,
          requestId,
          providerUrl: firstImage.providerUrl ?? null,
          createdAt: firstImage.createdAt,
          ...extra,
        });
      } else {
        finishHttpStatus = 200;
        finishMeta = { filenames: images.map((image) => image.filename), imageCount: images.length, usage: totalUsage, webSearchCalls: totalWebSearchCalls, ...(unresolved.length ? { unresolved: unresolved.length } : {}) };
        logEvent("generate", "saved", { requestId, imageCount: images.length, elapsedMs: Date.now() - startTime, });
        succeed({ images, elapsed, count: images.length, requestId, ...extra });
      }
    } catch (e) {
      const err = errInfo(e);
      const ext = (err.raw && typeof err.raw === "object" ? err.raw as Record<string, unknown> : {});
      const fallbackCode = err.code || classifyUpstreamError(err.message);
      if (isGenerationCanceledError(err.raw) || isJobCanceled(requestId)) {
        const canceled = makeGenerationCanceledError();
        finishCanceled = true;
        return fail(canceled.status, {
          error: canceled.message,
          code: canceled.code,
          requestId,
        });
      }
      finishErrorCode = fallbackCode || "GENERATE_FAILED";
      logError("generate", "error", err.raw, { requestId, code: finishErrorCode });
      fail(err.status || 500, {
        error: err.message,
        code: finishErrorCode,
        ...upstreamErrorFields(ext),
        requestId,
      });
    } finally {
      if (jobOwned) finishJob(requestId, {
        canceled: finishCanceled,
        status: finishStatus,
        httpStatus: finishHttpStatus,
        errorCode: finishErrorCode,
        meta: finishMeta,
      });
      if (jobOwned && req.body?.provider === "kie") await releaseKieOwner(requestId);
      for (const planned of plannedAttempts) {
        try {
          getRunCore().failBeforeSubmission(planned.id, new Error("The request ended before this attempt was sent"));
        } catch (settleError) {
          logError("generate", "planned_attempt_not_closed", settleError, { requestId, attemptId: planned.id });
        }
      }
      appendGenerationRequestLog(ctx.config.storage.generationRequestLogFile, {
        id: randomBytes(8).toString("hex"),
        requestId,
        createdAt: Date.now(),
        prompt: typeof req.body?.prompt === "string" ? req.body.prompt : "",
        requested: parseInt(req.body?.n) || 1,
        succeeded: finishStatus === "completed" ? ((finishMeta.imageCount as number) ?? 1) : 0,
        error: finishStatus === "error" ? (finishErrorCode ?? "unknown") : null,
        errorMessage: finishStatus === "error" ? (finishErrorMessage ?? null) : null,
      }).catch(() => {});
    }
}

function submitRunId(attempts: ReadonlyArray<{ runId: string }>): string | null {
  return attempts[0]?.runId ?? null;
}

/** A request the ledger already has: still running, it points the caller at the job to follow; settled, it gets the stored outcome. Nothing is sent. */
async function answerRepeat(ctx: RuntimeContext, res: Response, requestId: string, asyncMode: boolean, run: Parameters<typeof replayAnswer>[2]): Promise<void> {
  if (!isSettledRun(run)) {
    res.status(202).json({ requestId: run.requestId, async: true, idempotentReplay: true, deduplicated: true, state: run.status });
    return;
  }
  const answer = await replayAnswer(getRunCore().db, ctx, run);
  // A client that follows the job events waits for a terminal one on the id it asked with; give it the stored outcome there too.
  // A settled run has no job left; one running under the id is another request's, and its channel must not end with this answer.
  if (asyncMode && getJobPhase(requestId) === null) publishJobEvent(requestId, answer.body.ok === true ? "done" : "error", { ...answer.body, requestId });
  res.status(answer.status).json(answer.body);
}
