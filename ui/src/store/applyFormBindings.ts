import { isImageModel, isImageToolModel } from "../lib/imageModels";
import { isReasoningEffort } from "../lib/reasoning";
import { imageOptionSupport } from "../lib/imageOptionSupport";
import type { FormBindings, FormKey } from "../lib/basicImageForm";
import { isFormat, isModeration, isProvider, isQuality, parseMetadataSize } from "./storePersistence";
import { useAppStore } from "./useAppStore";
import { useMpwStore } from "./mpwStore";

/**
 * Puts the values of a `basic-image` workflow into the create form: what the form holds after "open as form". Only the form's
 * own state changes (no submission, no MPW call, no credit). A value the form cannot take now (a model of a lane that is not
 * connected, a size the pickers do not know) is left as it was and named in the result, never applied by guess.
 */

/** The aspect ratio itself holds a colon ("grok:4:5:1k"), so it is everything between the first and the last one (lib/grokSizeMapper.ts reads it the same way). */
const GROK_SIZE = /^grok:(.+):(1k|1\.5k|2k)$/;

function applySize(size: unknown): boolean {
  const store = useAppStore.getState();
  if (typeof size !== "string") return false;
  const grok = GROK_SIZE.exec(size);
  if (grok) { store.setGrokAspectRatio(grok[1]!); store.setGrokResolution(grok[2] as "1k" | "1.5k" | "2k"); return true; }
  const parsed = parseMetadataSize(size);
  if (!parsed.preset) return false;
  store.setSizePreset(parsed.preset);
  if (parsed.preset === "custom" && parsed.w && parsed.h) store.setCustomSize(parsed.w, parsed.h);
  return true;
}

function applyMpw(bindings: FormBindings): boolean {
  const mpw = useMpwStore.getState();
  const enabled = bindings.mpwEnabled === true;
  const engine = (bindings.mpwEngine ?? mpw.engine) as typeof mpw.engine;
  const model = typeof bindings.mpwModel === "string" ? bindings.mpwModel : mpw.models[engine];
  return mpw.configure({ enabled, engine, models: { ...mpw.models, [engine]: model } });
}

function applyReferences(references: unknown): boolean {
  const store = useAppStore.getState();
  const own = Array.isArray(references) ? references.filter((ref): ref is string => typeof ref === "string") : [];
  store.clearReferences();
  for (const ref of own) store.addReferenceDataUrl(ref);
  return own.length === (Array.isArray(references) ? references.length : 0);
}

/** Whether the form can take this value for this key now (the same test `applyFormBindings` applies). */
export function formValueIsApplicable(key: FormKey, value: unknown): boolean {
  switch (key) {
    case "prompt": return typeof value === "string";
    case "provider": return isProvider(value);
    case "model": return isImageModel(value);
    case "size": return typeof value === "string" && (GROK_SIZE.test(value) || parseMetadataSize(value).preset !== undefined);
    case "quality": return isQuality(value);
    case "format": return isFormat(value);
    case "moderation": return isModeration(value);
    case "imageToolModel": return value === null || isImageToolModel(value);
    case "reasoningEffort": return isReasoningEffort(value);
    case "webSearchEnabled": case "mpwEnabled": return typeof value === "boolean";
    case "promptMode": return value === "auto" || value === "direct";
    default: return true;
  }
}

/**
 * The keys that could not be applied. `only` limits the change to those keys (a restore the user ticked part by part); without
 * it every key is applied, and the prompt and the references are replaced even when the bindings leave them out.
 */
/** Whether the lane the panel is on now (after the provider and model above were applied) takes a reasoning effort. */
function laneTakesReasoning(): boolean {
  const { provider, imageModel } = useAppStore.getState();
  return imageOptionSupport(provider, imageModel).has("reasoningEffort");
}

export function applyFormBindings(bindings: FormBindings, only?: ReadonlySet<FormKey>): FormKey[] {
  const store = useAppStore.getState();
  const skipped: FormKey[] = [];
  const wanted = (key: FormKey) => only === undefined || only.has(key);
  const take = (key: FormKey, ok: boolean) => { if (!ok && bindings[key] !== undefined && wanted(key)) skipped.push(key); };
  if (wanted("prompt")) store.setPrompt(typeof bindings.prompt === "string" ? bindings.prompt : "");
  if (wanted("provider")) { if (isProvider(bindings.provider)) store.setProvider(bindings.provider); else take("provider", false); }
  if (wanted("model")) { if (isImageModel(bindings.model)) store.setImageModel(bindings.model); else take("model", false); }
  if (wanted("size")) take("size", applySize(bindings.size));
  if (wanted("quality")) { if (isQuality(bindings.quality)) store.setQuality(bindings.quality); else take("quality", false); }
  if (wanted("format")) { if (isFormat(bindings.format)) store.setFormat(bindings.format); else take("format", false); }
  if (wanted("moderation")) { if (isModeration(bindings.moderation)) store.setModeration(bindings.moderation); else take("moderation", false); }
  const toolModel = bindings.imageToolModel;
  if (wanted("imageToolModel")) { if (isImageToolModel(toolModel)) store.setImageToolModel(toolModel); else if (toolModel === null) store.setImageToolModel(null); }
  if (wanted("reasoningEffort")) {
    const effort = bindings.reasoningEffort;
    // A form without an effort on a lane that takes one was made unpicked; applying it unpicks too, so the same request comes back.
    if (isReasoningEffort(effort)) store.applyRequestReasoningEffort(effort);
    else if (effort === undefined) { if (laneTakesReasoning()) store.applyRequestReasoningEffort(undefined); }
    else take("reasoningEffort", false);
  }
  if (wanted("webSearchEnabled") && typeof bindings.webSearchEnabled === "boolean") store.setWebSearchEnabled(bindings.webSearchEnabled);
  if (wanted("promptMode") && (bindings.promptMode === "auto" || bindings.promptMode === "direct")) store.setPromptMode(bindings.promptMode);
  if (wanted("mpwEnabled")) take("mpwEnabled", applyMpw(bindings));
  if (wanted("references")) take("references", applyReferences(bindings.references));
  return skipped;
}
