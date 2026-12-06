import { mkdir } from "fs/promises";
import { SEGMENTS_DIR_NAME } from "../lib/appPaths.js";
import { join } from "path";
import type { Express, Request, Response } from "express";
import { generateImageThumbnailFromBuffer } from "../lib/imageThumb.js";
import { resolveGrokQualityModel } from "../lib/imageModels.js";
import { classifyUpstreamError } from "../lib/errorClassify.js";
import { normalizeOAuthParams } from "../lib/oauthNormalize.js";
import { resolveProviderOptions } from "../lib/providerOptions.js";
import { prepareImageExecution } from "../lib/providers/execution/index.js";
import { checkImageExecutionAdmission } from "../lib/providers/execution/admission.js";
import { startJob, finishJob, registerJobAbortController, isJobCanceled, isStartJobFailure, INFLIGHT_RETRY_AFTER_SECONDS } from "../lib/inflight.js";
import {
  isGenerationCanceledError,
  makeGenerationCanceledError,
} from "../lib/generationCancel.js";
import { logEvent, logError, logWarn } from "../lib/logger.js";
import { hasPngAlphaChannel, parsePngInfo } from "../lib/pngInfo.js";

import { errInfo } from "../lib/errInfo.js";
import { requireRuntimeContext, type RouteRuntimeContext, type RuntimeContext } from "../lib/runtimeContext.js";
import { errorEnvelopeFields } from "../lib/errors/envelope.js";
import { upstreamLabelFields } from "../lib/diagnosticLabel.js";
import { getProviderSurfaceSupport } from "../lib/providers/derive.js";
import { normalizeBodyRequestId } from "../lib/generationInputValidation.js";
import { getRunCore } from "../lib/engine/service.js";
import { pinLane } from "../lib/engine/lanePin.js";
import { submitClassicRun } from "../lib/engine/classic/submit.js";
import { supersedesIdsOf } from "../lib/engine/classic/intent.js";
import { classicPlanInputs } from "../lib/engine/classic/inputs.js";
import { IdempotencyKeyInvalid, readIdempotencyKey } from "../lib/engine/classic/idempotencyKey.js";
import { conflictAnswer, isSettledRun, replayAnswer, uncertainAnswer } from "../lib/engine/classic/respond.js";
import { doubtFields, driveClassicAttempt, isInDoubt } from "../lib/engine/classic/drive.js";
import { keepProviderBytes } from "../lib/engine/classic/keep.js";
import { toEditedImage, type EditedImage, type EditResultContext } from "../lib/engine/classic/editResult.js";
import type { AttemptOutcome } from "../lib/engine/core.js";
import { parseSelection, planSelectionEdit, selectionAnswer, selectionModeFor, selectionRecord, type SelectionEditPlan } from "../lib/engine/classic/selectionEdit.js";
import { SelectionError } from "../lib/segments/selectionMask.js";
import type { SegmentEditMode, SegmentSelection } from "../shared/segments/selection.js";
function validateModeration(ctx: RuntimeContext, moderation: unknown) {
  if (typeof moderation !== "string" || !ctx.config.oauth.validModeration.has(moderation)) {
    return { error: "moderation must be one of: auto, low" };
  }
  return { moderation };
}

const MAX_EDIT_MASK_BYTES = 16 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function stripPngDataUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/^data:image\/png;base64,/, "");
}

interface PngDecodeResult {
  b64?: string;
  buffer?: Buffer;
  info?: ReturnType<typeof parsePngInfo>;
  error?: string;
  code?: string;
}

function decodePngDataUrl(value: unknown, invalidCode: string, pngCode: string): PngDecodeResult {
  const b64 = stripPngDataUrl(value).replace(/\s+/g, "");
  if (!b64 || b64.length % 4 !== 0 || !BASE64_RE.test(b64)) {
    return { error: "image must be valid base64", code: invalidCode };
  }
  const buffer = Buffer.from(b64, "base64");
  if (buffer.length === 0 || buffer.toString("base64").replace(/=+$/, "") !== b64.replace(/=+$/, "")) {
    return { error: "image must be valid base64", code: invalidCode };
  }
  const info = parsePngInfo(buffer);
  if (info.error) return { error: "image must be a PNG image", code: pngCode };
  return { b64, buffer, info };
}

interface MaskValidationResult {
  mask?: string | null | undefined;
  maskBytes?: number | undefined;
  maskBuffer?: Buffer | undefined;
  sourceBuffer?: Buffer | undefined;
  error?: string | undefined;
  code?: string | undefined;
}

function validateEditMask(imageB64: unknown, mask: unknown): MaskValidationResult {
  if (mask == null) return { mask: null, maskBytes: 0 };
  if (typeof mask !== "string" || mask.length === 0) {
    return { error: "mask must be a PNG data URL or base64 string", code: "INVALID_EDIT_MASK" };
  }
  const maskCheck = decodePngDataUrl(mask, "INVALID_EDIT_MASK_BASE64", "INVALID_EDIT_MASK_PNG");
  if (maskCheck.error || !maskCheck.buffer || !maskCheck.info) return maskCheck;
  if (maskCheck.buffer.length > MAX_EDIT_MASK_BYTES) {
    return { error: "mask is too large", code: "EDIT_MASK_TOO_LARGE" };
  }
  if (!hasPngAlphaChannel(maskCheck.info)) {
    return { error: "mask PNG must include an alpha channel", code: "EDIT_MASK_NO_ALPHA" };
  }
  const imageCheck = decodePngDataUrl(imageB64, "INVALID_EDIT_IMAGE_BASE64", "INVALID_EDIT_IMAGE_PNG");
  if (imageCheck.error || !imageCheck.buffer || !imageCheck.info) return imageCheck;
  if (imageCheck.info.width !== maskCheck.info.width || imageCheck.info.height !== maskCheck.info.height) {
    return { error: "mask dimensions must match image dimensions", code: "EDIT_MASK_DIMENSION_MISMATCH" };
  }
  return { mask: maskCheck.b64, maskBytes: maskCheck.buffer.length, maskBuffer: maskCheck.buffer, sourceBuffer: imageCheck.buffer };
}

/** A failed or in-doubt attempt, carried to the one place that turns errors into the response, with what the ledger says about it. */
class OutcomeFailure extends Error {
  constructor(readonly raw: unknown, readonly doubt: Record<string, unknown>) { super(raw instanceof Error ? raw.message : String(raw)); }
}

const b64Of = (value: string): string => value.replace(/^data:[^;,]+;base64,/, "");

export function registerEditRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  app.post("/api/edit", async (req: Request, res: Response) => {
    const requestId = normalizeBodyRequestId(req.body?.requestId, req.id);
    let finishStatus = "completed";
    let finishHttpStatus;
    let finishErrorCode;
    let finishMeta: Record<string, unknown> = {};
    let finishCanceled = false;
    let jobOwned = false;
    let plannedAttempt: { id: string } | null = null;
    const cancelController = new AbortController();
    try {
      const {
        prompt,
        image: bodyImage,
        mask: rawMask,
        selection: rawSelection,
        quality: rawQuality = "medium",
        size = "1024x1024",
        moderation = "low",
        provider = "oauth",
        mode: promptMode = "auto",
        model: rawModel,
        imageToolModel: rawImageToolModel,
        reasoningEffort: rawReasoningEffort,
        webSearchEnabled: rawWebSearchEnabled = true,
      } = req.body;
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
        finishStatus = "error";
        finishHttpStatus = providerOptions.status;
        finishErrorCode = providerOptions.code;
        return res.status(providerOptions.status).json({ error: providerOptions.error, code: providerOptions.code });
      }
      const imageModel = providerOptions.model;
      const imageToolModel = providerOptions.imageToolModel;
      const reasoningEffort = providerOptions.reasoningEffort;
      let imageB64 = bodyImage;
      let selectionPlan: SelectionEditPlan | null = null;
      let selectionMode: SegmentEditMode | null = null;
      let selectionInput: SegmentSelection | null = null;
      if (rawSelection !== undefined) {
        // A selection names the picture and its cut-outs; the server makes the image and the masks, so none may come with it.
        if (bodyImage !== undefined || rawMask !== undefined) throw new SelectionError("SELECTION_WITH_IMAGE", 400, "A selection edit sends no image or mask");
        selectionInput = parseSelection(rawSelection);
        selectionMode = selectionModeFor(providerOptions.provider);
      }
      const webSearchEnabled = providerOptions.webSearchEnabled;
      const activeProvider = providerOptions.provider;
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : null;
      const normalizedPromptMode = promptMode === "direct" ? "direct" : "auto";

      const admission = checkImageExecutionAdmission(ctx, {
        provider: activeProvider, surface: "edit", referenceCount: 0, hasSource: true,
        // A `native` GPT mask is the render's own field and takes no input slot; every other mask rides as an input image.
        hasMaskGuide: (Boolean(rawMask) || selectionMode === "mask") && !(activeProvider === "oauth" && ctx.config.imageLane.maskField === "native"),
      });
      if (admission) {
        finishStatus = "error";
        finishHttpStatus = admission.status;
        finishErrorCode = admission.code;
        return res.status(admission.status).json({
          error: admission.message, code: admission.code, requestId,
          ...errorEnvelopeFields({ code: admission.code, status: admission.status }),
        });
      }

      const started = startJob({
        requestId,
        kind: "classic",
        prompt,
        meta: {
          kind: "edit",
          sessionId,
          quality,
          model: imageModel,
          ...(imageToolModel ? { imageToolModel } : {}),
          size: providerOptions.size,
        },
      });
      if (started && isStartJobFailure(started)) {
        const status = started.code === "TOO_MANY_JOBS" ? 429 : 409;
        if (started.code === "TOO_MANY_JOBS") {
          res.setHeader("Retry-After", String(INFLIGHT_RETRY_AFTER_SECONDS));
        }
        return res.status(status).json({
          error: started.code === "TOO_MANY_JOBS"
            ? "Too many concurrent generation jobs"
            : "Request ID already in use",
          code: started.code,
          requestId,
        });
      }
      jobOwned = true;
      registerJobAbortController(requestId, cancelController);

      if (!prompt || !(imageB64 || rawSelection !== undefined)) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "INVALID_EDIT_INPUT";
        return res.status(400).json({ error: "Prompt and image are required" });
      }
      if (activeProvider === "fal") {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "FAL_SURFACE_UNSUPPORTED";
        return res.status(400).json({ error: "The fal lane runs from forms and graph nodes only", code: "FAL_SURFACE_UNSUPPORTED",
          ...errorEnvelopeFields({ code: "FAL_SURFACE_UNSUPPORTED", status: 400 }) });
      }
      // A lane that cannot edit at all keeps the refusals below (NovelAI's among them); a selection is refused with its own code first.
      if (selectionInput && !selectionMode) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "SELECTION_LANE_UNSUPPORTED";
        return res.status(400).json({ error: "This lane cannot edit a selection", code: "SELECTION_LANE_UNSUPPORTED", ...errorEnvelopeFields({ code: "SELECTION_LANE_UNSUPPORTED", status: 400 }) });
      }
      // Comfy joins this list because inpainting needs a LoadImageMask node,
      // which is a binding-schema extension rather than a request flag.
      // NovelAI joins this list because its infill is a distinct action with its
      // own model ids, not a mask flag on generate; accepting a mask here would
      // silently drop it.
      if (getProviderSurfaceSupport(activeProvider ?? "", "edit")?.mask === false && rawMask) {
        finishStatus = "error";
        finishHttpStatus = 400;
        const code = activeProvider === "agy" ? "AGY_MASK_UNSUPPORTED" : activeProvider === "gemini-api" ? "GEMINI_API_MASK_UNSUPPORTED" : activeProvider === "atlascloud" ? "ATLASCLOUD_MASK_UNSUPPORTED" : activeProvider === "minimax" ? "MINIMAX_MASK_UNSUPPORTED" : activeProvider === "nai" ? "NAI_MASK_UNSUPPORTED" : activeProvider === "comfy" ? "COMFY_MASK_UNSUPPORTED" : "GROK_MASK_UNSUPPORTED";
        const label = activeProvider === "agy" ? "Agy" : activeProvider === "gemini-api" ? "Gemini API" : activeProvider === "atlascloud" ? "Atlas Cloud" : activeProvider === "minimax" ? "MiniMax" : activeProvider === "nai" ? "NovelAI" : activeProvider === "comfy" ? "ComfyUI" : "Grok";
        return res.status(400).json({ error: `${label} provider does not support mask editing`, code, ...errorEnvelopeFields({ code, status: 400 }) });
      }
      // The edit route always carries a source image, and lib/naiImageAdapter.ts
      // is text-to-image only. Dispatching here would ignore that image and
      // return an unrelated generation, so the lane refuses instead. NovelAI's
      // img2img and infill are separate actions and a follow-on unit.
      if (getProviderSurfaceSupport(activeProvider ?? "", "edit")?.supported === false) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "NAI_EDIT_UNSUPPORTED";
        return res.status(400).json({
          error: "NovelAI image editing is not supported yet",
          code: "NAI_EDIT_UNSUPPORTED",
          ...errorEnvelopeFields({ code: "NAI_EDIT_UNSUPPORTED", status: 400 }),
        });
      }
      if (selectionInput && selectionMode) {
        // Only now, with the job registered and every refusal that costs nothing behind it: the plan is the heavy part, so a cancel or a
        // duplicate request must reach a request that has not paid for it yet.
        selectionPlan = await planSelectionEdit(ctx.config.storage.generatedDir, selectionInput, providerOptions.provider, selectionMode,
          [SEGMENTS_DIR_NAME, ctx.config.storage.trashDirName], cancelController.signal);
        imageB64 = selectionPlan.sourceB64;
      }
      const effectiveSize = selectionPlan?.size ?? providerOptions.size;
      // The edit mask of a selection goes to a lane that takes masks and to no other; the same validation then holds for both kinds of mask.
      const maskInput = selectionPlan ? (selectionMode === "mask" ? selectionPlan.providerMaskB64 : undefined) : rawMask;
      const maskCheck = validateEditMask(imageB64, maskInput);
      if (maskCheck.error) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = maskCheck.code;
        return res.status(400).json({ error: maskCheck.error, code: maskCheck.code, ...errorEnvelopeFields({ code: maskCheck.code, status: 400 }) });
      }
      const moderationCheck = validateModeration(ctx, moderation);
      if (moderationCheck.error) {
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "INVALID_MODERATION";
        return res.status(400).json({ error: moderationCheck.error });
      }

      let idempotencyKey: string | null;
      try {
        idempotencyKey = readIdempotencyKey(req.get("idempotency-key"), req.body?.idempotencyKey);
      } catch (keyError: unknown) {
        if (!(keyError instanceof IdempotencyKeyInvalid)) throw keyError;
        finishStatus = "error";
        finishHttpStatus = 400;
        finishErrorCode = "IDEMPOTENCY_KEY_INVALID";
        return res.status(400).json({ error: keyError.message, code: "IDEMPOTENCY_KEY_INVALID", requestId });
      }
      const core = getRunCore();
      const submitted = await submitClassicRun({
        ctx, core, surface: "edit", body: req.body, requestId, idempotencyKey, sessionId, count: 1,
        lane: pinLane(ctx, { provider: activeProvider, model: imageModel, imageToolModel }),
        params: { provider: activeProvider, model: imageModel, imageToolModel: imageToolModel ?? null, reasoningEffort: reasoningEffort ?? null,
          size: effectiveSize, quality, moderation, mode: normalizedPromptMode, webSearchEnabled, masked: Boolean(maskCheck.mask), prompt,
          ...(selectionPlan ? { selection: selectionRecord(selectionPlan) } : {}) },
        inputs: classicPlanInputs({ prompt, source: b64Of(String(imageB64)), mask: selectionPlan?.providerMaskB64 ?? maskCheck.mask ?? null }),
        size: effectiveSize, supersedes: supersedesIdsOf(req.body),
        clientSnapshot: { surface: "edit", prompt, provider: activeProvider, model: imageModel, size: effectiveSize, quality, masked: Boolean(maskCheck.mask),
          ...(selectionPlan ? { selection: selectionRecord(selectionPlan) } : {}) },
      });
      if (submitted.kind !== "created") {
        finishStatus = "error";
        if (submitted.kind === "duplicate" && !submitted.conflict) {
          finishStatus = "completed";
          const answer = isSettledRun(submitted.run) ? await replayAnswer(core.db, ctx, submitted.run)
            : { status: 202, body: { requestId: submitted.run.requestId, idempotentReplay: true, deduplicated: true, state: submitted.run.status } };
          finishHttpStatus = answer.status;
          return res.status(answer.status).json(answer.body);
        }
        const answer = submitted.kind === "uncertain" ? uncertainAnswer(submitted, requestId) : conflictAnswer(submitted, requestId);
        finishHttpStatus = answer.status;
        finishErrorCode = String(answer.body.code);
        return res.status(answer.status).json(answer.body);
      }
      const attempt = submitted.attempts[0]!;
      plannedAttempt = attempt;
      logEvent("edit", "request", {
        requestId,
        client: req.get("x-imggen2-client") || "ui",
        provider: activeProvider,
        quality,
        model: imageModel,
        ...(imageToolModel ? { imageToolModel } : {}),
        size: effectiveSize,
        moderation,
        sessionId,
        promptChars: typeof prompt === "string" ? prompt.length : 0,
        promptMode: normalizedPromptMode,
        webSearchEnabled,
        inputImageChars: typeof imageB64 === "string" ? imageB64.length : 0,
        maskPresent: Boolean(maskCheck.mask),
        maskBytes: maskCheck.maskBytes ?? 0,
        ...(selectionPlan ? { selection: selectionRecord(selectionPlan) } : {}),
      });
      const startTime = Date.now();
      const resultContext: EditResultContext = {
        version: ctx.packageVersion, requestId, prompt, activeProvider, imageModel, imageToolModel, quality, effectiveSize, moderation, reasoningEffort,
        promptMode: normalizedPromptMode, webSearchEnabled, preserveOutsideMask: ctx.config.features?.preserveOutsideMask !== false,
        maskBuffer: maskCheck.maskBuffer, sourceBuffer: maskCheck.sourceBuffer,
        ...(selectionPlan ? { selection: { keepMask: selectionPlan.masks.compositeMask, source: selectionPlan.masks.sourcePng, record: selectionRecord(selectionPlan) } } : {}),
      };
      let edited: EditedImage | undefined;
      const generatedDir = ctx.config.storage.generatedDir;
      await mkdir(generatedDir, { recursive: true });
      plannedAttempt = null;
      const outcome: AttemptOutcome = await driveClassicAttempt({
        core, attempt, requestId, signal: cancelController.signal, generatedDir,
        dispatch: async (io) => {
          const { value } = await (await prepareImageExecution(ctx, {
            surface: "edit", provider: activeProvider, requestId, onAccepted: ({ taskId }) => io.accepted(taskId),
            signal: io.signal, prompt, rawPrompt: prompt,
            sourceImage: imageB64, mask: maskCheck.mask ?? null, references: [],
            options: { model: imageModel, imageToolModel, quality, size: effectiveSize, moderation,
              mode: normalizedPromptMode, reasoningEffort, webSearchEnabled },
          })).execute();
          await keepProviderBytes(io, { b64: value.b64, kind: "edit", requestId, prompt, provider: activeProvider, model: imageModel,
            mime: (value as { mime?: string }).mime, selectionPending: selectionPlan !== null });
          edited = await toEditedImage(resultContext, value, startTime);
          return edited.commit;
        },
      }).catch((driverError: unknown) => core.settleFailure(attempt.id, driverError, false));
      if (outcome.state !== "succeeded" || !edited) {
        throw new OutcomeFailure(outcome.state === "succeeded" ? new Error("The edit produced no image") : outcome.error,
          outcome.state !== "succeeded" && isInDoubt(outcome) ? doubtFields(outcome) : {});
      }
      const filename = outcome.committed.filename;
      generateImageThumbnailFromBuffer(Buffer.from(edited.commit.b64, "base64"), join(generatedDir, filename)).catch(() => {});
      const elapsed = +((Date.now() - startTime) / 1000).toFixed(1);
      finishHttpStatus = 200;
      finishMeta = { filename, imageChars: edited.commit.b64.length }; finishMeta.usage = edited.usage;
      logEvent("edit", "saved", {
        requestId,
        filename,
        imageChars: edited.commit.b64.length,
        elapsedMs: Date.now() - startTime,
      });

      res.json({
        image: edited.dataUrl,
        elapsed,
        reasoningEffort,
        filename,
        alphaVerified: edited.alphaVerified,
        alphaReason: edited.alphaReason,
        usage: edited.usage,
        provider: activeProvider,
        model: activeProvider === "grok" ? resolveGrokQualityModel(imageModel, quality) : imageModel,
        ...(imageToolModel ? { imageToolModel } : {}),
        moderation,
        warnings: qualityWarnings,
        revisedPrompt: edited.revisedPrompt,
        promptMode: normalizedPromptMode,
        webSearchCalls: edited.webSearchCalls,
        webSearchEnabled,
        providerUrl: edited.providerUrl,
        createdAt: edited.createdAt,
        runId: outcome.attempt.runId,
        ...(selectionPlan ? { selection: selectionAnswer(selectionPlan, edited.alignment) } : {}),
      });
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
        return res.status(canceled.status).json({
          error: canceled.message,
          code: canceled.code,
          requestId,
          ...errorEnvelopeFields(canceled),
          ...doubt,
        });
      }
      finishStatus = "error";
      finishHttpStatus = err.status || 500;
      finishErrorCode = doubt.outcome ? "JOB_TRACKING_TIMEOUT" : fallbackCode || "EDIT_FAILED";
      // A refused selection is an answer to the request, not a fault of the server.
      if (thrown instanceof SelectionError) logWarn("edit", "selection_refused", { requestId, code: thrown.code });
      else logError("edit", "error", err.raw, { requestId, code: finishErrorCode });
      res.status(err.status || 500).json({
        error: err.message,
        code: fallbackCode,
        ...errorEnvelopeFields(err.raw),
        ...upstreamLabelFields(ext),
        diagnosticReason: ext.diagnosticReason || null,
        retryKind: ext.retryKind || null,
        initialEventCount: ext.initialEventCount ?? null,
        initialEventTypes: ext.initialEventTypes || null,
        referencesDroppedOnRetry: ext.referencesDroppedOnRetry ?? null,
        developerPromptDroppedOnRetry: ext.developerPromptDroppedOnRetry ?? null,
        webSearchDroppedOnRetry: ext.webSearchDroppedOnRetry ?? null,
        fallbackEventCount: ext.fallbackEventCount ?? null,
        fallbackEventTypes: ext.fallbackEventTypes || null,
        fallbackImageCallSeen: ext.fallbackImageCallSeen ?? null,
        fallbackImageResultCount: ext.fallbackImageResultCount ?? null,
        errorEventCount: ext.eventCount ?? null,
        eventTypes: ext.eventTypes || null,
        webSearchCalls: ext.webSearchCalls ?? null,
        responseDiagnostics: ext.responseDiagnostics || null,
        toolTypes: ext.toolTypes || null,
        toolChoiceKind: ext.toolChoiceKind || null,
        requestId,
        ...doubt,
      });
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
          logError("edit", "planned_attempt_not_closed", settleError, { requestId, attemptId: plannedAttempt.id });
        }
      }
    }
  });
}
