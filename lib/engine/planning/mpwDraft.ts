import { feedCount, variationPlace, type PlanInput } from "../../../shared/index.js";
import { newNodeId } from "../../nodeStore.js";
import { loadParentNodeB64 } from "../../nodeHelpers.js";
import { MpwError } from "../../mpw/service.js";
import { validateMpwReferences, validMpwInput, type MpwReference } from "../../mpw/references.js";
import { withRequestedSize } from "../../sizeNudge.js";
import { lastSuccessOfNode, listSucceededTextsByInputHash } from "../ledger.js";
import { finalImagePrompt } from "../request/imageBody.js";
import { hashCanonical, sha256Base64, sha256Text } from "../hash.js";
import { activeMpwSource } from "../../mpw/active.js";
import { mpwSpreadOf, type MpwVariation } from "../../mpw/target.js";
import { mpwTargetFor } from "../../mpw/targetResolve.js";
import { MPW_ESTIMATE, computeMpwInputHash, computeMpwRequestHash, mpwStepParams, pinMpwLane, resolveMpwModel } from "../mpw/spec.js";
import { staticPromptText, type MpwSelection } from "../request/promptChain.js";
import { RequestBuildError, resolveElements, toDataUrl } from "../request/references.js";
import { STAND_IN_PNG_B64 } from "../standIn.js";
import { imageParents } from "../runGraph.js";
import { explicitRefParents, mpwRefEdges } from "../mpwRefEdges.js";
import { isPickNodeOf, verifiedPickOutput } from "./pickOutput.js";
import { mpwKey, type Draft, type Scope } from "./scope.js";
import { copyKey } from "./variants.js";
import type { MpwReferenceRecipe, MpwRecipe } from "./types.js";

/**
 * A prompt step of an image node's chain: the text it starts from, the images it is shown, who writes it, and - from
 * those - its hashes. A step whose inputs are all known now takes an earlier success of the same hash instead of asking
 * again; one that reads something a step of this run is going to make is provisional until that step is done.
 */

/** The enabled prompt steps of an image node, in the order the text travels. */
export function enabledSelections(selections: readonly MpwSelection[]): MpwSelection[] {
  return selections.filter((selection) => selection.enabled);
}

/**
 * The prompt's part of the wish: what the prompt steps of the chain are asked for (the text they start from, which engines
 * and models, the size they are told to deliver, the MPW version), and nothing of what they answer. Null when no step writes the prompt.
 */
export function promptWishOf(scope: Scope, imageNodeId: string): string | null {
  const enabled = enabledSelections(scope.chains.get(imageNodeId)!.selections);
  if (enabled.length === 0) return null;
  return hashCanonical({ text: sha256Text(chainStartText(scope, imageNodeId)), outputSize: scope.consumers.get(imageNodeId)!.parts.outputSize ?? null,
    mpw: enabled.map((selection) => ({ engine: selection.engine, model: resolveMpwModel(scope.ctx, selection.engine, selection.model) })), version: activeMpwSource().pin.version });
}

/** The text the chain starts from: the text node's, as the node canvas composes it. */
export function chainStartText(scope: Scope, imageNodeId: string): string {
  return staticPromptText(scope.chains.get(imageNodeId)!.chain!.text);
}

function toMpwError(error: unknown, nodeId: string): never {
  if (error instanceof MpwError) throw new RequestBuildError(error.code === "MPW_ASSET_UNAVAILABLE" ? 503 : 400, error.code, error.message, nodeId);
  throw error;
}

/** What a prompt writer is shown when nothing is wired into its `refs`: the image node's own references, its parent images, then the elements it reads. */
function consumerRecipes(scope: Scope, imageNodeId: string): MpwReferenceRecipe[] {
  const info = scope.consumers.get(imageNodeId)!;
  const recipes: MpwReferenceRecipe[] = info.ownReferences.map((b64, index) => ({ role: "reference", name: `Reference ${index + 1}`, notes: undefined, b64, resultNodeId: null }));
  for (const edge of scope.workflow.edges) {
    if (edge.to.node !== imageNodeId || (edge.to.port !== "source" && edge.to.port !== "refs")) continue;
    const parent = scope.workflow.nodes.find((node) => node.id === edge.from.node);
    if (!parent || parent.type === "element.reference") continue;
    const resultNodeId = scope.produced.get(parent.id) ?? currentResultNode(scope, parent.id);
    if (!resultNodeId) throw new RequestBuildError(400, "MPW_INVALID_REFERENCE", "연결된 원본 이미지를 확인할 수 없습니다. 생성은 중단했습니다.", imageNodeId);
    recipes.push({ role: "parent-image", name: `Parent image ${recipes.length + 1}`, notes: undefined, b64: null, resultNodeId, parentNode: parent.id });
  }
  for (const element of info.elements) {
    for (const b64 of element.images) recipes.push({ role: "element-reference", name: element.name, notes: element.notes ?? undefined, b64, resultNodeId: null });
  }
  return recipes;
}

/** What a prompt writer is shown when images are wired into its `refs`: exactly those, in port order. */
async function explicitRecipes(scope: Scope, imageNodeId: string, mpwNodeId: string): Promise<MpwReferenceRecipe[]> {
  const recipes: MpwReferenceRecipe[] = [];
  for (const edge of mpwRefEdges(scope.workflow, mpwNodeId)) {
    const parent = scope.workflow.nodes.find((node) => node.id === edge.from.node);
    if (!parent) continue;
    if (parent.type === "element.reference") {
      const elementId = typeof parent.params.elementId === "string" && parent.params.elementId ? parent.params.elementId : null;
      const name = (typeof parent.params.elementName === "string" && parent.params.elementName) || elementId || "element";
      const [element] = await resolveElements(scope.ctx, [{ nodeId: parent.id, elementId, name, missing: parent.params.missing === true,
        ...(parent.params.referencePaths !== undefined ? { referencePaths: parent.params.referencePaths } : {}) }], imageNodeId);
      for (const b64 of element?.images ?? []) recipes.push({ role: "element-reference", name: element!.name, notes: element!.notes ?? undefined, b64, resultNodeId: null });
      continue;
    }
    const resultNodeId = scope.produced.get(parent.id) ?? currentResultNode(scope, parent.id);
    if (!resultNodeId) throw new RequestBuildError(400, "MPW_INVALID_REFERENCE", "연결된 원본 이미지를 확인할 수 없습니다. 생성은 중단했습니다.", imageNodeId);
    recipes.push({ role: "parent-image", name: `Parent image ${recipes.length + 1}`, notes: undefined, b64: null, resultNodeId, parentNode: parent.id });
  }
  return recipes;
}

/** The images the prompt step of `mpwNodeId` is shown, for the image node it writes the prompt of. */
async function referencesOf(scope: Scope, imageNodeId: string, mpwNodeId: string): Promise<{ recipes: MpwReferenceRecipe[]; dataUrls: MpwReference[] }> {
  const recipes = mpwRefEdges(scope.workflow, mpwNodeId).length > 0
    ? await explicitRecipes(scope, imageNodeId, mpwNodeId)
    : consumerRecipes(scope, imageNodeId);
  const dataUrls: MpwReference[] = [];
  for (const [index, recipe] of recipes.entries()) {
    const derived = recipe.parentNode ? await scope.readDerivedOutput(recipe.parentNode, imageNodeId) : null;
    if (derived) recipes[index] = { ...recipe, b64: derived.b64 };
    const b64 = recipes[index]!.b64 ?? (scope.pending.has(recipe.resultNodeId!) ? STAND_IN_PNG_B64 : await loadParentNodeB64(scope.ctx, recipe.resultNodeId!));
    dataUrls.push({ dataUrl: toDataUrl(b64), role: recipe.role, ...(recipe.name ? { name: recipe.name } : {}), ...(recipe.notes ? { notes: recipe.notes } : {}) });
  }
  try {
    validateMpwReferences(dataUrls);
  } catch (error) {
    toMpwError(error, imageNodeId);
  }
  return { recipes, dataUrls };
}

function currentResultNode(scope: Scope, nodeId: string): string | null {
  // A pick node's result is its output only when the saved graph is consistent about it (pickOutput.ts).
  if (isPickNodeOf(scope.workflow, nodeId)) return verifiedPickOutput(scope.source, nodeId)?.stem ?? null;
  const value = scope.source.nodes.find((node) => node.id === nodeId)?.data?.serverNodeId;
  return typeof value === "string" && value ? value : null;
}

/**
 * Where image `copy` of this image node stands among every image the prompt writer's batch makes (the image nodes it feeds
 * directly, in graph order, each counted with its `n`), with the writer's own spread. The whole graph is read, not this run's
 * scope: a run plans one target, so running one image node or all of them must give each the same place (and the same hashes).
 */
/** The image of the node that copy `copy` of this run makes: the place it has in the node's batch (1-based). */
function imageNumberOf(scope: Scope, imageNodeId: string, copy: number): number {
  const slot = scope.source.targets.includes(imageNodeId) ? scope.targetSlots?.[copy - 1] : undefined;
  return slot === undefined ? copy : slot + 1;
}

function variationOf(scope: Scope, mpwNodeId: string, imageNodeId: string, copy: number): MpwVariation | undefined {
  const { workflow } = scope;
  const spread = mpwSpreadOf(workflow.nodes.find((node) => node.id === mpwNodeId)?.params.mpwVariation);
  if (!spread) return undefined;
  const fed = (node: { id: string; type: string }) => node.type === "image.generate"
    && workflow.edges.some((edge) => edge.from.node === mpwNodeId && edge.to.node === node.id && edge.to.port === "prompt");
  const feeds = workflow.nodes.filter(fed).map((node) => ({ id: node.id, count: feedCount(node.params.n) }));
  const place = variationPlace(feeds, imageNodeId, imageNumberOf(scope, imageNodeId, copy));
  return place ? { ...place, spread } : undefined;
}

/**
 * The first step of the image node's chain whose writer varies its batch, or -1. From there on every image the node makes
 * has a prompt of its own, so those steps are planned once per image; the steps before it write the same text for all.
 */
export function varyingPosition(scope: Scope, imageNodeId: string): number {
  const enabled = enabledSelections(scope.chains.get(imageNodeId)!.selections);
  return enabled.findIndex((selection) => variationOf(scope, selection.node.id, imageNodeId, 1) !== undefined);
}

/** The key of the prompt step at `position` of the image node's chain, for image `copy` of the node. */
export function mpwStepKey(scope: Scope, imageNodeId: string, position: number, copy: number): string {
  const key = mpwKey(enabledSelections(scope.chains.get(imageNodeId)!.selections)[position]!.node.id, imageNodeId);
  const from = varyingPosition(scope, imageNodeId);
  return from >= 0 && position >= from ? copyKey(key, copy) : key;
}

export async function draftMpwStep(scope: Scope, imageNodeId: string, position: number, copy = 1): Promise<Draft> {
  const entry = scope.chains.get(imageNodeId)!;
  const info = scope.consumers.get(imageNodeId)!;
  const enabled = enabledSelections(entry.selections);
  const selection = enabled[position]!;
  const key = mpwStepKey(scope, imageNodeId, position, copy);
  const outputSize = info.parts.outputSize;
  const engine = selection.engine;
  const model = resolveMpwModel(scope.ctx, engine, selection.model);
  const references = await referencesOf(scope, imageNodeId, selection.node.id);
  const target = info.parts.model ? mpwTargetFor(info.parts.provider, info.parts.model) : undefined;
  const variation = variationOf(scope, selection.node.id, imageNodeId, copy);

  // The text this step starts from: the chain's text, or what the step before it writes.
  const previous = position > 0 ? mpwStepKey(scope, imageNodeId, position - 1, copy) : null;
  const previousOut = previous ? scope.textOut.get(previous) : undefined;
  let staticInput: string | null = null;
  let inputPending: string | undefined;
  if (previousOut?.pending !== undefined) inputPending = previousOut.pending;
  else if (previousOut) staticInput = previousOut.text;
  else {
    try {
      staticInput = validMpwInput(chainStartText(scope, imageNodeId), references.dataUrls);
    } catch (error) {
      toMpwError(error, imageNodeId);
    }
  }
  const sent = staticInput === null ? null : withRequestedSize(staticInput, outputSize);
  if (sent !== null && staticInput !== null) {
    try { validMpwInput(sent, references.dataUrls); } catch (error) { toMpwError(error, imageNodeId); }
  }

  const refInputs: PlanInput[] = [];
  let dependent = inputPending !== undefined;
  references.recipes.forEach((recipe, index) => {
    const pendingFrom = recipe.resultNodeId ? scope.pending.get(recipe.resultNodeId) : undefined;
    if (pendingFrom !== undefined) dependent = true;
    const sourceNode = recipe.parentNode ?? null;
    refInputs.push(pendingFrom !== undefined
      ? { port: "refs", index, type: "image", sha256: null, pendingFrom, fromNode: sourceNode, fromPort: "image" }
      : { port: "refs", index, type: "image", sha256: sha256Base64(recipe.b64 ?? dataOf(references, index)), fromNode: sourceNode, fromPort: sourceNode ? "image" : null });
  });
  const promptFromNode = previous ? enabled[position - 1]!.node.id : entry.chain!.text.id;
  const promptInput: PlanInput = inputPending !== undefined
    ? { port: "prompt", index: 0, type: "text", sha256: null, pendingFrom: inputPending, fromNode: promptFromNode, fromPort: "text" }
    : { port: "prompt", index: 0, type: "text", sha256: sha256Text(sent!), fromNode: promptFromNode, fromPort: "text" };
  const inputs = [promptInput, ...refInputs];
  const params = mpwStepParams({ engine, model, outputSize, references: references.recipes, target, variation });
  const inputHash = computeMpwInputHash(params, inputs);
  const lane = pinMpwLane(engine, model);
  const requestHash = computeMpwRequestHash(params, inputs, lane);
  const policy = scope.upstreamReuse;
  const found = !dependent && policy === "if-same-input" ? textTaken(scope, imageNodeId, inputHash, outputSize) : null;
  const candidate = found?.resultText ? { attemptId: found.id, resultNodeId: found.outputNodeId, resultFilename: "", resultSha256: sha256Text(found.resultText) } : null;

  scope.textOut.set(key, candidate && found ? { text: found.resultText! } : { pending: inputHash });
  const parents = [...(previous && scope.stepKeys.has(previous) ? [previous] : []),
    ...(explicitRefParents(scope.workflow, selection.node.id) ?? imageParents(scope.workflow, imageNodeId)).filter((parent) => scope.stepKeys.has(parent))];
  const recipe: MpwRecipe = { engine, model, outputSize, consumer: imageNodeId, inputFrom: previous, staticInput: previous ? null : staticInput, references: references.recipes, target, variation };
  return { key, kind: "mpw", nodeId: selection.node.id, consumer: imageNodeId, disposition: candidate ? "reuse" : "run", params, inputs, inputHash, requestHash, intentHash: null, lane,
    estimate: candidate ? { unit: null, amount: 0, source: "reuse-no-spend" } : MPW_ESTIMATE, candidate, policy, dependent,
    outputNodeId: candidate ? null : newNodeId(), parents, mpw: recipe };
}

/**
 * The earlier text a prompt step takes. Several earlier attempts may have produced a text from this very input (the user asked
 * again, or asked from another session). The one the image node's last success was made from is taken first, so that "run what
 * changed" does not read a different text than the picture shows; otherwise the newest.
 */
function textTaken(scope: Scope, consumer: string, inputHash: string, outputSize: string | undefined) {
  const found = listSucceededTextsByInputHash(scope.db, inputHash);
  if (found.length <= 1 || !scope.source.sessionId) return found[0] ?? null;
  const last = lastSuccessOfNode(scope.db, scope.source.sessionId, consumer);
  const shown = last ? (getAttemptInputs(scope, last.attemptId).find((input) => input.port === "prompt")?.sha256 ?? null) : null;
  return (shown && found.find((attempt) => sha256Text(finalImagePrompt(attempt.resultText!, outputSize)) === shown)) || found[0]!;
}

function getAttemptInputs(scope: Scope, attemptId: string): PlanInput[] {
  const row = scope.db.prepare("SELECT request_snapshot AS snapshot FROM attempts WHERE id = ?").get(attemptId) as { snapshot: string } | undefined;
  try {
    const inputs = (JSON.parse(row?.snapshot ?? "{}") as { inputs?: PlanInput[] }).inputs;
    return Array.isArray(inputs) ? inputs : [];
  } catch {
    return [];
  }
}

function dataOf(references: { dataUrls: MpwReference[] }, index: number): string {
  return references.dataUrls[index]!.dataUrl.replace(/^data:[^;]+;base64,/, "");
}
