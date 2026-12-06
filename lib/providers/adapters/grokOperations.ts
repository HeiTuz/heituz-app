import { logEvent } from "../../logger.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import type { RouteRuntimeContext } from "../../runtimeContext.js";
import { GROK_FALLBACK_IMAGE_MODEL } from "../../imageModels.js";
import { resolveGrokCredential, type GrokCredential } from "../../grokRuntime.js";
import { planGrokImage } from "../../grokImagePlanner.js";
import type { BatchImageExecutionResult } from "../execution/types.js";
import {
  grokError,
  imagePayload,
  imageEditPayload,
  postGrokImages,
  grokB64Enabled,
  grokQualityHigh,
  grokImageFromResponse,
  grokImagesFromResponse,
  type GrokGenerateResult,
  type GrokImageResponse,
  type GrokReferenceImage,
} from "../../grokImageCore.js";

/**
 * Execution resolves the credential once per request and threads it down. Legacy direct
 * callers (lib/grokImageAdapter, lib/agentImageVideoGen) omit it, and for them the OAuth
 * `grok` lane is the correct default: the api-key lane is only ever reached by passing a
 * credential explicitly.
 */
async function requireCredential(
  ctx: RouteRuntimeContext,
  options: { credential?: GrokCredential | undefined; signal?: AbortSignal | undefined },
): Promise<GrokCredential> {
  if (options.credential) return options.credential;
  return await resolveGrokCredential(ctx, "grok", { ...(options.signal ? { signal: options.signal } : {}) });
}

type GrokGenerateOptions = {
  model?: string | undefined;
  size?: string | undefined;
  quality?: string | undefined;
  signal?: AbortSignal | undefined;
  requestId?: string | undefined;
  plannedPrompt?: string | undefined;
  webSearchCalls?: number | undefined;
  /** `plannedPrompt` is the prompt as written (the planner was off): the result claims no revised prompt. */
  unrevised?: boolean | undefined;
  references?: GrokReferenceImage[] | undefined;
  credential?: GrokCredential | undefined;
  plannerModel?: string | undefined;
  webSearchEnabled?: boolean | undefined;
};

/** The plan and the request body of a generation of `count` images of one prompt; nothing is sent yet. */
async function buildGrokGenerate(prompt: string, ctx: RouteRuntimeContext, options: GrokGenerateOptions, count: number) {
  const model = options.model || ctx.config?.grokProvider?.defaultImageModel || GROK_FALLBACK_IMAGE_MODEL;
  const references = options.references || [];
  const credential = await requireCredential(ctx, options);
  const plan = options.plannedPrompt
    ? { prompt: options.plannedPrompt, model, webSearchCalls: options.webSearchCalls ?? 1 }
    : await planGrokImage(prompt, ctx, { ...options, referenceCount: references.length, credential, webSearchEnabled: options.webSearchEnabled });
  const revisedPrompt = options.unrevised === true ? null : plan.prompt;
  const hasReferences = references.length > 0;
  const useB64 = grokB64Enabled(ctx);
  const payload = hasReferences
    ? imageEditPayload(model, plan.prompt, references, options.size, options.quality, useB64, count, grokQualityHigh(ctx))
    : imagePayload(model, plan.prompt, options.size, options.quality, useB64, count, grokQualityHigh(ctx));
  const endpoint = hasReferences ? "/v1/images/edits" : "/v1/images/generations";
  logEvent("grok", hasReferences ? "generate:edit-start" : "generate:start", {
    requestId: options.requestId, model, promptChars: plan.prompt.length, size: options.size, refs: references.length, n: count,
  });
  return { model, plan, revisedPrompt, useB64, payload, endpoint, credential, refs: references.length };
}

const usageOf = (result: GrokImageResponse) => (result.usage ? { grok_cost_usd_ticks: result.usage.cost_in_usd_ticks ?? 0 } : null);

export async function generateViaGrok(prompt: string, ctx: RouteRuntimeContext, options: GrokGenerateOptions = {}): Promise<GrokGenerateResult> {
  const { model, plan, revisedPrompt, useB64, payload, endpoint, credential, refs } = await buildGrokGenerate(prompt, ctx, options, 1);
  const result = await postGrokImages(ctx, payload, options.signal, endpoint, credential, options.requestId);

  const image = await grokImageFromResponse(result, useB64, options.signal, options.requestId);
  if (!image) {
    throw grokError("Grok returned no image", 502, "GROK_EMPTY_RESPONSE");
  }

  const usage = usageOf(result);
  logEvent("grok", "generate:done", {
    requestId: options.requestId,
    model,
    endpoint,
    refs,
    b64Len: image.b64.length,
  });

  return { b64: image.b64, ...(image.providerUrl ? { providerUrl: image.providerUrl } : {}), usage,
    webSearchCalls: plan.webSearchCalls, mime: image.mime, revisedPrompt };
}

/**
 * `count` images of one prompt in a single request (`n: count`). Like the single call it is never resent. The answer's usage is the
 * request's total and goes on the first image alone, so a sum over the images is the total (whether it scales with `n` is plan check C8).
 * An answer with no image at all is the same empty-response error as the single call; one with fewer is the caller's to settle.
 */
export async function generateBatchViaGrok(
  prompt: string, ctx: RouteRuntimeContext, options: GrokGenerateOptions, count: number,
): Promise<BatchImageExecutionResult> {
  const { model, plan, revisedPrompt, useB64, payload, endpoint, credential } = await buildGrokGenerate(prompt, ctx, options, count);
  const result = await postGrokImages(ctx, payload, options.signal, endpoint, credential, options.requestId);
  const { images, unreadable } = await grokImagesFromResponse(result, useB64, options.signal, count, options.requestId);
  if (images.length === 0 && unreadable === undefined) throw grokError("Grok returned no image", 502, "GROK_EMPTY_RESPONSE");
  logEvent("grok", "generate:done", { requestId: options.requestId, model, endpoint, n: count, images: images.length });
  const usage = usageOf(result);
  return {
    images: images.map((image, index) => ({ b64: image.b64, ...(image.providerUrl ? { providerUrl: image.providerUrl } : {}),
      usage: index === 0 ? usage : null, webSearchCalls: plan.webSearchCalls, mime: image.mime, revisedPrompt })),
    ...(unreadable === undefined ? {} : { unreadable }),
  };
}

export async function editViaGrok(
  prompt: string,
  imageB64: string,
  ctx: RouteRuntimeContext,
  options: { model?: string | undefined; size?: string | undefined; quality?: string | undefined; signal?: AbortSignal | undefined; requestId?: string | undefined; credential?: GrokCredential | undefined; references?: GrokReferenceImage[] | undefined } = {},
): Promise<GrokGenerateResult> {
  const model = options.model || ctx.config?.grokProvider?.defaultImageModel || GROK_FALLBACK_IMAGE_MODEL;
  const detectedInputMime = detectImageMimeFromB64(imageB64) || "image/png";
  const imageUrl = imageB64.startsWith("data:") ? imageB64 : `data:${detectedInputMime};base64,${imageB64}`;
  const useB64 = grokB64Enabled(ctx);
  // The source stays first: the output ratio follows the first input. Without references the payload keeps the single `image` object.
  const references = options.references ?? [];
  const payload: Record<string, unknown> = imageEditPayload(model, prompt, [{ b64: imageB64, url: imageUrl }, ...references], options.size, options.quality, useB64, 1, grokQualityHigh(ctx));
  logEvent("grok", "edit:start", { requestId: options.requestId, model, promptChars: prompt.length, refs: references.length });
  const result = await postGrokImages(ctx, payload, options.signal, "/v1/images/edits", await requireCredential(ctx, options), options.requestId);
  const image = await grokImageFromResponse(result, useB64, options.signal, options.requestId);
  if (!image) {
    throw grokError("Grok edit returned no image", 502, "GROK_EMPTY_RESPONSE");
  }
  const usage = result.usage ? { grok_cost_usd_ticks: result.usage.cost_in_usd_ticks ?? 0 } : null;
  logEvent("grok", "edit:done", { requestId: options.requestId, model, b64Len: image.b64.length });
  return { b64: image.b64, ...(image.providerUrl ? { providerUrl: image.providerUrl } : {}), usage, webSearchCalls: 0,
    mime: image.mime, revisedPrompt: result.data[0]?.revised_prompt || null };
}
