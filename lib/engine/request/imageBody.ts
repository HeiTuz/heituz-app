import { createHash } from "node:crypto";
import { isDerivedImageNodeType, isPickNodeType, type RunSettings } from "../../../shared/index.js";
import type { Workflow, WorkflowNode } from "../../../shared/index.js";
import { withRequestedSize } from "../../sizeNudge.js";
import { getProviderSurfaceSupport } from "../../providers/derive.js";
import { laneMaxReferences, modelMaxReferences } from "../../modelCapabilities.js";
import type { NodeGenerateBody } from "../../nodeHelpers.js";
import type { RuntimeContext } from "../../runtimeContext.js";

import { selectImageOptions, type ImageOptionValues } from "./options.js";
import { RequestBuildError, type ResolvedElement } from "./references.js";
import { LEGACY_KIE_SEEDREAM_MODEL } from "../../../shared/workflow/legacyKieSeedream.js";

/**
 * The generation request of one image node, from what the saved graph says about it and the panel the user was looking
 * at: the node's own provider, model and size win, then the node's draft options, then the panel. It is the node
 * canvas's `buildNodeRequest` on the server, step by step, so a run asks a provider for the same thing it always did.
 *
 * Two things are left open because they are not known until the prompt steps before the node have run: the prompt
 * (`bodyFor` takes it) and, with it, the snapshot.
 */

export interface NodeRunSnapshot {
  readonly schema: "imggen2.node-run/1";
  /** The request without image bytes (the prompt after MPW, the options, the parents). */
  readonly request: Record<string, unknown>;
  /** sha256 of each reference (the base64 text it travels as), in order. */
  readonly referenceDigests: readonly string[];
  readonly mpw: ReadonlyArray<{ readonly enabled: boolean; readonly engine: string; readonly model: string }>;
}

export interface ImageRequestParts {
  readonly nodeId: string;
  readonly provider: string;
  readonly model: string | undefined;
  readonly size: string | undefined;
  /** The size the prompt is told to deliver (the GPT OAuth lane treats `size` as a hint); undefined for the other lanes. */
  readonly outputSize: string | undefined;
  readonly references: readonly string[];
  readonly elements: readonly ResolvedElement[];
  /** The request without its prompt. */
  readonly base: Readonly<Record<string, unknown>>;
  /** `directed`: a prompt step wrote the prompt, so the provider is told to use it as it is (mode `direct`). */
  bodyFor(prompt: string, directed: boolean): NodeGenerateBody;
  snapshotFor(prompt: string, mpw: NodeRunSnapshot["mpw"]): NodeRunSnapshot;
}

export interface ImageRequestInput {
  readonly ctx: RuntimeContext;
  readonly workflow: Workflow;
  readonly node: WorkflowNode;
  /** The session's data of the node (parent results). Empty for a template instance. */
  readonly sessionData: Readonly<Record<string, unknown>>;
  /** The node an image edge leads from, with its current result's file, by node id (null: the node has none). */
  readonly resultFileOf: (nodeId: string) => string | null;
  readonly settings: RunSettings;
  readonly sessionId: string | null;
  readonly sizeOverride?: string | undefined;
  readonly parentOverride?: string | null | undefined;
  readonly references: readonly string[];
  readonly elements: readonly ResolvedElement[];
  /** The node is going to read an image an earlier step of the run makes. */
  readonly parentFromRun: boolean;
}

const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);

/** `/generated/<name>` of a stored result, as a file name; null for anything else (never an arbitrary URL). */
export function generatedSourceFilename(imageUrl: unknown): string | null {
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("/generated/")) return null;
  try {
    const filename = decodeURIComponent(imageUrl.slice("/generated/".length));
    if (!filename || /[\\\0?#]/.test(filename) || filename.split("/").some((part) => !part || part === "." || part === "..")) return null;
    return /\.(png|jpe?g|webp)$/i.test(filename) ? filename : null;
  } catch {
    return null;
  }
}

function panelOptions(settings: RunSettings): ImageOptionValues {
  return { quality: settings.quality, size: settings.size, format: settings.format, moderation: settings.moderation,
    imageToolModel: settings.imageToolModel ?? undefined, reasoningEffort: settings.reasoningEffort, webSearchEnabled: settings.webSearchEnabled };
}

const naiV5Models = new Set(["nai-diffusion-5-full", "nai-diffusion-5-curated"]);

/** The NovelAI fields a request carries: the overrides the user set (never the resolved options), only on that lane. */
function naiFields(settings: RunSettings, provider: string, model: string | undefined): Record<string, unknown> {
  if (provider !== "nai" || !settings.nai) return {};
  const { negativePrompt: rawNegative, ...overrides } = settings.nai as Record<string, unknown>;
  const fields: Record<string, unknown> = { ...overrides };
  if (!naiV5Models.has(model ?? "")) { delete fields.straightAlpha; delete fields.qualityPresetId; }
  if (fields.seed === null) delete fields.seed;
  const negative = typeof rawNegative === "string" ? rawNegative.trim() : "";
  return { ...fields, ...(negative ? { negativePrompt: negative } : {}) };
}

function referenceLimit(ctx: RuntimeContext, provider: string, model: string | undefined): number {
  const server = ctx.config.limits.maxRefCount;
  // fal serves the node surface only, so the classic surface's answer below would say "no references"; each fal model has its
  // own limit (Grok 2.0 5, Seedream 10, Flare and the Nano Bananas 14, Sunburst 16), the one admission holds it to.
  if (provider === "fal") return modelMaxReferences({ provider, model, hasSource: false, maxRefCount: server }) ?? server;
  if (getProviderSurfaceSupport(provider, "generate")?.references === false) return 0;
  // The same figure admission and the capability list use: the smaller of the app's cap and the lane's own limit (GPT 16, Grok 5, ...),
  // so a cap raised past what the GPT lane takes is not carried here only to be refused at admission.
  return laneMaxReferences(provider, false, server) ?? server;
}

function mergeReferences(own: readonly string[], fromElements: readonly string[], limit: number, strict: boolean, nodeId: string): string[] {
  const merged: string[] = [];
  for (const ref of [...own, ...fromElements]) {
    if (!merged.includes(ref)) merged.push(ref);
    if (!strict && merged.length >= limit) break;
  }
  if (strict && merged.length > limit) {
    throw new RequestBuildError(400, "ELEMENT_REFERENCE_LIMIT_EXCEEDED",
      "참조 이미지 " + merged.length + "장이 모델 상한 " + limit + "장을 넘습니다.", nodeId);
  }
  return merged;
}

export function imageRequestParts(input: ImageRequestInput): ImageRequestParts {
  const { ctx, node, settings, sessionData } = input;
  const params = node.params;
  const provider = nonEmpty(params.provider) ?? settings.provider ?? "oauth";
  const model = nonEmpty(params.model) ?? settings.model;
  const size = input.sizeOverride ?? nonEmpty(params.size) ?? settings.size ?? "1024x1024";
  // A workflow that did not come through the canvas reader (a file, a CLI or MCP call) can still name the retired KIE model; it is refused outright, because the
  // lane would otherwise read an unknown model as its default and charge for a different one (shared/workflow/legacyKieSeedream.ts moves a canvas graph).
  if (provider === "kie" && model === LEGACY_KIE_SEEDREAM_MODEL) {
    throw new RequestBuildError(400, "KIE_MODEL_MOVED", "Seedream 5.5는 fal 레인으로 옮겼습니다. 노드의 레인을 fal로, 모델을 Seedream 5.5로 바꿔 주세요.", node.id);
  }
  const draft = record(params.workflowDraft);
  const draftOptions = record(draft?.requestOptions) as ImageOptionValues | undefined;
  const options = selectImageOptions(provider, model, { ...(draftOptions ?? panelOptions(settings)), size });
  const outputSize = provider === "oauth" ? options.size : undefined;
  // The request filter drops a size the model's table does not take, and the node step then reads the missing size as 1024x1024 (1:1, 1K).
  // A KIE size is the user's own choice, so it is refused here instead of being swapped for another ratio and tier after the charge. `kie-seedream:` is
  // spelled by nodes saved while Seedream 5.5 ran on KIE; no KIE table reads it now, and a node that inherits its model can still carry one.
  if (provider === "kie" && options.size === undefined && /^kie(?:-sunburst|-seedream)?:/.test(size)) {
    throw new RequestBuildError(400, "KIE_SIZE_INVALID", "선택한 크기를 이 모델에서 쓸 수 없습니다. 노드의 비율과 해상도를 다시 골라 주세요.", node.id);
  }

  const elementRefs = input.elements.flatMap((element) => element.images);
  const assetElements = input.elements.filter((element) => !element.direct);
  const references = mergeReferences(input.references, elementRefs, referenceLimit(ctx, provider, options.model),
    // fal 레인(KIE 크레딧)은 상한을 넘는 참조를 조용히 자르지 않고 거절한다: 잘린 채 청구되면 사용자가 모른다.
    provider === "fal" || input.elements.some((element) => element.direct), node.id);

  const stored = nonEmpty(sessionData.parentServerNodeId) ?? null;
  const parent = input.parentOverride !== undefined ? input.parentOverride : stored;
  const extraRaw = Array.isArray(sessionData.extraParentServerNodeIds) ? sessionData.extraParentServerNodeIds : [];
  const extraParents = extraRaw.filter((id): id is string => typeof id === "string" && Boolean(id) && id !== parent);
  const imageEdges = input.workflow.edges.filter((edge) => edge.to.node === node.id && (edge.to.port === "source" || edge.to.port === "refs"));
  const sources = imageEdges.filter((edge) => edge.to.port === "source" &&
    input.workflow.nodes.find((candidate) => candidate.id === edge.from.node)?.type !== "element.reference");
  const onlySource = !parent && sources.length === 1 ? sources[0]! : null;
  const externalSrc = onlySource ? generatedSourceFilename(input.resultFileOf(onlySource.from.node)) : null;
  if (sources.length > 0 && !parent && !externalSrc && !input.parentFromRun) {
    throw new RequestBuildError(400, "NODE_PARENT_IMAGE_REQUIRED", "연결된 원본 이미지가 아직 없습니다.", node.id);
  }
  // A split node (layers, segment) or a pick node is no step of a run, so nothing makes its image before the node reads it. A reference from
  // one that shows no result would be left out of the request without a word (the saved graph carries no id for it), and the generation
  // billed without it; it is refused instead, whatever parent the app named. Only these types are asked: the other parents keep what the
  // graph says. For a pick node `resultFileOf` answers only when its saved output is the one the shared judgement gives (planning/pickOutput.ts).
  const unrun = imageEdges.find((edge) => isDerivedImageNodeType(input.workflow.nodes.find((candidate) => candidate.id === edge.from.node)?.type)
    && !input.resultFileOf(edge.from.node));
  if (unrun) {
    const pick = isPickNodeType(input.workflow.nodes.find((candidate) => candidate.id === unrun.from.node)?.type);
    throw new RequestBuildError(400, "NODE_PARENT_IMAGE_REQUIRED", pick
      ? "연결된 선택 노드에 쓸 수 있는 이미지가 없습니다. 선택 노드에서 결과를 다시 고르세요."
      : "연결된 분해 노드에 결과가 아직 없습니다. 분해 노드를 먼저 실행하세요.", node.id);
  }

  // The parent the request names (the app's own derivation, or the one the saved graph holds) must be the file the derived node hands on.
  // For a split or pick node the planner reads that file twice: by the node's saved output, and by the parent's stem. Two files would send
  // one and report the other, so a parent that is not the saved output's stem is refused here, before anything is spent. A parent this
  // run makes (`parentFromRun`) is never a derived node's output, so it is not asked.
  const sourceEdge = sources.length === 1 ? sources[0]! : null;
  const sourceNode = sourceEdge ? input.workflow.nodes.find((candidate) => candidate.id === sourceEdge.from.node) : undefined;
  if (sourceEdge && parent && sourceNode && isDerivedImageNodeType(sourceNode.type)) {
    const output = generatedSourceFilename(input.resultFileOf(sourceEdge.from.node));
    if (output === null || output.replace(/\.[^.]+$/, "") !== parent) {
      throw new RequestBuildError(400, "NODE_PARENT_MISMATCH", isPickNodeType(sourceNode.type)
        ? "연결된 선택 노드의 결과가 요청이 가리키는 원본과 다릅니다. 선택 노드에서 결과를 다시 고르세요."
        : "연결된 분해 노드의 결과가 요청이 가리키는 원본과 다릅니다. 분해 노드의 결과를 다시 고르세요.", node.id);
    }
  }

  const elementNotes = input.elements.filter((element) => element.notes).map((element) => `${element.name}: ${element.notes}`);
  const base: Record<string, unknown> = {
    parentNodeId: parent,
    ...(externalSrc ? { externalSrc } : {}),
    ...(extraParents.length ? { extraParentNodeIds: extraParents } : {}),
    ...options,
    ...(settings.storyboard ? { storyboard: true } : {}),
    sessionId: input.sessionId,
    clientNodeId: node.id,
    contextMode: "parent-plus-refs",
    searchMode: options.webSearchEnabled ? "on" : "off",
    ...naiFields(settings, provider, model),
    ...(references.length ? { references } : {}),
    ...(assetElements.length ? { elementIds: assetElements.map((element) => element.id),
      elementRevisions: Object.fromEntries(assetElements.map((element) => [element.id, element.revision])), elementNotes } : {}),
  };
  const draftMode = draft?.promptMode === "direct" || draft?.promptMode === "auto" ? draft.promptMode : undefined;
  const withMode = (prompt: string, directed: boolean): NodeGenerateBody =>
    ({ ...base, prompt, ...(draft || directed ? { mode: directed ? "direct" : draftMode } : {}) }) as NodeGenerateBody;
  return {
    nodeId: node.id, provider, model: options.model, size: options.size, outputSize, references, elements: input.elements, base,
    bodyFor: withMode,
    snapshotFor: (prompt, mpw) => {
      const directed = mpw.some((entry) => entry.enabled);
      const { references: refs, ...request } = withMode(prompt, directed) as unknown as Record<string, unknown> & { references?: string[] };
      return { schema: "imggen2.node-run/1", request: JSON.parse(JSON.stringify(request)) as Record<string, unknown>,
        referenceDigests: (refs ?? []).map((ref) => createHash("sha256").update(ref).digest("hex")), mpw };
    },
  };
}

/** The prompt an image node sends, once the text is known: the chain's text with the requested size stated. */
export function finalImagePrompt(text: string, outputSize: string | undefined): string {
  return withRequestedSize(text, outputSize);
}
