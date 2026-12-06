import { PROVIDER_MODELS, isCoreProviderId } from "../generated/providers";
import type { ImageOptionContract, ImageOptionName } from "../../../lib/providers/types";
import type { OptionControls } from "../../../shared/capability/controlTypes";
import type { GenerateRequest, Provider } from "../types";
import { isReasoningEffort, pickedReasoningEffort } from "./reasoning";
import { newNodeImageQuality, isImageToolModel } from "./imageModels";
import { reconcileCoreSelection } from "./coreSelection";
import { effectiveImageControls } from "../../../lib/modelControls";
import { falSizeForModel } from "../../../lib/fal/size";
import { kieSizeOptions } from "../../../lib/kie/options";
import type { AppState } from '../store/storeTypes';
import type { WorkflowDraft } from '../store/storeDomainTypes';

/**
 * The option controls a (provider, model, renderer) really has. `spec` is the model's effective control spec
 * (lib/modelControls.ts): the lane baseline with the registry row's restatement laid over it. `has("quality")` /
 * `has("format")` read the spec's pick lists — a model whose spec says `qualities: null` (e.g. fal nano-banana-2) has no
 * quality option even when its lane lists the field. Every other name follows the lane contract's `fields` as before.
 */
export function imageOptionSupport(provider: unknown, model: string, renderer?: unknown) {
  const contract: ImageOptionContract | null = isCoreProviderId(provider)
    && (provider === "comfy" || (PROVIDER_MODELS[provider].image as readonly string[]).includes(model))
    ? PROVIDER_MODELS[provider].imageOptions : null;
  const spec: OptionControls | null = effectiveImageControls(provider, model, renderer);
  const has = (name: ImageOptionName) =>
    name === "quality" ? contract?.fields.includes(name) === true && spec?.qualities != null
    : name === "format" ? contract?.fields.includes(name) === true && spec?.formats != null
    : contract?.fields.includes(name) === true;
  const qualities = has("quality") && spec?.qualities ? [...spec.qualities] : [];
  const formats = has("format") && spec?.formats ? [...spec.formats] : [];
  return { contract, spec, has, qualities, formats };
}

export type ImageOptionValues = Pick<GenerateRequest, "quality" | "size" | "format" | "moderation" | "reasoningEffort" | "webSearchEnabled" | "imageToolModel" | "seed">;
export type ImageSettings = Pick<AppState,'quality'|'format'|'moderation'|'imageToolModel'|'reasoningEffort'|'reasoningEffortChosen'|'webSearchEnabled'|'getResolvedSize'>;
export function captureImageOptions(s:ImageSettings):ImageOptionValues {
  return {quality:s.quality,size:s.getResolvedSize(),format:s.format,moderation:s.moderation,
    imageToolModel:s.imageToolModel??undefined,reasoningEffort:pickedReasoningEffort(s),webSearchEnabled:s.webSearchEnabled};
}
/** The panel's options as a node keeps them: every one but the size, which the node and the run already carry. */
export function panelOptionsForNode(s: ImageSettings): ImageOptionValues {
  const all = captureImageOptions(s);
  return { format: all.format, moderation: all.moderation, imageToolModel: all.imageToolModel, reasoningEffort: all.reasoningEffort, webSearchEnabled: all.webSearchEnabled };
}
/**
 * What a node made on the Grok account lane starts with: its own quality, high. The node holds the value itself, so neither the panel
 * nor a later default can move it. A node on any other lane gets none and keeps following the panel, and a node that was saved
 * without a value is never given one here. `lane` is the node's own provider, or undefined for a node that follows the panel's.
 */
export function newNodeWorkflowDraft(s: ImageSettings & Pick<AppState, 'provider' | 'videoModelSelected'>, lane?: string | null): WorkflowDraft | undefined {
  const provider = lane || s.provider;
  if (provider !== 'grok' || s.videoModelSelected) return undefined;
  return { version: 1, presetIds: [], insertedPrompts: [], promptMode: 'auto', requestOptions: { ...panelOptionsForNode(s), quality: newNodeImageQuality(provider) } };
}
/** The Grok default for a node whose lane was switched to Grok and that holds no quality of its own (a branch variant). */
export function withGrokDefaultQuality(draft: WorkflowDraft | undefined, panel?: ImageOptionValues): WorkflowDraft | undefined {
  if (draft?.requestOptions?.quality) return draft;
  const requestOptions = { ...(draft?.requestOptions ?? panel ?? {}), quality: newNodeImageQuality('grok') };
  return { version: 1, presetIds: [], insertedPrompts: [], promptMode: 'auto', ...draft, requestOptions };
}
type Values = ImageOptionValues;
/** A ratio-and-tier lane takes only its own family's sizes, checked against the model's table (fal also reads a square pixel size); every other lane takes none of them. */
function sizeFitsLane(provider: Provider, model: string | undefined, size: string): boolean {
  if (provider === "kie") return kieSizeOptions(size, model) !== null;
  if (provider === "fal") return falSizeForModel(model ?? "", size) !== null;
  return !/^(?:kie(?:-sunburst)?|fal):/.test(size);
}
/** Shared last-mile filter for classic and node requests, including reopened graphs. */
export function imageRequestOptions(provider: Provider, model: string | undefined, values: Values) {
  const selection = reconcileCoreSelection({ provider, imageModel: model });
  const effectiveModel = provider === "comfy" ? model : selection.imageModel;
  const support = imageOptionSupport(provider, effectiveModel ?? "", values.imageToolModel);
  const result: Partial<Values> & { provider: Provider; model?: string } = { provider, model: effectiveModel };
  if (support.spec?.seed && values.seed !== undefined) result.seed = values.seed;
  // quality/format are filtered against the model's effective spec (same rule as the server's selectImageOptions,
  // lib/engine/request/options.ts): a value outside the spec's list defaults/drops, and a model whose spec says
  // null takes no quality at all — every request carries the default.
  if (support.has("quality")) result.quality = support.qualities.includes(values.quality ?? "") ? values.quality : "medium";
  if (support.has("size") && typeof values.size === "string" && sizeFitsLane(provider, effectiveModel, values.size)) result.size = values.size;
  if (support.has("format") && support.formats.includes(values.format ?? "")) result.format = values.format;
  if (support.has("moderation") && ["low", "auto"].includes(values.moderation ?? "")) result.moderation = values.moderation;
  if (support.has("imageToolModel") && isImageToolModel(values.imageToolModel)) result.imageToolModel = values.imageToolModel;
  if (support.has("reasoningEffort") && isReasoningEffort(values.reasoningEffort)) result.reasoningEffort = values.reasoningEffort;
  if (support.has("webSearchEnabled") && typeof values.webSearchEnabled === "boolean") result.webSearchEnabled = values.webSearchEnabled;
  return result;
}
