import { formRouteOf, type FormRoute, type FormSource } from "../lib/basicImageForm";
import { compressionRequest, partialImageRequest } from "../lib/imageLaneControls";
import { pickedReasoningEffort } from "../lib/reasoning";
import { useMpwStore } from "./mpwStore";
import { composePrompt } from "./storePersistence";
import type { AppState } from "./storeTypes";

export function formSourceOf(state: AppState, sizeOverride?: string): FormSource {
  const mpw = useMpwStore.getState();
  return {
    prompt: composePrompt(state.prompt, []), insertedPrompts: state.insertedPrompts,
    provider: state.provider, imageModel: state.imageModel, comfyWorkflow: state.comfyWorkflow, imageToolModel: state.imageToolModel,
    quality: state.quality, format: state.format, ...compressionRequest(state), partialPreview: partialImageRequest(state).partialImages > 0, moderation: state.moderation, reasoningEffort: pickedReasoningEffort(state),
    webSearchEnabled: state.webSearchEnabled, promptMode: state.promptMode, size: sizeOverride ?? state.getResolvedSize(),
    count: state.count, multimode: state.multimode, uiMode: state.uiMode, storyboardActive: state.storyboardActive,
    providerUrlReference: state.providerUrlReference, referenceImages: state.referenceImages, selectedElementIds: state.selectedElementIds,
    videoModelSelected: state.videoModelSelected, comfyVideoWorkflow: state.comfyVideoWorkflow,
    mpw: { enabled: mpw.enabled, engine: mpw.engine, model: mpw.models[mpw.engine] ?? "" },
  };
}

/** Template run, or the classic request. */
export const createRouteOf = (state: AppState, sizeOverride?: string): FormRoute => formRouteOf(formSourceOf(state, sizeOverride));
