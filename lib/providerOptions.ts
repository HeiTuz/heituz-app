import { productLaneVerdict } from "./productBoundary.js";
import { KIE_MODEL,KIE_IMAGE_MODELS } from "./kie/schema.js";
import { kieSizeOptions } from "./kie/options.js";
import { falConfigured, falModelRoutable } from "./fal/runtime.js";
import { FAL_DEFAULT_MODEL, isFalModel } from "./fal/models.js";
import { falSizeForModel } from "./fal/size.js";
import { kieTableProblem } from "./cloud/kieTask.js";
import type { RuntimeContext } from "./runtimeContext.js";
import { normalizeImageToolModel } from "./oauthNormalize.js";
import { gptImageSizeProblem } from "./gptImageSize.js";
import { ATLASCLOUD_TEXT_TO_IMAGE_MODEL } from "./atlasCloudImageAdapter.js";
import { API_FALLBACK_IMAGE_MODEL, coerceReasoningEffortForModel, normalizeImageModel, normalizeReasoningEffort, normalizeGrokImageModel, normalizeGeminiApiModel, normalizeMinimaxImageModel, normalizeNaiImageModel, normalizeComfyWorkflowModel } from "./imageModels.js";

export interface ProviderOptionsInput {
  provider?: string | undefined;
  rawModel?: string | undefined;
  rawImageToolModel?: unknown;
  rawReasoningEffort?: string | undefined;
  rawSize?: string | undefined;
  rawWebSearchEnabled?: unknown;
  searchMode?: string | undefined;
}

export function resolveProviderOptions(ctx: RuntimeContext | null | undefined, {
  provider = "oauth",
  rawModel,
  rawImageToolModel,
  rawReasoningEffort,
  rawSize = "1024x1024",
  rawWebSearchEnabled = true,
  searchMode = "on",
}: ProviderOptionsInput = {}) {
  const blocked = productLaneVerdict(ctx, provider, "image");
  if (blocked) return { error: blocked.message, code: blocked.code, status: blocked.status };
  if (provider === "kie") {
    if (!ctx?.kieApiKey?.trim()) return { error: "KIE server API key missing", code: "KIE_NOT_CONFIGURED", status: 401 };
    if (rawModel && !(KIE_IMAGE_MODELS as readonly string[]).includes(rawModel)) return { error: "Unsupported KIE model", code: "KIE_MODEL_INVALID", status: 400 };
    if (!kieSizeOptions(rawSize,rawModel??KIE_MODEL)) return { error: "Unsupported KIE size", code: "KIE_SIZE_INVALID", status: 400 };
    return { provider: "kie" as const, model: rawModel??KIE_MODEL, reasoningEffort: "none", size: rawSize, webSearchEnabled: false };
  }
  if (provider === "fal") {
    if (!ctx || !falConfigured(ctx)) return { error: "fal API key missing", code: "FAL_NOT_CONFIGURED", status: 401 };
    const model = rawModel ?? FAL_DEFAULT_MODEL;
    if (!isFalModel(model)) return { error: "Unsupported fal model", code: "FAL_MODEL_INVALID", status: 400 };
    if (!falModelRoutable(model)) return { error: "fal is retired and KIE does not serve this model", code: "FAL_MODEL_INVALID", status: 400 };
    if (!falSizeForModel(model, rawSize)) return { error: "Unsupported fal size", code: "FAL_SIZE_INVALID", status: 400 };
    // The request can only go to KIE, whose table is narrower than the lane's size rules.
    if (kieTableProblem({ size: rawSize })) return { error: "KIE does not take this size", code: "FAL_SIZE_INVALID", status: 400 };
    return { provider: "fal" as const, model, reasoningEffort: "none", size: rawSize, webSearchEnabled: false };
  }
  if (provider === "agy") {
    return {
      provider: "agy" as const,
      model: "nano-banana-2",
      reasoningEffort: "none",
      size: "1024x1024",
      webSearchEnabled: false,
    };
  }

  if (provider === "gemini-api") {
    const geminiModelCheck = normalizeGeminiApiModel(rawModel || "nano-banana-2");
    if (geminiModelCheck.error !== undefined) return { error: geminiModelCheck.error, code: geminiModelCheck.code, status: geminiModelCheck.status };
    return {
      provider: "gemini-api" as const,
      model: geminiModelCheck.model,
      reasoningEffort: "none",
      size: rawSize || "1024x1024",
      webSearchEnabled: false,
    };
  }

  if (provider === "atlascloud") {
    return {
      provider: "atlascloud" as const,
      model: rawModel || ATLASCLOUD_TEXT_TO_IMAGE_MODEL,
      reasoningEffort: "none",
      size: rawSize || "1024x1024",
      webSearchEnabled: false,
    };
  }

  if (provider === "minimax") {
    const minimaxCfg: { defaultImageModel?: string } = ctx?.config?.minimaxProvider || {};
    const modelInput = rawModel || minimaxCfg.defaultImageModel;
    const minimaxModelCheck = normalizeMinimaxImageModel(modelInput);
    if (minimaxModelCheck.error !== undefined) return { error: minimaxModelCheck.error, code: minimaxModelCheck.code, status: minimaxModelCheck.status };
    return {
      provider: "minimax" as const,
      model: minimaxModelCheck.model,
      reasoningEffort: "none",
      size: rawSize || "1024x1024",
      webSearchEnabled: false,
    };
  }

  if (provider === "nai") {
    const naiCfg: { defaultImageModel?: string } = ctx?.config?.naiProvider || {};
    const naiModelCheck = normalizeNaiImageModel(rawModel || naiCfg.defaultImageModel);
    if (naiModelCheck.error !== undefined) return { error: naiModelCheck.error, code: naiModelCheck.code, status: naiModelCheck.status };
    return {
      provider: "nai" as const,
      model: naiModelCheck.model,
      reasoningEffort: "none",
      // NovelAI's native portrait aspect, and the reference client's default.
      // rawSize carries a "1024x1024" default parameter, so an explicit
      // comparison is needed for the caller-didn't-choose case.
      size: !rawSize || rawSize === "1024x1024" ? "832x1216" : rawSize,
      webSearchEnabled: false,
    };
  }

  if (provider === "comfy") {
    // Shape only here; the pipeline confirms the workflow exists because that
    // read is async and this function is not.
    const comfyCheck = normalizeComfyWorkflowModel(rawModel);
    if (comfyCheck.error !== undefined) return { error: comfyCheck.error, code: comfyCheck.code, status: comfyCheck.status };
    const workflow = ctx?.comfyWorkflows?.find((entry) => entry.id === comfyCheck.model);
    if (workflow?.mediaKind === "video") {
      return {
        // The workflow is runnable; it just belongs on the other endpoint. The
        // old wording said execution was unsupported, which stopped being true
        // once the video path landed.
        error: "This ComfyUI workflow produces video. Send it to /api/video/generate instead.",
        code: "COMFY_VIDEO_WRONG_ENDPOINT",
        status: 400,
      };
    }
    return {
      provider: "comfy" as const,
      model: comfyCheck.model,
      reasoningEffort: "none",
      size: rawSize || "1024x1024",
      webSearchEnabled: false,
    };
  }

  if (provider === "grok") {
    const grokCfg: { defaultImageModel?: string } = ctx?.config?.grokProvider || {};
    const modelInput = rawModel || grokCfg.defaultImageModel;
    const grokModelCheck = normalizeGrokImageModel(modelInput);
    if (grokModelCheck.error !== undefined) return { error: grokModelCheck.error, code: grokModelCheck.code, status: grokModelCheck.status };
    return {
      provider: "grok" as const,
      model: grokModelCheck.model,
      reasoningEffort: "none",
      size: rawSize,
      // Honor the caller's toggle (070 QA: forced true ran a real web search
      // on every grok generation, ignoring webSearchEnabled:false).
      webSearchEnabled: rawWebSearchEnabled !== false && searchMode !== "off",
    };
  }

  if (provider === "grok-api") {
    const grokCfg: { defaultImageModel?: string } = ctx?.config?.grokProvider || {};
    const modelInput = rawModel || grokCfg.defaultImageModel;
    const grokModelCheck = normalizeGrokImageModel(modelInput);
    if (grokModelCheck.error !== undefined) return { error: grokModelCheck.error, code: grokModelCheck.code, status: grokModelCheck.status };
    return {
      provider: "grok-api" as const,
      model: grokModelCheck.model,
      reasoningEffort: "none",
      size: rawSize,
      webSearchEnabled: rawWebSearchEnabled !== false && searchMode !== "off",
    };
  }

  const activeProvider = provider === "api" ? "api" : "oauth";
  const toolModelCheck = normalizeImageToolModel(activeProvider, rawImageToolModel);
  if (toolModelCheck.error !== undefined) return { error: toolModelCheck.error, code: toolModelCheck.code, status: toolModelCheck.status };
  const apiConfig: { defaultImageModel?: string; defaultReasoningEffort?: string; defaultSize?: string; allowWebSearch?: boolean } = ctx?.config?.apiProvider || {};
  const modelInput = activeProvider === "api"
    ? (rawModel || apiConfig.defaultImageModel || API_FALLBACK_IMAGE_MODEL)
    : rawModel;
  const modelCheck = normalizeImageModel(ctx, modelInput, activeProvider);
  if (modelCheck.error !== undefined) return { error: modelCheck.error, code: modelCheck.code, status: modelCheck.status };

  const reasoningInput = activeProvider === "api"
    ? (rawReasoningEffort || apiConfig.defaultReasoningEffort || "medium")
    : rawReasoningEffort;
  const reasoningCheck = normalizeReasoningEffort(ctx, reasoningInput);
  if (reasoningCheck.error !== undefined) {
    return { error: reasoningCheck.error, code: reasoningCheck.code, status: reasoningCheck.status };
  }
  // Applied after validation so an unsupported model/effort pairing cannot reach
  // the upstream request. See coerceReasoningEffortForModel.
  const effort = coerceReasoningEffortForModel(modelCheck.model, reasoningCheck.effort);

  const size = activeProvider === "api" && (typeof rawSize !== "string" || rawSize.length === 0)
    ? (apiConfig.defaultSize || "1024x1024")
    : rawSize;
  // The GPT lane's size is checked here, before any upstream call: a size the model refuses is a 400, not a spent request.
  const sizeProblem = activeProvider === "oauth" ? gptImageSizeProblem(size) : null;
  if (sizeProblem) return { error: sizeProblem, code: "INVALID_SIZE", status: 400 };
  const webSearchEnabled = activeProvider === "api"
    ? apiConfig.allowWebSearch !== false && rawWebSearchEnabled !== false && searchMode !== "off"
    : rawWebSearchEnabled !== false && searchMode !== "off";

  return {
    provider: activeProvider as "api" | "oauth",
    imageToolModel: toolModelCheck.imageToolModel,
    model: modelCheck.model,
    reasoningEffort: effort,
    size,
    webSearchEnabled,
  };
}
