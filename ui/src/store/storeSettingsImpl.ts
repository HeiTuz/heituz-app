import { kieSizeOptions } from "../../../lib/kie/options";
import type { ImageToolModel } from "../types";
import { normalizeImageQuality } from "../lib/imageModels";
import type { Provider, Quality, SizePreset, Format, Moderation, ImageModel, Count } from "../types";
import { defaultReasoningEffortFor, type ReasoningEffort } from "../lib/reasoning";
import {
  setCoreProviderSelection, setCoreImageSelection, setCoreVideoSelection,
  setCoreComfyWorkflowSelection, setCoreComfyVideoSelection,
} from "./storeCoreSelectionImpl";
import { listedSizeFor, parseRequestedCustomSide } from "../lib/size";
import { imageOptionSupport } from "../lib/imageOptionSupport";
import type { NaiOptions, NaiOptionOverrides } from "../lib/naiOptions";
import { foreignRatioTierSize, ratioTierFamilyOf, resolveFalSize } from "../lib/ratioTierSize";
import { getEffectiveVideoSourceCount } from "../lib/videoSourceCount";
import {
  clearSavedReasoningEffort,
  saveReasoningEffort,
  saveWebSearchEnabled,
  saveGenerationDefaultsPatch,
  saveNaiOverrides,
  normalizeCount,
} from "./storePersistence";
import type { StoreSet, StoreGet } from "./storeTypes";

export function setProviderImpl(provider: Provider, set: StoreSet, get: StoreGet): void {
  // A ratio-and-tier size made by another lane's picker (KIE's, fal's) means nothing to this lane.
  if (foreignRatioTierSize(provider, get().sizePreset)) setSizePresetImpl("1024x1024", set);
  setCoreProviderSelection(provider, set, get);
}

export function setImageToolModelImpl(imageToolModel: ImageToolModel | null, set: StoreSet, get: StoreGet): void {
  if (get().provider !== "api") imageToolModel = null;
  const quality = normalizeImageQuality(get().provider, imageToolModel, get().quality);
  saveGenerationDefaultsPatch({ imageToolModel, quality });
  set({ imageToolModel, quality });
}

export function setQualityImpl(quality: Quality, set: StoreSet, get: StoreGet): void {
  quality = normalizeImageQuality(get().provider, get().imageToolModel, quality);
  saveGenerationDefaultsPatch({ quality });
  set({ quality });
}

export function setSizePresetImpl(sizePreset: SizePreset, set: StoreSet): void {
  saveGenerationDefaultsPatch({ sizePreset });
  set({ sizePreset });
}

export function setCustomSizeImpl(w: number, h: number, set: StoreSet, get: StoreGet): void {
  const customW = parseRequestedCustomSide(w, get().customW);
  const customH = parseRequestedCustomSide(h, get().customH);
  saveGenerationDefaultsPatch({ customW, customH });
  set({ customW, customH });
}

export function setGrokAspectRatioImpl(grokAspectRatio: string, set: StoreSet): void {
  saveGenerationDefaultsPatch({ grokAspectRatio });
  set({ grokAspectRatio });
}

export function setGrokResolutionImpl(grokResolution: "1k" | "1.5k" | "2k", set: StoreSet): void {
  saveGenerationDefaultsPatch({ grokResolution });
  set({ grokResolution });
}

export function setFormatImpl(format: Format, set: StoreSet): void {
  saveGenerationDefaultsPatch({ format });
  set({ format });
}

export function setModerationImpl(moderation: Moderation, set: StoreSet): void {
  saveGenerationDefaultsPatch({ moderation });
  set({ moderation });
}

export function setImageModelImpl(imageModel: ImageModel, set: StoreSet, get: StoreGet): void {
  setCoreImageSelection(imageModel, set, get);
}

export function selectVideoModelImpl(model: string | undefined, set: StoreSet, get: StoreGet): void {
  setCoreVideoSelection(model, set, get);
}

export function setComfyWorkflowImpl(workflowId: string | null, set: StoreSet, get: StoreGet): void {
  setCoreComfyWorkflowSelection(workflowId, set, get);
}

export function setComfyVideoWorkflowImpl(workflowId: string | null, set: StoreSet, get: StoreGet): void {
  setCoreComfyVideoSelection(workflowId, set, get);
}

export function activeVideoRefCountImpl(get: StoreGet): number {
  return getEffectiveVideoSourceCount(get());
}

export function setReasoningEffortImpl(reasoningEffort: ReasoningEffort, set: StoreSet): void {
  saveReasoningEffort(reasoningEffort);
  set({ reasoningEffort, reasoningEffortChosen: true });
}

/**
 * Takes the effort a recorded request or a form carried (a restore, a reattach, a form opened from a graph). No effort, or the
 * current lane's own default, is what an unpicked request sends, so the pick is cleared and the lane default applies again; any
 * other value is the pick that request was made with.
 */
export function applyRequestReasoningEffortImpl(effort: ReasoningEffort | undefined, set: StoreSet, get: StoreGet): void {
  const laneDefault = defaultReasoningEffortFor(get().provider);
  if (effort !== undefined && effort !== laneDefault) { setReasoningEffortImpl(effort, set); return; }
  clearSavedReasoningEffort();
  set({ reasoningEffort: laneDefault, reasoningEffortChosen: false });
}

export function setWebSearchEnabledImpl(webSearchEnabled: boolean, set: StoreSet): void {
  saveWebSearchEnabled(webSearchEnabled);
  set({ webSearchEnabled });
}

export function setCountImpl(count: Count, set: StoreSet): void {
  const next = normalizeCount(count);
  saveGenerationDefaultsPatch({ count: next });
  set({ count: next });
}

export function setMultimodeImpl(enabled: boolean, set: StoreSet, get: StoreGet): void {
  if (enabled && get().uiMode !== "classic") return;
  saveGenerationDefaultsPatch({ multimode: enabled });
  const s = get();
  set({
    multimode: enabled,
    multimodeSequences: enabled ? s.multimodeSequences : {},
    multimodePreviewFlightId: enabled ? s.multimodePreviewFlightId : null,
  });
}

export function setMultimodeMaxImagesImpl(count: Count, set: StoreSet): void {
  const next = normalizeCount(count);
  saveGenerationDefaultsPatch({ multimodeMaxImages: next });
  set({ multimodeMaxImages: next });
}

export function setPromptModeImpl(promptMode: "auto" | "direct", set: StoreSet): void {
  saveGenerationDefaultsPatch({ promptMode });
  set({ promptMode });
}

export function setPromptImpl(prompt: string, set: StoreSet): void {
  saveGenerationDefaultsPatch({ prompt });
  set({ prompt });
}

export function setNegativePromptImpl(negativePrompt: string, set: StoreSet): void {
  // Persisted with the composer draft: an image whose undesired-content prompt
  // is unrecoverable cannot be reproduced.
  saveGenerationDefaultsPatch({ negativePrompt });
  set({ negativePrompt });
}

/**
 * Records ONE override. Fields the user never touches stay absent, so they keep
 * resolving from the operator's configuration rather than freezing at whatever
 * this client shipped with (020).
 */
export function setNaiOptionImpl<K extends keyof NaiOptions>(
  key: K,
  value: NaiOptions[K],
  set: StoreSet,
  get: StoreGet,
): void {
  const naiOptionOverrides: NaiOptionOverrides = { ...get().naiOptionOverrides, [key]: value };
  saveNaiOverrides(naiOptionOverrides);
  // In-memory update is unconditional: a quota failure must not cost the user
  // their current session's choice.
  set({ naiOptionOverrides });
}

/** Clears every override, returning all ten fields to operator configuration. */
export function resetNaiOptionsImpl(set: StoreSet): void {
  saveNaiOverrides({});
  set({ naiOptionOverrides: {} });
}

export function getResolvedSizeImpl(get: StoreGet): string {
  const { provider, sizePreset, customW, customH, grokAspectRatio, grokResolution,imageModel } = get();
  if (provider === "grok" || provider === "grok-api") {
    return `grok:${grokAspectRatio}:${grokResolution}`;
  }
  const size = sizePreset === "custom" ? `${customW}x${customH}` : sizePreset;
  if (provider === "kie") return kieSizeOptions(size,imageModel) ? size : "kie:auto:1K";
  if (provider === "fal") return resolveFalSize(size);
  if (ratioTierFamilyOf(size)) return "1024x1024";
  // A lane that reads a pixel size as one of its own ratios (MiniMax) sends a listed size it does not offer as the closest it does,
  // so the request, the summary line and the picker name one ratio. A custom size is the user's own pixels and goes as typed.
  return sizePreset === "custom" ? size : listedSizeFor(size, imageOptionSupport(provider, imageModel).spec?.ratios);
}
