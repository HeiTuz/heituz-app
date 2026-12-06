import type { KieRecovery } from "../kie/taskStore.js";
import type { RuntimeContext } from "../runtimeContext.js";
import type { CoreProviderId } from "../providers/registry.js";
import type { ExecutionReference } from "../providers/execution/types.js";
import type { NaiRequestOptions } from "../naiOptions.js";
import { readNaiOptions } from "../naiOptions.js";
import { withRequestedSize } from "../sizeNudge.js";
import { loadAssetB64 } from "../nodeStore.js";
import { summarizeReferencePayload } from "../refs.js";
import { normalizeStepQuality } from "../modelControls.js";
import { resolveProviderOptions } from "../providerOptions.js";
import { resolveGrokQualityModel } from "../imageModels.js";
import { checkImageExecutionAdmission } from "../providers/execution/admission.js";
import { getProviderSurfaceSupport } from "../providers/derive.js";
import { validateNodeInputs, validateExtraParentNodeIds } from "../nodeValidation.js";
import { resolveNodeReferences } from "../nodeReferences.js";
import { loadParentNodeB64, type NodeGenerateBody } from "../nodeHelpers.js";
import { validateGenerationPrompt } from "../generationInputValidation.js";
import { falInputProblem } from "../fal/constraint.js";
import { KIE_CREDIT_MODELS, kieTableProblem } from "../cloud/kieTask.js";
import type { VerifiedDerivedImage } from "./planning/derivedOutput.js";

/**
 * Everything a node generation needs that can be decided WITHOUT touching a provider:
 * request validation, option resolution, reading the parent and reference images from disk.
 * Nothing here sends a byte to a provider, so a failure here is always a clean "not sent".
 *
 * This is the first half of the former runNodeGeneration, unchanged in behavior and in the
 * order its checks run; each rejection carries the exact status and body the route used to
 * answer with, so clients and tests see no difference.
 */

export interface Rejection {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export interface PreparedNodeStep {
  readonly requestId: string;
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
  readonly parentNodeId: string | null;
  readonly extraParentNodeIds: string[];
  readonly provider: CoreProviderId;
  readonly model: string;
  readonly imageToolModel: string | undefined;
  readonly reasoningEffort: string | undefined;
  readonly size: string;
  readonly quality: string;
  readonly format: string;
  readonly moderation: string;
  readonly webSearchEnabled: boolean;
  readonly promptMode: "auto" | "direct";
  readonly contextMode: "parent-plus-refs" | "parent-only";
  readonly searchMode: "off" | "auto" | "on";
  /** The validated prompt (with the size nudge for OAuth); what is stored as the node's prompt. */
  readonly prompt: string;
  /** What the provider receives: the prompt plus element notes. */
  readonly generationPrompt: string;
  readonly qualityWarnings: unknown[];
  readonly elementIds: string[];
  readonly elementRevisions: unknown;
  readonly parentB64: string | null;
  readonly operation: "edit" | "generate";
  readonly references: ExecutionReference[];
  readonly reportedReferenceCount: number;
  readonly inputImageCount: number;
  readonly referenceMismatchCount: number;
  readonly referenceDetectedMimes: string;
  readonly referenceDeclaredMimes: string;
  readonly referencePayload: ReturnType<typeof summarizeReferencePayload>;
  readonly nai: NaiRequestOptions;
  readonly kieRecovery: KieRecovery | undefined;
}

export type PrepareOutcome =
  | { readonly ok: true; readonly step: PreparedNodeStep }
  | { readonly ok: false; readonly rejection: Rejection };

const reject = (status: number, body: Record<string, unknown>): PrepareOutcome => ({ ok: false, rejection: { status, body } });
const optionalString = (value: unknown): string | null => (typeof value === "string" ? value : null);

interface Shape {
  provider: CoreProviderId;
  model: string;
  imageToolModel: string | undefined;
  reasoningEffort: string | undefined;
  size: string;
  quality: string;
  format: string;
  moderation: string;
  webSearchEnabled: boolean;
  promptMode: "auto" | "direct";
  contextMode: "parent-plus-refs" | "parent-only";
  searchMode: "off" | "auto" | "on";
  qualityWarnings: unknown[];
  parentNodeId: string | null;
  extraParentNodeIds: string[];
}

function kieConstraint(body: NodeGenerateBody, parentNodeId: string | null, extra: string[]): PrepareOutcome | null {
  const hasInputImage = parentNodeId || extra.length || body.externalSrc || (Array.isArray(body.references) && body.references.length);
  if (hasInputImage) {
    return reject(400, { code: "KIE_REF_UNSUPPORTED", error: { code: "KIE_REF_UNSUPPORTED", message: "KIE text-to-image does not accept input images" } });
  }
  const count = (body as { n?: unknown }).n;
  if (count !== undefined && count !== 1) return reject(400, { code: "KIE_COUNT_UNSUPPORTED", error: "KIE supports one image per request" });
  return null;
}

function surfaceRejection(ctx: RuntimeContext, provider: string, parentNodeId: string | null): PrepareOutcome | null {
  // Node mode has no comfy dispatch in this unit; without this the request falls through to
  // generateViaResponses and bills OAuth. The envelope is this file's nested shape.
  if (getProviderSurfaceSupport(provider, "node")?.supported !== false) return null;
  const kie = provider === "kie";
  const configured = Boolean(ctx.kieApiKey?.trim());
  const code = kie ? (configured ? "KIE_SURFACE_UNSUPPORTED" : "KIE_NOT_CONFIGURED") : "COMFY_SURFACE_UNSUPPORTED";
  const message = kie ? (configured ? "KIE currently supports classic text-to-image only" : "KIE server API key missing")
    : "provider 'comfy' is not supported on this surface yet";
  return reject(400, { error: { code, message }, parentNodeId });
}

function resolveShape(ctx: RuntimeContext, body: NodeGenerateBody): Shape | PrepareOutcome {
  const parentNodeId = optionalString(body.parentNodeId);
  const extra = validateExtraParentNodeIds(body.extraParentNodeIds, parentNodeId, ctx.config.limits.maxRefCount);
  if (extra.error) return reject(400, { error: extra.error, parentNodeId });
  const {
    quality: rawQuality = "medium", size = "1024x1024", format = "png", moderation = "low", mode: promptMode = "auto",
    contextMode: rawContextMode = "parent-plus-refs", searchMode: rawSearchMode = "on",
    model: rawModel, imageToolModel: rawImageToolModel, reasoningEffort: rawReasoningEffort,
  } = body;
  const { provider = "oauth" } = body;
  if (provider === "kie") {
    const blocked = kieConstraint(body, parentNodeId, extra.ids);
    if (blocked) return blocked;
  }
  const contextMode = rawContextMode === "parent-only" ? "parent-only" : rawContextMode === "ancestry" ? "ancestry" : "parent-plus-refs";
  const searchMode = rawSearchMode === "off" || rawSearchMode === "auto" ? rawSearchMode : "on";
  const unsupported = surfaceRejection(ctx, provider, parentNodeId);
  if (unsupported) return unsupported;
  const options = resolveProviderOptions(ctx, { provider, rawModel, rawImageToolModel, rawReasoningEffort, rawSize: size,
    rawWebSearchEnabled: body.webSearchEnabled, searchMode });
  if (options.error !== undefined) return reject(options.status, { error: { code: options.code, message: options.error }, parentNodeId });
  // The quality list is the resolved model's (lib/modelControls.ts), the one the request filter and the option controls read too.
  const { quality, warnings } = normalizeStepQuality({ provider, model: options.model, quality: rawQuality, imageToolModel: rawImageToolModel });
  if (contextMode === "ancestry") {
    return reject(400, { error: { code: "CONTEXT_MODE_UNSUPPORTED", message: "Ancestry context is not supported yet." }, parentNodeId });
  }
  const grokLane = options.provider === "grok" || options.provider === "grok-api";
  return {
    provider: options.provider, model: grokLane ? resolveGrokQualityModel(options.model, quality) : options.model,
    imageToolModel: options.imageToolModel, reasoningEffort: options.reasoningEffort, size: options.size, quality,
    format, moderation, webSearchEnabled: options.webSearchEnabled, promptMode: promptMode === "direct" ? "direct" : "auto",
    contextMode, searchMode, qualityWarnings: warnings, parentNodeId, extraParentNodeIds: extra.ids,
  };
}

function isOutcome(value: Shape | PrepareOutcome): value is PrepareOutcome {
  return "ok" in value;
}

function elementFields(body: NodeGenerateBody) {
  const ids = Array.isArray(body.elementIds) ? body.elementIds.filter((id: unknown): id is string => typeof id === "string" && Boolean(id)) : [];
  const revisions = body.elementRevisions && typeof body.elementRevisions === "object" ? body.elementRevisions : null;
  const notes = Array.isArray(body.elementNotes) ? body.elementNotes.filter((note: unknown): note is string => typeof note === "string" && Boolean(note.trim())) : [];
  return { ids, revisions, notes };
}

async function loadSourceImage(
  ctx: RuntimeContext, parentNodeId: string | null, externalSrc: unknown, loadParent: (nodeId: string) => Promise<string>,
): Promise<string | null> {
  if (parentNodeId) return loadParent(parentNodeId);
  if (typeof externalSrc === "string" && externalSrc.length > 0) return loadAssetB64(ctx.rootDir, externalSrc, ctx.config.storage.generatedDir);
  return null;
}

/** Throws (with status and code) when an input file is missing; the caller maps that like any other error. */
export async function prepareNodeStep(
  ctx: RuntimeContext, body: NodeGenerateBody,
  input: {
    requestId: string; kieRecovery?: KieRecovery | undefined;
    /**
     * Stand-in images for parent results that an earlier step of the same run has yet to write (by result node id).
     * Only a planner passes this, to validate and hash a request before its parents exist; a step that is going to
     * be submitted is always prepared from the real files.
     */
    stagedParents?: ReadonlyMap<string, string> | undefined;
    /** Exact derived result bytes verified by the planner, shared by planning and dispatch. */
    verifiedParents?: ReadonlyMap<string, VerifiedDerivedImage> | undefined;
  },
): Promise<PrepareOutcome> {
  const promptError = validateGenerationPrompt(body.prompt);
  if (promptError) return { ok: false, rejection: { status: 400, body: promptError } };
  const shape = resolveShape(ctx, body);
  if (isOutcome(shape)) return shape;
  if (shape.provider === 'fal' && body.seed !== undefined) {
    return reject(400, { code: 'FAL_INPUT_UNSUPPORTED', error: 'This model takes no seed.' });
  }
  const { parentNodeId } = shape;
  const validation = validateNodeInputs(ctx, body.prompt, body.references === undefined ? [] : body.references, shape.moderation,
    shape.format);
  if (validation.error) {
    return reject(400, { error: validation.error, ...(validation.code ? { code: validation.code } : {}), parentNodeId });
  }
  const prompt = shape.provider === "oauth" && body.sizeNudge !== false ? withRequestedSize(validation.prompt, shape.size) : validation.prompt;
  const elements = elementFields(body);
  const generationPrompt = input.kieRecovery?.actualPrompt ?? (elements.notes.length ? `${prompt}\n\nElement notes:\n${elements.notes.join("\n")}` : prompt);
  const loadParent = async (nodeId: string) => input.verifiedParents?.get(nodeId)?.b64 ?? input.stagedParents?.get(nodeId) ?? loadParentNodeB64(ctx, nodeId);
  const verifiedSource = parentNodeId ? undefined : [...input.verifiedParents?.values() ?? []].find((image) => image.filename === body.externalSrc);
  const parentB64 = verifiedSource?.b64 ?? await loadSourceImage(ctx, parentNodeId, body.externalSrc, loadParent);
  const operation = parentB64 ? "edit" : "generate";
  const referenceDiagnostics = validation.refCheck.referenceDiagnostics || [];
  const generateReferenceDiagnostics = operation === "generate" ? referenceDiagnostics : [];
  const resolved = await resolveNodeReferences(ctx, { provider: shape.provider, parentB64,
    extraParentNodeIds: shape.extraParentNodeIds, userReferences: validation.refCheck.refDetails, contextMode: shape.contextMode, loadParent });
  if (resolved.failure) {
    const { status, code, message } = resolved.failure;
    return reject(status, { error: { code, message }, code, parentNodeId });
  }
  const admission = checkImageExecutionAdmission(ctx, { provider: shape.provider, model: shape.model, surface: "node", referenceCount: resolved.activeReferenceCount, hasSource: Boolean(parentB64) });
  if (admission) {
    return reject(admission.status, { error: { code: admission.code, message: admission.message },
      code: admission.code, parentNodeId, requestId: input.requestId });
  }
  if (shape.provider === "fal") {
    // Only what is sent counts: a parent-only step sends the edit source alone.
    const sent = shape.contextMode === "parent-only" ? [] : resolved.executionReferences.map((ref) => ref.b64);
    const problem = falInputProblem({ model: shape.model, count: (body as { n?: unknown }).n, images: [...(parentB64 ? [parentB64] : []), ...sent] });
    if (problem) return reject(400, { code: problem.code, error: { code: problem.code, message: problem.message }, parentNodeId });
    // The request goes to KIE, so its table (png, prompt length of what is sent, reference count) is checked before anything is sent.
    if (KIE_CREDIT_MODELS.has(shape.model)
      && kieTableProblem({ format: shape.format, prompt: generationPrompt, imageCount: (parentB64 ? 1 : 0) + sent.length })) {
      return reject(400, { code: "FAL_INPUT_UNSUPPORTED", error: { code: "FAL_INPUT_UNSUPPORTED", message: "KIE does not take this format, prompt length or reference count" }, parentNodeId });
    }
  }
  const distinct = (values: Array<string | null | undefined>) => [...new Set(values.filter(Boolean))].join(",");
  return { ok: true, step: {
    requestId: input.requestId, sessionId: optionalString(body.sessionId), clientNodeId: optionalString(body.clientNodeId),
    ...shape, prompt, generationPrompt, elementIds: elements.ids, elementRevisions: elements.revisions, parentB64, operation,
    references: resolved.executionReferences, reportedReferenceCount: resolved.reportedReferenceCount,
    inputImageCount: resolved.inputImageCount,
    referenceMismatchCount: generateReferenceDiagnostics.filter((ref) => ref.warnings?.includes("mime_mismatch")).length,
    referenceDetectedMimes: distinct(generateReferenceDiagnostics.map((ref) => ref.detectedMime)),
    referenceDeclaredMimes: distinct(generateReferenceDiagnostics.map((ref) => ref.declaredMime)),
    referencePayload: summarizeReferencePayload(body.references),
    nai: shape.provider === "nai" ? readNaiOptions(body) : {}, kieRecovery: input.kieRecovery,
  } };
}
