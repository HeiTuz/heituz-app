import { REGISTRY } from "../../providers/registry.js";
import type { ImageOptionName } from "../../providers/types.js";
import { API_IMAGE_TOOL_MODELS } from "../../oauthNormalize.js";
import { effectiveImageControls } from "../../modelControls.js";
import { kieSizeOptions } from "../../kie/options.js";
import { falSizeForModel } from "../../fal/size.js";
import { FAL_DEFAULT_MODEL } from "../../fal/models.js";
import { FALLBACK_IMAGE_MODEL } from "../../imageModels.js";

/**
 * Which of the image options a lane takes, and the request fields that remain once the rest are left out. This is the
 * node canvas's last-mile filter (`imageRequestOptions`) on the server: the app used to apply it before it sent a request,
 * and now that the engine builds the request it applies it itself, with the same rules, from the same registry the app's
 * generated provider table is made from.
 */

const DEFAULT_MODEL: Readonly<Record<string, string>> = {
  oauth: FALLBACK_IMAGE_MODEL, api: "gpt-6.2-sol", grok: "grok-imagine-image-2.0", "grok-api": "grok-imagine-image-2.0",
  agy: "nano-banana-2", "gemini-api": "nano-banana-pro", atlascloud: "openai/gpt-image-2/text-to-image", minimax: "image-01",
  nai: "nai-diffusion-5-full", comfy: FALLBACK_IMAGE_MODEL, kie: "gpt-image-2-text-to-image", fal: FAL_DEFAULT_MODEL,
};

/** GPT OAuth kept only GPT-6; an older pick moves to its GPT-6 tier. */
const LEGACY_OAUTH_MODELS: Readonly<Record<string, string>> = {
  "gpt-5.6-sol": "gpt-6-sol", "gpt-5.6-luna": "gpt-6-luna", "gpt-5.6-terra": "gpt-6-luna",
  "gpt-5.5": "gpt-6-luna", "gpt-5.4": "gpt-6-luna", "gpt-5.4-mini": "gpt-6-luna",
};

const REASONING = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

const manifest = (provider: string) => REGISTRY.find((entry) => entry.id === provider);

export function isCoreProvider(provider: unknown): provider is string {
  return typeof provider === "string" && manifest(provider) !== undefined;
}

/** The model a lane is asked for: the one named when the lane has it, else the lane's default. */
export function reconcileModel(provider: string, model: string | undefined): string {
  if (provider === "comfy") return model ?? DEFAULT_MODEL.comfy!;
  // fal: a stored node may name a model the lane no longer has. It stays as written so planning refuses it (FAL_MODEL_INVALID) instead of running the default.
  if (provider === "fal" && model) return model;
  const lane = manifest(provider);
  if (!lane) return model ?? DEFAULT_MODEL.oauth!;
  const migrated = provider === "oauth" && model ? (LEGACY_OAUTH_MODELS[model] ?? model) : model;
  const known = lane.models.some((entry) => entry.kind === "image" && entry.id === migrated);
  return migrated && known ? migrated : (DEFAULT_MODEL[provider] ?? migrated ?? DEFAULT_MODEL.oauth!);
}

export interface ImageOptionValues {
  seed?: number | undefined;
  quality?: string | undefined;
  size?: string | undefined;
  format?: string | undefined;
  moderation?: string | undefined;
  reasoningEffort?: string | undefined;
  webSearchEnabled?: boolean | undefined;
  imageToolModel?: string | null | undefined;
}

export interface ImageRequestOptions extends ImageOptionValues { provider: string; model?: string | undefined }

const isImageToolModel = (value: unknown): value is string => typeof value === "string" && (API_IMAGE_TOOL_MODELS as readonly string[]).includes(value);

/** A lane's own size encodings (kie:..., fal:...) are taken only by that lane, and every other lane refuses them. */
function sizeBelongsToLane(provider: string, model: string | undefined, size: string): boolean {
  if (provider === "kie") return kieSizeOptions(size, model) !== null;
  if (provider === "fal") return falSizeForModel(model ?? "", size) !== null;
  return !/^(?:kie(?:-sunburst)?|fal):/.test(size);
}

export function selectImageOptions(provider: string, model: string | undefined, values: ImageOptionValues): ImageRequestOptions {
  const effectiveModel = provider === "comfy" ? model : reconcileModel(provider, model);
  const lane = manifest(provider);
  const knownModel = lane !== undefined && (provider === "comfy" || lane.models.some((entry) => entry.kind === "image" && entry.id === effectiveModel));
  const fields: readonly ImageOptionName[] = knownModel ? (lane.imageOptions?.fields ?? []) : [];
  const has = (name: ImageOptionName) => fields.includes(name);
  // The model's effective controls decide which quality and format values a request keeps (lib/modelControls.ts); the lane's
  // `fields` still says which options exist at all. The renderer reads the same spec through the same function.
  const controls = knownModel ? effectiveImageControls(provider, effectiveModel, values.imageToolModel) : null;
  const qualities = has("quality") ? (controls?.qualities ?? null) : null;
  const formats = has("format") ? (controls?.formats ?? null) : null;
  const result: ImageRequestOptions = { provider, model: effectiveModel };
  if (controls?.seed && values.seed !== undefined) result.seed = values.seed;
  if (qualities) result.quality = qualities.includes(values.quality ?? "") ? values.quality : "medium";
  if (has("size") && typeof values.size === "string"
    && sizeBelongsToLane(provider, effectiveModel, values.size)) result.size = values.size;
  if (formats?.includes(values.format ?? "")) result.format = values.format;
  if (has("moderation") && ["low", "auto"].includes(values.moderation ?? "")) result.moderation = values.moderation;
  if (has("imageToolModel") && isImageToolModel(values.imageToolModel)) result.imageToolModel = values.imageToolModel;
  if (has("reasoningEffort") && REASONING.has(values.reasoningEffort ?? "")) result.reasoningEffort = values.reasoningEffort;
  if (has("webSearchEnabled") && typeof values.webSearchEnabled === "boolean") result.webSearchEnabled = values.webSearchEnabled;
  return result;
}
