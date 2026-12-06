import sharp from "sharp";
import { compressReferenceB64ForOAuth } from "../../referenceImageCompress.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import { type RouteRuntimeContext, requireRuntimeContext } from "../../runtimeContext.js";
import {
  imageToolChoice,
  imageToolChoiceKind,
  tools,
  toolTypes,
} from "../../responsesTools.js";
import { emptyResponseError } from "../../responsesErrors.js";
import {
  AUTO_PROMPT_FIDELITY_SUFFIX,
  DIRECT_PROMPT_FIDELITY_SUFFIX,
  EDIT_DEVELOPER_PROMPT,
  EDIT_NO_SEARCH_DEVELOPER_PROMPT,
  GENERATE_DEVELOPER_PROMPT,
  GENERATE_NO_SEARCH_DEVELOPER_PROMPT,
  MULTIMODE_DEVELOPER_PROMPT,
  MULTIMODE_NO_SEARCH_DEVELOPER_PROMPT,
  buildEditTextPrompt,
  buildMultimodeSequencePrompt,
  buildUserTextPrompt,
} from "../../oauthProxy.js";
import { normalizeOAuthParams, normalizeImageToolModel } from "../../oauthNormalize.js";
import { postResponses } from "../../responsesTransport.js";
import { runOAuthDirectBatch, runOAuthImageJob, type OAuthPlanImage } from "../../oauthImages.js";
import type { BatchImageExecutionResult } from "../execution/types.js";
import { API_FALLBACK_IMAGE_MODEL, FALLBACK_IMAGE_MODEL, migrateOAuthImageModel } from "../../imageModels.js";
import type { ReferenceRef, GenerateOptions } from "./openaiTypes.js";

function stripDataUrlPrefix(value: unknown): string {
  return String(value || "").replace(/^data:[^;]+;base64,/, "");
}

function refImage(ref: ReferenceRef): OAuthPlanImage {
  const b64 = typeof ref === "string" ? ref : ref?.b64;
  const detectedMime = typeof ref === "object" && ref?.detectedMime
    ? ref.detectedMime
    : detectImageMimeFromB64(b64);
  const declaredMime = typeof ref === "object" ? ref?.declaredMime : null;
  const mime = ["image/png", "image/jpeg", "image/webp"].includes(detectedMime as string)
    ? detectedMime
    : ["image/png", "image/jpeg", "image/webp"].includes(declaredMime as string)
      ? declaredMime
      : "image/png";
  return { b64: b64 as string, mime: mime as string };
}

/** Generation references go upstream compressed the way edit inputs do (lib/referenceImageCompress.ts). */
function compressedRefImages(ctx: RouteRuntimeContext, references: ReferenceRef[], raw = false): Promise<OAuthPlanImage[]> {
  // Data URLs lose their prefix here, as compression does: the bytes are decoded from the base64 alone.
  if (raw) return Promise.resolve(references.map((ref) => refImage(typeof ref === "string" ? stripDataUrlPrefix(ref) : { ...ref, b64: stripDataUrlPrefix(ref?.b64) })));
  return Promise.all(references.map(async (ref) => {
    const { b64 } = await compressReferenceB64ForOAuth(refImage(ref).b64, { maxB64Bytes: ctx.config?.limits?.maxRefB64Bytes, force: true });
    return { b64, mime: "image/jpeg" };
  }));
}

/**
 * The mask for the render form's own `mask` field (`imageLane.maskField: "native"`). The endpoint wants it at the size of the
 * image it edits, and the sent source may have been scaled down by compression, so the mask follows it. Alpha is kept.
 */
async function nativeMaskImage(maskB64: string, sentSourceB64: string): Promise<OAuthPlanImage> {
  const maskBytes = Buffer.from(maskB64, "base64");
  const [maskSize, sourceSize] = await Promise.all([
    sharp(maskBytes).metadata(), sharp(Buffer.from(sentSourceB64, "base64")).metadata(),
  ]);
  if (!sourceSize.width || !sourceSize.height || (maskSize.width === sourceSize.width && maskSize.height === sourceSize.height)) {
    return { b64: maskB64, mime: "image/png" };
  }
  const resized = await sharp(maskBytes).resize(sourceSize.width, sourceSize.height, { fit: "fill" }).png().toBuffer();
  return { b64: resized.toString("base64"), mime: "image/png" };
}

/** `native` sends the mask as the render's own field (not an input slot); `guide` keeps it as the last input image. */
async function placeEditMask(ctx: RouteRuntimeContext, mask: string | undefined, sentSourceB64: string) {
  if (!mask) return { nativeMask: undefined, guideMask: undefined };
  if (ctx.config?.imageLane?.maskField === "native") return { nativeMask: await nativeMaskImage(mask, sentSourceB64), guideMask: undefined };
  return { nativeMask: undefined, guideMask: { b64: mask, mime: "image/png" } };
}

function normalizeRef(ref: ReferenceRef) {
  const { b64, mime } = refImage(ref);
  return { type: "input_image", image_url: `data:${mime};base64,${b64}` };
}

/** GPT OAuth calls the Codex backend in process: a GPT-6 planner plus gpt-image-2 (lib/oauthImages.ts). */
function isOAuthLane(provider: string | undefined) {
  return provider !== "api";
}

/** The request model: a legacy OAuth id moves to its GPT-6 tier; the API lane keeps its own default. */
function requestModel(provider: string | undefined, ctx: RouteRuntimeContext, requested: string | undefined): string {
  if (!isOAuthLane(provider)) {
    return requested || (ctx.config as { apiProvider?: { defaultImageModel?: string } } | undefined)?.apiProvider?.defaultImageModel || API_FALLBACK_IMAGE_MODEL;
  }
  return migrateOAuthImageModel(requested || ctx.config?.imageModels?.default || FALLBACK_IMAGE_MODEL);
}

export async function generateViaResponses(provider: string | undefined, prompt: string | undefined, quality: string | undefined, size: string | undefined, moderation: string = "low", references: ReferenceRef[] = [], requestId: string | null = null, mode: string = "auto", ctxRaw: RouteRuntimeContext = {}, options: GenerateOptions = {}) {
  const ctx = requireRuntimeContext(ctxRaw);
  const model = requestModel(provider, ctx, options.model);
  const webSearchEnabled = options.webSearchEnabled !== false && options.searchMode !== "off";
  const toolModel = normalizeImageToolModel(provider ?? "oauth", options.imageToolModel);
  if (toolModel.error) throw Object.assign(new Error(toolModel.error), { code: toolModel.code, status: toolModel.status });
  if (quality === "xhigh" || quality === "max") {
    quality = normalizeOAuthParams({ provider, quality, imageToolModel: toolModel.imageToolModel }).quality;
  }
  const requestTools = tools(webSearchEnabled, { ...(toolModel.imageToolModel ? { model: toolModel.imageToolModel } : {}),
    quality,
    size,
    moderation,
    ...(options.partialImages ? { partial_images: options.partialImages } : {}),
    ...(options.background ? { background: options.background } : {}),
    ...(options.outputFormat ? { output_format: options.outputFormat } : {}),
  });
  const toolChoice = imageToolChoice(options.forceImageToolChoice ?? ctx.config?.oauth?.forceImageToolChoice !== false);
  const toolChoiceKind = imageToolChoiceKind(toolChoice);
  const referenceInputs = references.map(normalizeRef);
  if (isOAuthLane(provider)) {
    const result = await runOAuthImageJob({
      ctx,
      scope: "oauth",
      requestId,
      signal: options.signal,
      model,
      mode,
      reasoningEffort: options.reasoningEffort || "low",
      webSearchEnabled,
      developerPrompt: webSearchEnabled ? GENERATE_DEVELOPER_PROMPT : GENERATE_NO_SEARCH_DEVELOPER_PROMPT,
      userText: buildUserTextPrompt(prompt, mode, { webSearchEnabled, size }),
      directPrompt: prompt ?? "",
      images: await compressedRefImages(ctx, references, options.rawReferences),
      maxImages: 1,
      quality,
      size,
      moderation,
      background: options.background,
      outputFormat: options.outputFormat,
      outputCompression: options.outputCompression,
      partialImages: options.partialImages,
      onPartialImage: options.onPartialImage,
      onFinalImage: options.onFinalImage,
    });
    const image = result.images[0];
    if (!image?.b64) {
      throw emptyResponseError("No image data received from the OAuth image lane", result, {
        provider, model, quality, size, moderation, webSearchEnabled,
        refsCount: referenceInputs.length,
        inputImageCount: referenceInputs.length,
        promptChars: typeof prompt === "string" ? prompt.length : 0,
        toolTypes: ["function"],
        toolChoiceKind: "auto",
      });
    }
    return { b64: image.b64, usage: result.usage, webSearchCalls: result.webSearchCalls, revisedPrompt: image.revisedPrompt, text: result.text };
  }
  const userContent = referenceInputs.length
    ? [...referenceInputs, { type: "input_text", text: buildUserTextPrompt(prompt, mode, { webSearchEnabled, size }) }]
    : buildUserTextPrompt(prompt, mode, { webSearchEnabled, size });
  const result = await postResponses({
    ctx,
    provider,
    scope: provider === "api" ? "api-generate" : "oauth",
    requestId,
    maxImages: 1,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.onPartialImage !== undefined ? { onPartialImage: options.onPartialImage } : {}),
    ...(options.onFinalImage !== undefined ? { onFinalImage: options.onFinalImage } : {}),
    payload: {
      model,
      input: [
        { role: "developer", content: webSearchEnabled ? GENERATE_DEVELOPER_PROMPT : GENERATE_NO_SEARCH_DEVELOPER_PROMPT },
        { role: "user", content: userContent },
      ],
      tools: requestTools,
      tool_choice: toolChoice,
      reasoning: { effort: options.reasoningEffort || "low" },
      stream: true,
    },
  });
  const image = result.images[0];
  if (!image?.b64) {
    throw emptyResponseError("No image data received from Responses API", result, {
      provider,
      model,
      quality,
      size,
      moderation,
      webSearchEnabled,
      refsCount: referenceInputs.length,
      inputImageCount: referenceInputs.length,
      promptChars: typeof prompt === "string" ? prompt.length : 0,
      toolTypes: toolTypes(requestTools),
      toolChoiceKind,
    });
  }
  return { b64: image.b64, usage: result.usage, webSearchCalls: result.webSearchCalls, revisedPrompt: image.revisedPrompt, text: result.text };
}

/**
 * `count` images of one prompt from the GPT OAuth lane in a single render request (Direct mode, `imageLane.batchN`). Everything a single
 * Direct render sends is sent the same; only `n` differs. Usage is the request's total and sits on the first image.
 */
export async function generateBatchViaResponses(
  prompt: string, quality: string | undefined, size: string | undefined, moderation: string, references: ReferenceRef[],
  requestId: string | null, ctxRaw: RouteRuntimeContext, options: GenerateOptions, count: number,
): Promise<BatchImageExecutionResult> {
  const ctx = requireRuntimeContext(ctxRaw);
  const toolModel = normalizeImageToolModel("oauth", options.imageToolModel);
  if (toolModel.error) throw Object.assign(new Error(toolModel.error), { code: toolModel.code, status: toolModel.status });
  if (quality === "xhigh" || quality === "max") {
    quality = normalizeOAuthParams({ provider: "oauth", quality, imageToolModel: toolModel.imageToolModel }).quality;
  }
  const rendered = await runOAuthDirectBatch({
    ctx, scope: "oauth", requestId, signal: options.signal, model: requestModel("oauth", ctx, options.model), mode: "direct",
    reasoningEffort: options.reasoningEffort || "low", webSearchEnabled: false, developerPrompt: "", userText: prompt, directPrompt: prompt,
    images: await compressedRefImages(ctx, references, options.rawReferences), maxImages: 1, quality, size, moderation,
    background: options.background, outputFormat: options.outputFormat, outputCompression: options.outputCompression,
  }, count);
  if (rendered.images.length === 0) {
    throw Object.assign(new Error("No image data received from the OAuth image lane"), { status: 422, code: "EMPTY_RESPONSE" });
  }
  return { images: rendered.images.map((image, index) => ({ b64: image.b64, ...(image.mime ? { mime: image.mime } : {}),
    revisedPrompt: image.revisedPrompt, usage: index === 0 ? rendered.usage : null, webSearchCalls: 0 })) };
}

export async function generateMultimodeViaResponses(provider: string | undefined, prompt: string | undefined, quality: string | undefined, size: string | undefined, moderation: string = "low", references: ReferenceRef[] = [], requestId: string | null = null, mode: string = "auto", ctxRaw: RouteRuntimeContext = {}, options: GenerateOptions = {}) {
  const ctx = requireRuntimeContext(ctxRaw);
  const maxGeneratedImages = Math.max(
    1,
    Math.trunc(Number(ctx.config.limits.maxGeneratedImages) || 24),
  );
  const maxImages = Math.min(
    maxGeneratedImages,
    Math.max(1, Math.trunc(Number(options.maxImages) || 1)),
  );
  const model = requestModel(provider, ctx, options.model);
  const webSearchEnabled = options.webSearchEnabled !== false && options.searchMode !== "off";
  const toolModel = normalizeImageToolModel(provider ?? "oauth", options.imageToolModel);
  if (toolModel.error) throw Object.assign(new Error(toolModel.error), { code: toolModel.code, status: toolModel.status });
  if (quality === "xhigh" || quality === "max") {
    quality = normalizeOAuthParams({ provider, quality, imageToolModel: toolModel.imageToolModel }).quality;
  }
  const requestTools = tools(webSearchEnabled, { ...(toolModel.imageToolModel ? { model: toolModel.imageToolModel } : {}), quality, size, moderation, ...(options.partialImages ? { partial_images: options.partialImages } : {}) });
  const userText = buildMultimodeSequencePrompt(
    mode === "direct"
      ? `${prompt}${DIRECT_PROMPT_FIDELITY_SUFFIX}`
      : `${prompt}${webSearchEnabled ? "" : ""}${AUTO_PROMPT_FIDELITY_SUFFIX}`,
    maxImages,
    { webSearchEnabled, size },
  );
  const referenceInputs = references.map(normalizeRef);
  const userContent = referenceInputs.length
    ? [...referenceInputs, { type: "input_text", text: userText }]
    : userText;
  if (isOAuthLane(provider)) {
    return await runOAuthImageJob({
      ctx,
      scope: "oauth-multimode",
      requestId,
      signal: options.signal,
      model,
      mode,
      reasoningEffort: options.reasoningEffort || "low",
      webSearchEnabled,
      developerPrompt: webSearchEnabled ? MULTIMODE_DEVELOPER_PROMPT : MULTIMODE_NO_SEARCH_DEVELOPER_PROMPT,
      userText,
      directPrompt: prompt ?? "",
      images: await compressedRefImages(ctx, references, options.rawReferences),
      maxImages,
      quality,
      size,
      moderation,
      onFinalImage: options.onFinalImage,
    });
  }
  return await postResponses({
    ctx,
    provider,
    scope: provider === "api" ? "api-multimode" : "oauth-multimode",
    requestId,
    maxImages,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.onPartialImage !== undefined ? { onPartialImage: options.onPartialImage } : {}),
    ...(options.onFinalImage !== undefined ? { onFinalImage: options.onFinalImage } : {}),
    payload: {
      model,
      input: [
        { role: "developer", content: webSearchEnabled ? MULTIMODE_DEVELOPER_PROMPT : MULTIMODE_NO_SEARCH_DEVELOPER_PROMPT },
        { role: "user", content: userContent },
      ],
      tools: requestTools,
      tool_choice: "required",
      reasoning: { effort: options.reasoningEffort || "low" },
      stream: true,
    },
  });
}

export async function editViaResponses(provider: string | undefined, prompt: string | undefined, imageB64: string | undefined, quality: string | undefined, size: string | undefined, moderation: string = "low", mode: string = "auto", ctxRaw: RouteRuntimeContext = {}, requestId: string | null = null, options: GenerateOptions = {}) {
  const ctx = requireRuntimeContext(ctxRaw);
  const model = requestModel(provider, ctx, options.model);
  const webSearchEnabled = options.webSearchEnabled !== false && options.searchMode !== "off";
  const toolModel = normalizeImageToolModel(provider ?? "oauth", options.imageToolModel);
  if (toolModel.error) throw Object.assign(new Error(toolModel.error), { code: toolModel.code, status: toolModel.status });
  if (quality === "xhigh" || quality === "max") {
    quality = normalizeOAuthParams({ provider, quality, imageToolModel: toolModel.imageToolModel }).quality;
  }
  const requestTools = tools(webSearchEnabled, { ...(toolModel.imageToolModel ? { model: toolModel.imageToolModel } : {}), quality, size, moderation });
  const toolChoice = imageToolChoice(options.forceImageToolChoice ?? ctx.config?.oauth?.forceImageToolChoice !== false);
  const toolChoiceKind = imageToolChoiceKind(toolChoice);
  const imageForRequest = await compressReferenceB64ForOAuth(imageB64, {
    maxB64Bytes: ctx.config?.limits?.maxRefB64Bytes,
    force: true,
  });
  const referenceImages = await Promise.all((Array.isArray(options.references) ? options.references : []).map((ref: ReferenceRef) =>
    compressReferenceB64ForOAuth(typeof ref === "string" ? ref : ref?.b64, {
      maxB64Bytes: ctx.config?.limits?.maxRefB64Bytes,
      force: true,
    }),
  ));
  const maskContent = typeof options.mask === "string" && options.mask.length > 0
    ? [
        { type: "input_image", image_url: `data:image/png;base64,${options.mask}` },
        { type: "input_text", text: "The previous image is an edit mask guide. Use it as prompt guidance for where the edit should apply; it is not a visible final image element." },
      ]
    : [];
  const userContent = [
    { type: "input_image", image_url: `data:image/jpeg;base64,${imageForRequest.b64}` },
    ...referenceImages.map(({ b64 }) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${b64}` })),
    ...maskContent,
    { type: "input_text", text: buildEditTextPrompt(prompt, mode, { webSearchEnabled, size }) },
  ];
  if (isOAuthLane(provider)) {
    const hasMask = maskContent.length > 0;
    const { nativeMask, guideMask } = await placeEditMask(ctx, hasMask ? options.mask : undefined, imageForRequest.b64);
    const result = await runOAuthImageJob({
      ctx,
      scope: "oauth-edit",
      requestId,
      signal: options.signal,
      model,
      mode,
      reasoningEffort: options.reasoningEffort || "low",
      webSearchEnabled,
      developerPrompt: webSearchEnabled ? EDIT_DEVELOPER_PROMPT : EDIT_NO_SEARCH_DEVELOPER_PROMPT,
      userText: buildEditTextPrompt(prompt, mode, { webSearchEnabled, size })
        + (hasMask ? "\n\nThe last attached image is an edit mask guide marking where the edit should apply; it is not a visible element of the result." : ""),
      directPrompt: prompt ?? "",
      // Edit source first, then references, then the mask guide; admission has held the total to what the edits endpoint takes.
      images: [
        { b64: imageForRequest.b64, mime: "image/jpeg" },
        ...referenceImages.map(({ b64 }) => ({ b64, mime: "image/jpeg" })),
        ...(guideMask ? [guideMask] : []),
      ],
      mask: nativeMask,
      maxImages: 1,
      quality,
      size,
      moderation,
      background: options.background,
      outputFormat: options.outputFormat,
      outputCompression: options.outputCompression,
    });
    const image = result.images[0];
    if (!image?.b64) {
      throw emptyResponseError("No image data received from the OAuth image lane edit", result, {
        provider, model, quality, size, moderation, webSearchEnabled,
        refsCount: referenceImages.length,
        inputImageCount: 1 + referenceImages.length + (guideMask ? 1 : 0),
        promptChars: typeof prompt === "string" ? prompt.length : 0,
        toolTypes: ["function"],
        toolChoiceKind: "auto",
      });
    }
    return { b64: image.b64, usage: result.usage, revisedPrompt: image.revisedPrompt, webSearchCalls: result.webSearchCalls };
  }
  const result = await postResponses({
    ctx,
    provider,
    scope: provider === "api" ? "api-edit" : "oauth-edit",
    requestId,
    maxImages: 1,
    signal: options.signal,
    payload: {
      model,
      input: [
        { role: "developer", content: webSearchEnabled ? EDIT_DEVELOPER_PROMPT : EDIT_NO_SEARCH_DEVELOPER_PROMPT },
        { role: "user", content: userContent },
      ],
      tools: requestTools,
      tool_choice: toolChoice,
      reasoning: { effort: options.reasoningEffort || "low" },
      stream: true,
    },
  });
  const image = result.images[0];
  if (!image?.b64) {
    throw emptyResponseError("No image data received from Responses edit", result, {
      provider,
      model,
      quality,
      size,
      moderation,
      webSearchEnabled,
      refsCount: referenceImages.length,
      inputImageCount: 1 + referenceImages.length + (maskContent.length ? 1 : 0),
      promptChars: typeof prompt === "string" ? prompt.length : 0,
      toolTypes: toolTypes(requestTools),
      toolChoiceKind,
    });
  }
  return { b64: image.b64, usage: result.usage, revisedPrompt: image.revisedPrompt, webSearchCalls: result.webSearchCalls };
}
