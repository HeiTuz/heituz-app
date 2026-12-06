import { PROVIDER_SURFACE_SUPPORT, isCoreProviderId } from "../generated/providers";
import { effectiveCoreGenerationMode } from "./coreGenerationMode";
import { imageRequestOptions } from "./imageOptionSupport";
import type { Format, ImageToolModel, Moderation, Provider, Quality } from "../types";
import type { ReasoningEffort } from "./reasoning";
import { mpwDefaultOn } from "../../../lib/mpw/target";

/**
 * The create form is one built-in template, `basic-image` (text -> MPW -> image), with the user's values bound to the 15
 * parameters the template exposes. Running the form is a template run: the server instantiates the template, plans it exactly
 * as it plans a saved graph and runs it, so nothing here builds a provider request or calls MPW.
 *
 * The renderer must not import `shared/workflow/templates.ts` (its first line is zod, which must stay out of the bundle), so the
 * key list is kept here and `tests/basic-image-form-fields.test.ts` holds it equal to the template's own list.
 */

export const BASIC_IMAGE_TEMPLATE = { id: "basic-image", version: 1 } as const;

/** Node ids of a template instance. Fixed, so an instance is the same workflow whoever builds it. */
export const FORM_NODES = { text: "text", mpw: "mpw", image: "image" } as const;

export type FormNodeId = (typeof FORM_NODES)[keyof typeof FORM_NODES];
export type FormWidget = "textarea" | "switch" | "select" | "model" | "size" | "options" | "toggle" | "tray";
export type FormGroup = "basic" | "model" | "detail";

export interface FormFieldSpec {
  readonly key: string;
  readonly node: FormNodeId;
  /** Dotted path into the node's params, as the template declares it. */
  readonly param: string;
  readonly widget: FormWidget;
  readonly group: FormGroup;
}

export const FORM_FIELDS = [
  { key: "prompt", node: "text", param: "prompt", widget: "textarea", group: "basic" },
  { key: "mpwEnabled", node: "mpw", param: "mpwEnabled", widget: "switch", group: "basic" },
  { key: "mpwEngine", node: "mpw", param: "mpwEngine", widget: "select", group: "basic" },
  { key: "mpwModel", node: "mpw", param: "mpwModel", widget: "select", group: "basic" },
  { key: "provider", node: "image", param: "provider", widget: "model", group: "model" },
  { key: "model", node: "image", param: "model", widget: "model", group: "model" },
  { key: "size", node: "image", param: "size", widget: "size", group: "basic" },
  { key: "quality", node: "image", param: "workflowDraft.requestOptions.quality", widget: "options", group: "basic" },
  { key: "format", node: "image", param: "workflowDraft.requestOptions.format", widget: "select", group: "detail" },
  { key: "moderation", node: "image", param: "workflowDraft.requestOptions.moderation", widget: "select", group: "detail" },
  { key: "imageToolModel", node: "image", param: "workflowDraft.requestOptions.imageToolModel", widget: "select", group: "detail" },
  { key: "reasoningEffort", node: "image", param: "workflowDraft.requestOptions.reasoningEffort", widget: "select", group: "detail" },
  { key: "webSearchEnabled", node: "image", param: "workflowDraft.requestOptions.webSearchEnabled", widget: "toggle", group: "detail" },
  { key: "promptMode", node: "image", param: "workflowDraft.promptMode", widget: "select", group: "detail" },
  { key: "references", node: "image", param: "referenceImages", widget: "tray", group: "basic" },
] as const satisfies readonly FormFieldSpec[];

export type FormKey = (typeof FORM_FIELDS)[number]["key"];
export const FORM_KEYS: readonly FormKey[] = FORM_FIELDS.map((field) => field.key);

export type FormBindings = Partial<Record<FormKey, unknown>>;

/** The part of the app's state the form reads. Structural, so a test can pass a plain object. */
export interface FormSource {
  readonly prompt: string;
  readonly insertedPrompts: readonly unknown[];
  readonly provider: Provider;
  readonly imageModel: string;
  readonly comfyWorkflow?: string | null | undefined;
  readonly imageToolModel: ImageToolModel | null | undefined;
  readonly quality: Quality;
  readonly format: Format;
  readonly outputCompression?: number | null; readonly partialPreview?: boolean;
  readonly moderation: Moderation;
  /** The user's pick; absent while they have not picked one (pickedReasoningEffort). */
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly webSearchEnabled: boolean;
  readonly promptMode: "auto" | "direct";
  /** The size the request would carry (already resolved from the preset or the custom fields). */
  readonly size: string;
  readonly count: number;
  readonly multimode: boolean;
  readonly uiMode: string;
  readonly storyboardActive: boolean;
  readonly providerUrlReference: string | null;
  readonly referenceImages: readonly string[];
  readonly selectedElementIds: readonly string[];
  readonly videoModelSelected: string | false | null | undefined;
  readonly comfyVideoWorkflow?: string | null | undefined;
  readonly mpw: { readonly enabled: boolean; readonly engine: "codex" | "claude" | "grok"; readonly model: string };
}

/** Why a form state cannot be a template run. Each one is a feature the template does not carry. */
export type ClassicReason =
  | "surface" | "mode" | "count" | "insertedPrompts" | "storyboard" | "elements" | "urlReference" | "provider" | "imageLane";

export type FormRoute =
  | { readonly kind: "template"; readonly bindings: FormBindings }
  | { readonly kind: "classic"; readonly reasons: readonly ClassicReason[] };

/**
 * Lanes that stay on the classic request. NovelAI keeps its own request shape. KIE is development-only, and its credit
 * fixture keeps the classic request.
 */
const CLASSIC_ONLY_LANES: ReadonlySet<string> = new Set(["nai", "kie"]);

/** Lanes whose node surface the engine runs and that the template takes. */
export function laneTakesTemplate(provider: string): boolean {
  if (CLASSIC_ONLY_LANES.has(provider) || !isCoreProviderId(provider)) return false;
  return PROVIDER_SURFACE_SUPPORT[provider].node.supported;
}

/**
 * A lane that only a template run can use: the classic routes refuse it (fal has to resume from a receipt, which the classic
 * pipeline cannot), so the form has no other path to fall back to.
 */
export function laneIsTemplateOnly(provider: string): boolean {
  return isCoreProviderId(provider) && !PROVIDER_SURFACE_SUPPORT[provider].generate.supported && laneTakesTemplate(provider);
}

/** A lane the form can offer: the classic request runs it, or the template run does. The classic surface alone would hide fal. */
export function laneSelectable(provider: string): boolean {
  return isCoreProviderId(provider) && (PROVIDER_SURFACE_SUPPORT[provider].generate.supported || laneTakesTemplate(provider));
}

/** Lanes that make one image per request whatever the picker says: NovelAI and the KIE service send one, and a template-only lane runs one. */
const ONE_IMAGE_LANES: ReadonlySet<string> = new Set(["nai", "kie"]);
export const lanePinsOneImage = (provider: string): boolean => ONE_IMAGE_LANES.has(provider) || laneIsTemplateOnly(provider);

function requestedCount(source: FormSource): number {
  return lanePinsOneImage(source.provider) ? 1 : source.count;
}

export function classicReasonsOf(source: FormSource): ClassicReason[] {
  const reasons: ClassicReason[] = [];
  // The form lives on the create screen; a request made from anywhere else keeps the request it always had. A lane that only a
  // template run can use has no such request, so for it the screen makes no difference (the home composer sends the same run).
  if (source.uiMode !== "classic" && !laneIsTemplateOnly(source.provider)) reasons.push("surface");
  if (effectiveCoreGenerationMode({ provider: source.provider, uiMode: source.uiMode, multimode: source.multimode,
    videoModelSelected: source.videoModelSelected, comfyVideoWorkflow: source.comfyVideoWorkflow ?? null }) !== "image") reasons.push("mode");
  if (!laneTakesTemplate(source.provider)) reasons.push("provider");
  if (requestedCount(source) > 1) reasons.push("count");
  if (source.outputCompression != null || source.partialPreview) reasons.push("imageLane");
  if (source.insertedPrompts.length > 0) reasons.push("insertedPrompts");
  if (source.storyboardActive) reasons.push("storyboard");
  if (source.selectedElementIds.length > 0) reasons.push("elements");
  if (source.providerUrlReference) reasons.push("urlReference");
  return reasons;
}

/**
 * Why a form on a template-only lane cannot be sent: each reason is something the template does not carry, and the classic
 * request that would carry it refuses the lane. Empty for every other lane (they fall back to the classic request) and for a form
 * the template can run. Checked before anything is sent, so the button can say why instead of the server refusing.
 */
export function templateOnlyBlockOf(source: FormSource): ClassicReason[] {
  return laneIsTemplateOnly(source.provider) ? classicReasonsOf(source) : [];
}

/**
 * The values of the template's parameters for this form state. Only keys the template exposes are produced (an unknown key is
 * a 422), and a lane's own option filter decides which options exist, so an option the lane does not read is not sent.
 */
export function formBindingsOf(source: FormSource): FormBindings {
  const options = imageRequestOptions(source.provider, source.provider === "comfy" ? source.comfyWorkflow ?? undefined : source.imageModel, {
    quality: source.quality, size: source.size, format: source.format, moderation: source.moderation,
    imageToolModel: source.imageToolModel ?? undefined, reasoningEffort: source.reasoningEffort, webSearchEnabled: source.webSearchEnabled,
  });
  // A model that rewrites prompts itself starts without MPW whatever the saved switch says; the saved switch itself is not changed.
  const mpwOn = source.mpw.enabled && mpwDefaultOn(options.model);
  const bindings: FormBindings = { prompt: source.prompt, mpwEnabled: mpwOn, provider: options.provider, promptMode: source.promptMode };
  if (mpwOn) {
    bindings.mpwEngine = source.mpw.engine;
    if (source.mpw.model) bindings.mpwModel = source.mpw.model;
  }
  if (options.model) bindings.model = options.model;
  if (options.size !== undefined) bindings.size = options.size;
  if (options.quality !== undefined) bindings.quality = options.quality;
  if (options.format !== undefined) bindings.format = options.format;
  if (options.moderation !== undefined) bindings.moderation = options.moderation;
  if (options.imageToolModel !== undefined) bindings.imageToolModel = options.imageToolModel;
  if (options.reasoningEffort !== undefined) bindings.reasoningEffort = options.reasoningEffort;
  if (options.webSearchEnabled !== undefined) bindings.webSearchEnabled = options.webSearchEnabled;
  if (source.referenceImages.length > 0) bindings.references = [...source.referenceImages];
  return bindings;
}

/** Template run, or the classic request when something the template does not carry is switched on. */
export function formRouteOf(source: FormSource): FormRoute {
  const reasons = classicReasonsOf(source);
  return reasons.length === 0 ? { kind: "template", bindings: formBindingsOf(source) } : { kind: "classic", reasons };
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * The same values, the same key: sorted keys, and each reference reduced to its length and a hash so a megabyte of base64 is
 * not kept as a map key. Two runs with one key are one wish pressed twice.
 */
export function bindingsKeyOf(bindings: FormBindings): string {
  const entries = Object.keys(bindings).sort().map((key) => {
    const value = (bindings as Record<string, unknown>)[key];
    if (key !== "references" || !Array.isArray(value)) return [key, value];
    return [key, value.map((ref) => (typeof ref === "string" ? `b64:${ref.length}:${fnv1a(ref)}` : `result:${(ref as { result: string }).result}`))];
  });
  return JSON.stringify(entries);
}
