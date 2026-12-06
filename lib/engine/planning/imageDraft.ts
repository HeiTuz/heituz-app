import { join } from "node:path";
import { isDerivedImageNodeType, type PlanInput, type ReuseCandidate, type ReusePolicy, type StepEstimate, type UnchangedNode } from "../../../shared/index.js";
import { inspectPublished } from "../../atomicPublish.js";
import { newNodeId } from "../../nodeStore.js";
import { MpwError, validFinalPrompt } from "../../mpw/service.js";
import { validMpwInput } from "../../mpw/references.js";
import type { NodeGenerateBody } from "../../nodeHelpers.js";
import { estimateStep } from "../estimate.js";
import { findSucceededByInputHash, lastSuccessOfNode } from "../ledger.js";
import { pinLane } from "../lanePin.js";
import { prepareNodeStep, type Rejection } from "../nodeStepPrepare.js";
import { computeRequestHash, hashStep } from "../plan.js";
import { imageParents } from "../runGraph.js";
import { STAND_IN_PNG_B64 } from "../standIn.js";
import { RequestBuildError, type ResolvedElement } from "../request/references.js";
import { finalImagePrompt } from "../request/imageBody.js";
import { staticPromptText } from "../request/promptChain.js";
import { enabledSelections, mpwStepKey, promptWishOf } from "./mpwDraft.js";
import { isPickNodeOf, verifiedPickOutput } from "./pickOutput.js";
import { copyKey, variantCountOf } from "./variants.js";
import { type Draft, type Scope } from "./scope.js";
import type { ImageRecipe } from "./types.js";

/**
 * An image node of the run as a step: the request it will send (built by the engine from the graph), what it reads
 * (parents, the prompt a step before it writes), and the verdict - run it, take an earlier result, or leave it alone.
 *
 * The rules, in the order they are applied to each node (dependency order, so every node is judged after the nodes it reads):
 *
 *  1. A node that reads something a step of this run is going to make (an image, or a prompt) has no input bytes yet. It
 *     is submitted too (its result will differ from any earlier one), and its hash is provisional: it is built from the
 *     producing step's hash, and replaced by the real one just before submission.
 *  2. Otherwise its input hash is final. In a dirty run an ancestor whose last success has this very hash, and is the
 *     result the node shows, is unchanged: it stays out of the steps.
 *  3. Otherwise, if reuse is on for this node (`if-same-input`: the default for steps before the target, off for the
 *     target unless the request asks) and a verified earlier result has this hash, the step takes it.
 *  4. Otherwise the step is submitted.
 */

export type ImageDraft =
  | { readonly kind: "draft"; readonly draft: Draft; readonly count: number }
  | { readonly kind: "unchanged"; readonly entry: UnchangedNode };

const PENDING_PROMPT_STAND_IN = "(prompt written by an earlier step of this run)";

export function planRejection(status: number, code: string, message: string, details?: Record<string, unknown>): Rejection {
  return { status, body: { error: { code, message, ...(details ? { details } : {}) } } };
}

export async function verifiedCandidate(scope: Pick<Scope, "ctx" | "db">, inputHash: string, resultNodeId?: string): Promise<ReuseCandidate | null> {
  const found = findSucceededByInputHash(scope.db, inputHash, resultNodeId) ?? (resultNodeId ? findSucceededByInputHash(scope.db, inputHash) : null);
  if (!found?.resultFilename || !found.resultSha256) return null;
  const published = await inspectPublished(join(scope.ctx.config.storage.generatedDir, found.resultFilename));
  if (published?.sha256 !== found.resultSha256) return null;
  return { attemptId: found.id, resultNodeId: found.outputNodeId, resultFilename: found.resultFilename, resultSha256: found.resultSha256 };
}

const isRefParentType = (type: string | undefined): boolean => type === "image.generate" || isDerivedImageNodeType(type);

const currentResultOf = (scope: Scope, nodeId: string): string | null => {
  // A pick node's result is its output only when the saved graph is consistent about it (pickOutput.ts).
  if (isPickNodeOf(scope.workflow, nodeId)) return verifiedPickOutput(scope.source, nodeId)?.stem ?? null;
  const value = scope.source.nodes.find((node) => node.id === nodeId)?.data?.serverNodeId;
  return typeof value === "string" && value ? value : null;
};

interface Rewritten {
  readonly body: Record<string, unknown>;
  readonly refSources: Map<string, string>;
}

/**
 * Points a node's parent images at the results of the steps that make them. The saved graph names the results its nodes
 * show; for a parent that is itself a step of this run the result is another one (the file the step is going to write, or
 * an earlier one it takes), so the plan decides. Parents that are not steps keep what the graph says.
 */
function rewriteImageParents(scope: Scope, body: Record<string, unknown>, nodeId: string): Rewritten {
  const { workflow } = scope;
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type] as const));
  const into = workflow.edges.filter((edge) => edge.to.node === nodeId && (edge.to.port === "source" || edge.to.port === "refs"));
  const refSources = new Map<string, string>();
  // A split node (layers, segment) or a pick node is not a step, but its picked file is a reference like a generation node's: its `serverNodeId` is
  // already in the extras the saved graph carries. Leaving it out of this list dropped it as soon as another parent was made by the run.
  const refs = into.filter((edge) => edge.to.port === "refs" && isRefParentType(types.get(edge.from.node))).sort((a, b) => a.index - b.index);
  if (!into.some((edge) => scope.produced.has(edge.from.node))) {
    // Provenance only: the list is built from the same edges, in the same order.
    const sent = Array.isArray(body.extraParentNodeIds) ? body.extraParentNodeIds as unknown[] : [];
    for (const edge of refs) {
      const id = currentResultOf(scope, edge.from.node);
      if (id && sent.includes(id)) refSources.set(id, edge.from.node);
    }
    return { body, refSources };
  }
  const next: Record<string, unknown> = { ...body };
  const source = into.find((edge) => edge.to.port === "source");
  if (source && scope.produced.has(source.from.node)) {
    next.parentNodeId = scope.produced.get(source.from.node);
    delete next.externalSrc;
  }
  const ids: string[] = [];
  for (const edge of refs) {
    const id = scope.produced.get(edge.from.node) ?? currentResultOf(scope, edge.from.node);
    if (id) { ids.push(id); refSources.set(id, edge.from.node); }
  }
  if (ids.length) next.extraParentNodeIds = ids;
  else delete next.extraParentNodeIds;
  return { body: next, refSources };
}

interface Classified {
  readonly kind: "run" | "reuse" | "unchanged";
  readonly candidate: ReuseCandidate | null;
  readonly unchanged: UnchangedNode | null;
}

async function classify(scope: Scope, nodeId: string, isTarget: boolean, dependent: boolean, inputHash: string, forceRun: boolean): Promise<Classified> {
  if (dependent || forceRun) return { kind: "run", candidate: null, unchanged: null };
  const { source } = scope;
  if (source.mode === "dirty" && !isTarget && source.sessionId) {
    const last = lastSuccessOfNode(scope.db, source.sessionId, nodeId);
    if (last && last.inputHash === inputHash && last.resultNodeId === currentResultOf(scope, nodeId)) {
      const published = await inspectPublished(join(scope.ctx.config.storage.generatedDir, last.resultFilename));
      if (published?.sha256 === last.resultSha256) {
        return { kind: "unchanged", candidate: null, unchanged: { nodeId, inputHash: last.inputHash, attemptId: last.attemptId,
          resultNodeId: last.resultNodeId, resultSha256: last.resultSha256 } };
      }
    }
  }
  const policy: ReusePolicy = isTarget ? scope.targetReuse : scope.upstreamReuse;
  const candidate = policy === "if-same-input" ? await verifiedCandidate(scope, inputHash, !isTarget ? currentResultOf(scope, nodeId) ?? undefined : undefined) : null;
  return { kind: candidate ? "reuse" : "run", candidate, unchanged: null };
}

/** The prompt of image `copy` of a node, as far as it can be known now. */
function promptOf(scope: Scope, nodeId: string, copy: number): { text: string | null; pending: string | undefined; from: string | null } {
  const entry = scope.chains.get(nodeId)!;
  const info = scope.consumers.get(nodeId)!;
  const outputSize = info.parts.outputSize;
  const enabled = enabledSelections(entry.selections);
  if (enabled.length > 0) {
    const key = mpwStepKey(scope, nodeId, enabled.length - 1, copy);
    const out = scope.textOut.get(key)!;
    if (out.pending !== undefined) return { text: null, pending: out.pending, from: key };
    return { text: finalImagePrompt(validFinalPrompt(out.text), outputSize), pending: undefined, from: null };
  }
  if (entry.chain) {
    try {
      return { text: finalImagePrompt(validMpwInput(staticPromptText(entry.chain.text), []), outputSize), pending: undefined, from: null };
    } catch (error) {
      if (error instanceof MpwError) throw new RequestBuildError(400, error.code, error.message, nodeId);
      throw error;
    }
  }
  const own = typeof info.node.params.prompt === "string" ? info.node.params.prompt : "";
  return { text: finalImagePrompt(own, outputSize), pending: undefined, from: null };
}

/**
 * A node before the target that has nothing to generate (no prompt, nothing connected to its prompt) but already shows an
 * image is an input like any other: it is read, not run.
 */
export function isInputOnly(scope: Pick<Scope, "source" | "chains">, nodeId: string): boolean {
  if (scope.source.targets.includes(nodeId)) return false;
  const node = scope.source.workflow.nodes.find((candidate) => candidate.id === nodeId);
  const data = scope.source.nodes.find((candidate) => candidate.id === nodeId)?.data;
  const prompt = typeof node?.params.prompt === "string" ? node.params.prompt : "";
  return scope.chains.get(nodeId)?.chain === null && !prompt.trim() && Boolean(data?.serverNodeId || data?.imageUrl);
}

/**
 * The images the node asks for (\`n\`), or why the plan refuses the request. The graph's `n` is read and judged first, as
 * always; only then does a submission's `count` for the target take its place, and never above that `n` - "run the failed
 * cells again" asks for fewer images of the same node than the graph holds, never more.
 */
export function countOf(scope: Scope, nodeId: string, isTarget: boolean): number | Rejection {
  try {
    const count = variantCountOf(scope.consumers.get(nodeId)!.node.params.n, scope.ctx.config.limits.maxGeneratedImages, nodeId);
    if (count > 1 && !isTarget) return planRejection(422, "NODE_COUNT_TARGET_ONLY", "n은 실행 대상 노드에만 쓸 수 있습니다.", { nodeId });
    const target = scope.targetCount;
    if (target === undefined || !isTarget) return count;
    if (target > count) return planRejection(422, "NODE_COUNT_INVALID", "다시 만들 장수는 노드 장수(n) 이하여야 합니다.", { nodeId });
    if (scope.targetSlots?.some((slot) => slot >= count)) return planRejection(422, "NODE_COUNT_INVALID", "다시 만들 칸은 노드 장수(n) 안에 있어야 합니다.", { nodeId });
    return target;
  } catch (error) {
    if (error instanceof RequestBuildError) return planRejection(error.status, error.code, error.message, { nodeId });
    throw error;
  }
}

/**
 * The `refs` inputs with the provenance of the photos that were shrunk to fit the reference limit: an input whose sha256 is
 * the result of a shrink says which stored photo it came from. The hashes are already computed and are not changed here.
 */
function withShrunkFrom(inputs: readonly PlanInput[], elements: readonly ResolvedElement[]): readonly PlanInput[] {
  const from = new Map(elements.flatMap((element) => element.shrunk ?? []).map((entry) => [entry.to, entry.from] as const));
  if (from.size === 0) return inputs;
  return inputs.map((input) => {
    const source = input.port === "refs" && input.sha256 ? from.get(input.sha256) : undefined;
    return source === undefined ? input : { ...input, shrunkFrom: source };
  });
}

function imagePlanBody(scope: Scope, nodeId: string, prompt: string | null, directed: boolean) {
  const parts = scope.consumers.get(nodeId)!.parts;
  const rewritten = rewriteImageParents(scope, parts.bodyFor(prompt ?? PENDING_PROMPT_STAND_IN, directed) as unknown as Record<string, unknown>, nodeId);
  const planBody = { ...rewritten.body, requestId: `${scope.requestId}:plan`, sessionId: scope.source.sessionId ?? undefined, clientNodeId: nodeId, async: true } as NodeGenerateBody;
  return { rewritten, planBody };
}

/**
 * The step of an image node. With `copy`, one image of a node whose images each have a prompt of their own (a varying writer,
 * U3c): it is drafted alone, keyed like a copy, and only the first image is the result the node's dependents read.
 */
export async function draftImageStep(scope: Scope, nodeId: string, copy?: number): Promise<ImageDraft | { readonly rejection: Rejection }> {
  const { ctx, source } = scope;
  const isTarget = source.targets.includes(nodeId);
  const info = scope.consumers.get(nodeId)!;
  const entry = scope.chains.get(nodeId)!;
  const count = countOf(scope, nodeId, isTarget);
  if (typeof count !== "number") return { rejection: count };
  let prompt: ReturnType<typeof promptOf>;
  try {
    prompt = promptOf(scope, nodeId, copy ?? 1);
  } catch (error) {
    if (error instanceof RequestBuildError) return { rejection: planRejection(error.status, error.code, error.message, { nodeId }) };
    throw error;
  }
  const directed = enabledSelections(entry.selections).length > 0;
  let rewritten: Rewritten;
  let planBody: NodeGenerateBody;
  try {
    ({ rewritten, planBody } = imagePlanBody(scope, nodeId, prompt.text, directed));
  } catch (error) {
    if (error instanceof RequestBuildError) return { rejection: planRejection(error.status, error.code, error.message, { nodeId }) };
    throw error;
  }
  const stagedParents = new Map([...scope.pending.keys()].map((id) => [id, STAND_IN_PNG_B64] as const));
  const prepared = await prepareNodeStep(ctx, planBody, { requestId: planBody.requestId!, stagedParents, verifiedParents: info.verifiedParents });
  if (prepared.ok === false) return { rejection: { status: prepared.rejection.status, body: { ...prepared.rejection.body, nodeId } } };
  const step = prepared.step;
  const dependent = prompt.pending !== undefined || [step.parentNodeId, ...step.extraParentNodeIds].some((id) => id !== null && scope.pending.has(id));
  const hashes = hashStep(step, nodeId, scope.workflow, { pending: scope.pending, refSources: rewritten.refSources, promptPending: prompt.pending });
  const inputs = withShrunkFrom(hashes.inputs, info.elements);
  const verdict = await classify(scope, nodeId, isTarget, dependent, hashes.inputHash, count > 1);
  if (verdict.kind === "unchanged") return { kind: "unchanged", entry: verdict.unchanged! };
  const lane = pinLane(ctx, { provider: step.provider, model: step.model, imageToolModel: step.imageToolModel });
  const outputNodeId = verdict.kind === "run" ? newNodeId() : null;
  if (outputNodeId) scope.pending.set(outputNodeId, hashes.inputHash);
  if ((copy ?? 1) === 1) scope.produced.set(nodeId, outputNodeId ?? verdict.candidate!.resultNodeId);
  const estimate: StepEstimate = estimateStep(ctx, lane, { model: step.model, size: step.size, quality: step.quality, inputImages: step.inputImageCount, promptChars: step.generationPrompt.length });
  const mpwSnapshot = entry.selections.map((selection) => ({ enabled: selection.enabled, engine: selection.engine, model: selection.model }));
  const promptWish = promptWishOf(scope, nodeId);
  const pendingParent = [step.parentNodeId, ...step.extraParentNodeIds].some((id) => id !== null && scope.pending.has(id));
  // The wish is known now unless an image it reads is made by a step of this run.
  const intentHash = pendingParent ? null : promptWish === null ? hashes.inputHash
    : hashStep(step, nodeId, scope.workflow, { pending: scope.pending, refSources: rewritten.refSources, promptPending: promptWish }).inputHash;
  const recipe: ImageRecipe = { parts: info.parts, body: planBody, promptFrom: prompt.from, staticPrompt: prompt.text, directed, mpw: mpwSnapshot,
    prepared: step, verifiedParents: info.verifiedParents, refSources: rewritten.refSources, promptWish };
  const parents = [...imageParents(scope.workflow, nodeId).filter((parent) => scope.stepKeys.has(parent)), ...(prompt.from ? [prompt.from] : [])];
  return { kind: "draft", count: copy === undefined ? count : 1, draft: { key: copyKey(nodeId, copy ?? 1), kind: "image", nodeId, disposition: verdict.kind, params: hashes.params, inputs, inputHash: hashes.inputHash,
    requestHash: computeRequestHash(hashes.params, hashes.inputs, lane), intentHash, lane, estimate, candidate: verdict.candidate,
    policy: isTarget ? scope.targetReuse : scope.upstreamReuse, dependent, outputNodeId, parents, image: recipe } };
}
