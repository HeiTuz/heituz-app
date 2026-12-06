import { config } from "../../../config.js";
import { createOAuthJobDeadline, normalizeOAuthTimeout, OAuthJobAbort, throwIfOAuthAborted } from "../../oauthJobDeadline.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { isNonRetryableGenerationError, normalizeGenerationFailure, type UpstreamErr } from "../../generationErrors.js";
import { throwIfJobCanceled } from "../../generationCancel.js";
import { tetherOf } from "../../detachedTransport.js";
import { logEvent } from "../../logger.js";
import { generateViaResponses, generateBatchViaResponses, editViaResponses, generateMultimodeViaResponses } from "./openaiOperations.js";
import type {
  ExecutionProgress, ExecutionSurface, ImageExecutionRequest, PreparedImageExecution,
  SingleImageExecutionResult, SequenceImageExecutionResult,
} from "../execution/types.js";

export type OpenaiRequest = ImageExecutionRequest & { provider: "oauth" | "api" };

/** One prepared OAuth operation owns its remaining budget across caller retries. */
function withPreparedOAuthBudget<T>(ctx: RuntimeContext, request: OpenaiRequest,
  run: (signal: AbortSignal) => Promise<T>): () => Promise<T> {
  if (request.provider === "api") return () => run(request.signal);
  let deadlineAt: number | undefined;
  return async () => {
    throwIfOAuthAborted(request.signal);
    if (deadlineAt === undefined) {
      const duration = normalizeOAuthTimeout(ctx.config?.oauth?.generationTimeoutMs ?? config.oauth.generationTimeoutMs);
      deadlineAt = duration > 0 ? performance.now() + duration : Infinity;
    }
    const remaining = deadlineAt - performance.now();
    if (remaining <= 0) throw new OAuthJobAbort("job-timeout");
    const lifetime = createOAuthJobDeadline(remaining, request.signal);
    try {
      return await run(lifetime.signal);
    } finally {
      lifetime.dispose();
    }
  };
}

export function isOpenaiRequest(request: ImageExecutionRequest): request is OpenaiRequest {
  return request.provider === "oauth" || request.provider === "api";
}

/** Direct mode on the GPT account lane can ask for the images of one prompt in a single request (`n`); the planner's modes and the API lane cannot. */
function prepareOpenaiBatch(
  ctx: RuntimeContext, request: Extract<OpenaiRequest, { surface: "classic" }>,
): Pick<PreparedImageExecution<"classic">, "executeBatch"> {
  if (request.provider !== "oauth" || request.options.mode !== "direct") return {};
  const { prompt, requestId, background } = request;
  const { model, imageToolModel, quality, size, moderation, reasoningEffort } = request.options;
  const generateMany = (signal: AbortSignal, count: number) => generateBatchViaResponses(
    prompt, quality, size, moderation, request.references, requestId ?? null, ctx,
    { model, imageToolModel, reasoningEffort, signal, outputFormat: request.outputFormat, outputCompression: request.outputCompression,
      ...(background ? { background: background.background } : {}),
      ...(background?.outputFormat ? { outputFormat: background.outputFormat } : {}) }, count,
  ).catch((error: unknown) => { throw normalizeGenerationFailure(error as UpstreamErr, { safetyMessage: "Content generation refused" }); });
  return { executeBatch: (count: number) => withPreparedOAuthBudget(ctx, request, (signal) => generateMany(signal, count))() };
}

function prepareOpenaiClassic(
  ctx: RuntimeContext, request: Extract<OpenaiRequest, { surface: "classic" }>,
  progress?: ExecutionProgress,
): PreparedImageExecution<"classic"> {
  const { provider: activeProvider, prompt: generationPrompt, requestId, background: backgroundParams } = request;
  const { model: imageModel, imageToolModel, quality, size: effectiveSize, moderation,
    mode: normalizedPromptMode, reasoningEffort, webSearchEnabled } = request.options;
  // Scalars are captured at prepare; references and ctx stay live per attempt.
  // API keeps the caller signal live; OAuth uses the invocation deadline signal.
  const generateOne = async (signal: AbortSignal): Promise<SingleImageExecutionResult> => {
    // Empty/error results must return to the user without another generation.
    const MAX_RETRIES = 0;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const r = await generateViaResponses(
          activeProvider,
          generationPrompt,
          quality,
          effectiveSize,
          moderation,
          request.references,
          requestId,
          normalizedPromptMode,
          ctx,
          {
            model: imageModel, imageToolModel, outputFormat: request.outputFormat, outputCompression: request.outputCompression,
            reasoningEffort,
            webSearchEnabled,
            signal: activeProvider === "api" ? request.signal : signal,
            ...(backgroundParams ? { background: backgroundParams.background } : {}),
            ...(backgroundParams?.outputFormat ? { outputFormat: backgroundParams.outputFormat } : {}),
            ...(request.partialImages !== undefined ? { partialImages: request.partialImages } : {}),
            ...(progress?.onPartialImage ? { onPartialImage: progress.onPartialImage } : {}),
          },
        );
        // A GPT result of a job whose cancel is detached after the POST (detachedTransport.ts) arrived by design: the engine stores it.
        if (activeProvider === "api" || !tetherOf(request.signal)) throwIfJobCanceled(requestId);
        if (r.b64) return r;
        lastErr = new Error("Empty response (safety refusal)");
      } catch (e) {
        lastErr = e;
        if (isNonRetryableGenerationError(e as UpstreamErr | null | undefined)) break;
      }
      if (attempt < MAX_RETRIES) {
        const errCode = (lastErr && typeof lastErr === "object" && "code" in lastErr)
          ? (lastErr as { code?: unknown }).code
          : undefined;
        logEvent("generate", "retry", { requestId, attempt: attempt + 1, errorCode: errCode });
      }
    }
    throw normalizeGenerationFailure(lastErr as UpstreamErr | null | undefined, {
      safetyMessage: "Content generation refused",
    });
  };
  return { execute: withPreparedOAuthBudget(ctx, request, async (signal) => {
    return { kind: "single" as const, value: await generateOne(signal) };
  }), ...prepareOpenaiBatch(ctx, request) };
}

async function executeOpenaiNode(
  ctx: RuntimeContext, request: Extract<OpenaiRequest, { surface: "node" }>,
  progress?: ExecutionProgress,
): Promise<SingleImageExecutionResult> {
  const { provider, sourceImage: parentB64, prompt: generationPrompt,
    references, requestId, signal, searchMode, options } = request;
  const { model, imageToolModel, size, quality, moderation, mode, reasoningEffort, webSearchEnabled } = options;
  const refsForRequest = request.contextMode === "parent-only" ? [] : references;
  return parentB64
    ? await editViaResponses(provider, generationPrompt, parentB64, quality, size, moderation, mode, ctx, requestId, {
        model, imageToolModel, references: refsForRequest, searchMode, reasoningEffort, webSearchEnabled, signal,
      })
    : await generateViaResponses(provider, generationPrompt, quality, size, moderation,
        refsForRequest, requestId, mode, ctx, {
          model, imageToolModel, reasoningEffort, webSearchEnabled, signal,
          partialImages: request.partialImages,
          onPartialImage: progress?.onPartialImage ?? null,
        });
}

async function executeOpenaiEdit(
  ctx: RuntimeContext, request: Extract<OpenaiRequest, { surface: "edit" }>,
): Promise<SingleImageExecutionResult> {
  const { provider, rawPrompt, sourceImage, signal, requestId, options } = request;
  const result = await editViaResponses(
    provider, rawPrompt, sourceImage, options.quality, options.size,
    options.moderation, options.mode, ctx, requestId,
    { model: options.model, imageToolModel: options.imageToolModel, reasoningEffort: options.reasoningEffort,
      webSearchEnabled: options.webSearchEnabled,
      ...(request.mask !== null ? { mask: request.mask } : {}), signal },
  );
  // Preserve native retry metadata; only Responses had these caller defaults.
  return { ...result, usage: result.usage ?? null, webSearchCalls: result.webSearchCalls ?? 0 };
}

async function executeOpenaiMultimode(
  ctx: RuntimeContext, request: Extract<OpenaiRequest, { surface: "multimode" }>,
  progress: ExecutionProgress,
): Promise<SequenceImageExecutionResult> {
  const { provider, prompt, references, signal, requestId, options, maxImages } = request;
  return generateMultimodeViaResponses(
    provider, prompt, options.quality, options.size, options.moderation,
    references, requestId, options.mode, ctx,
    { model: options.model, imageToolModel: options.imageToolModel, maxImages, reasoningEffort: options.reasoningEffort,
      webSearchEnabled: options.webSearchEnabled,
      ...(progress.onPartialImage !== undefined ? { onPartialImage: progress.onPartialImage } : {}),
      ...(progress.onFinalImage !== undefined ? { onFinalImage: progress.onFinalImage } : {}), signal },
  );
}

export function prepareOpenaiExecution<R extends OpenaiRequest>(
  ctx: RuntimeContext, request: R, progress?: ExecutionProgress,
): Promise<PreparedImageExecution<R["surface"]>>;
export async function prepareOpenaiExecution(
  ctx: RuntimeContext, request: OpenaiRequest, progress: ExecutionProgress = {},
): Promise<PreparedImageExecution<ExecutionSurface>> {
  switch (request.surface) {
    case "classic": return prepareOpenaiClassic(ctx, request, progress);
    case "node": return { execute: withPreparedOAuthBudget(ctx, request, async (signal) => {
      return { kind: "single" as const, value: await executeOpenaiNode(ctx, { ...request, signal }, progress) };
    }) };
    case "edit": return { execute: withPreparedOAuthBudget(ctx, request, async (signal) => {
      return { kind: "single" as const, value: await executeOpenaiEdit(ctx, { ...request, signal }) };
    }) };
    case "multimode": return { execute: withPreparedOAuthBudget(ctx, request, async (signal) => {
      return { kind: "sequence" as const, value: await executeOpenaiMultimode(ctx, { ...request, signal }, progress) };
    }) };
  }
}
