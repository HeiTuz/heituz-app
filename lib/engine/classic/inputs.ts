import type { PlanInput } from "../../../shared/index.js";
import { sha256Base64, sha256Text } from "../hash.js";

/**
 * The inputs of a classic request as the plan records them: the prompt that is sent, and the digest of every image
 * that goes with it (references, the source image of an edit, its mask). Only digests are stored, never bytes.
 */
export function classicPlanInputs(parts: {
  prompt: string;
  references?: readonly string[];
  source?: string | null;
  mask?: string | null;
}): PlanInput[] {
  const inputs: PlanInput[] = [{ port: "prompt", index: 0, type: "text", sha256: sha256Text(parts.prompt), fromNode: null, fromPort: null }];
  if (parts.source) inputs.push({ port: "source", index: 0, type: "image", sha256: sha256Base64(parts.source), fromNode: null, fromPort: null });
  if (parts.mask) inputs.push({ port: "mask", index: 0, type: "image", sha256: sha256Base64(parts.mask), fromNode: null, fromPort: null });
  (parts.references ?? []).forEach((reference, index) => {
    inputs.push({ port: "refs", index, type: "image", sha256: sha256Base64(reference), fromNode: null, fromPort: null });
  });
  return inputs;
}

/**
 * The parameters of a classic generate request, in the shape of an `image.generate` step (see `nodeStepParams`), so that the
 * same provider request has the same hash whichever way it was asked for. What only the classic request knows (a background
 * preset, the storyboard prefix) is added when it is set, and left out otherwise, so a plain request is the plain step.
 */
export function classicGenerateParams(v: {
  provider: string; model: string; imageToolModel: string | undefined; reasoningEffort: string | undefined; size: string; quality: string;
  format: string; moderation: string; webSearchEnabled: boolean; promptMode: string; prompt: string; elementIds: readonly string[];
  backgroundPreset: string | null | undefined; storyboard: boolean;
}): Record<string, unknown> {
  return {
    provider: v.provider, model: v.model, imageToolModel: v.imageToolModel ?? null, reasoningEffort: v.reasoningEffort ?? null, size: v.size,
    quality: v.quality, format: v.format, moderation: v.moderation, webSearchEnabled: v.webSearchEnabled, promptMode: v.promptMode,
    contextMode: "parent-plus-refs", searchMode: v.webSearchEnabled ? "on" : "off", operation: "generate", prompt: v.prompt, generationPrompt: v.prompt,
    elementIds: [...v.elementIds], nai: {},
    ...(v.backgroundPreset ? { backgroundPreset: v.backgroundPreset } : {}), ...(v.storyboard ? { storyboard: true } : {}),
  };
}

/** The parameters of a classic generate request as the version before the wish was recorded described them (see ClassicSubmitInput.legacyParams). */
export function legacyClassicGenerateParams(v: {
  provider: string; model: string; imageToolModel: string | undefined; reasoningEffort: string | undefined; size: string; quality: string;
  format: string; moderation: string; promptMode: string; webSearchEnabled: boolean; backgroundPreset: string | null | undefined; storyboard: boolean; prompt: string;
}): Record<string, unknown> {
  return { provider: v.provider, model: v.model, imageToolModel: v.imageToolModel ?? null, reasoningEffort: v.reasoningEffort ?? null,
    size: v.size, quality: v.quality, format: v.format, moderation: v.moderation, mode: v.promptMode, webSearchEnabled: v.webSearchEnabled,
    backgroundPreset: v.backgroundPreset ?? null, storyboard: v.storyboard, prompt: v.prompt };
}
