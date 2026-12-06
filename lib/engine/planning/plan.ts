import {
  isDerivedImageNodeType, RUN_PLAN_SCHEMA_ID, type PlanStep, type ReusePlan, type RunPlan, type RunSubmission, type StepEstimate, type Workflow,
} from "../../../shared/index.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { checkCreditEstimate, checkSpendCap, summarizeEstimates } from "../estimate.js";
import { hashCanonical, sha256Text } from "../hash.js";
import type { RunCore } from "../core.js";
import { computePlanHash, NODE_STEP_TYPE, NODE_STEP_TYPE_VERSION } from "../plan.js";
import { newAttemptId, newStepId, type StepInit } from "../records.js";
import { imageAncestors, imageParents } from "../runGraph.js";
import { MPW_STEP_TYPE, MPW_STEP_TYPE_VERSION } from "../mpw/spec.js";
import { imageRequestParts, type ImageRequestParts } from "../request/imageBody.js";
import { PromptChainError, mpwSelectionOf, promptChainOf } from "../request/promptChain.js";
import { checkStylingDelivery, collectElementInputs, RequestBuildError, resolveElements, stylingElementInputs } from "../request/references.js";
import { isStylingNodeData } from "../../../shared/workflow/styling.js";
import type { Rejection } from "../nodeStepPrepare.js";
import { countOf, draftImageStep, isInputOnly, planRejection } from "./imageDraft.js";
import { draftMpwStep, enabledSelections, mpwStepKey, varyingPosition } from "./mpwDraft.js";
import { isPickNodeOf, verifiedPickOutput } from "./pickOutput.js";
import { derivedOutputReader, type ReadDerivedOutput, type VerifiedDerivedImage } from "./derivedOutput.js";
import { expandVariants, VARIANT_SEP } from "./variants.js";
import { resolveRunSource } from "./source.js";
import { type Consumer, type NodeChain, type Scope } from "./scope.js";
import type { PlannedRun, PlannedStep } from "./types.js";

/**
 * Plans a run: which nodes become steps, in what order, which of them are submitted and which take an earlier result,
 * what it will cost, and what the user is asked to confirm. Nothing here calls a provider or writes the ledger;
 * `commitPlannedRun` does the one transaction that stores the plan.
 *
 * The steps of a run are the image nodes (the target; and, in an upstream or dirty run, every image node it reads) and, for
 * each of them, the prompt steps (MPW) of its chain that are switched on. The requests of all of them are built here from the
 * saved graph - nothing about a request comes from the app.
 */

/** A step that takes an earlier result spends nothing: a known zero, not a missing number. */
const REUSE_ESTIMATE: StepEstimate = { unit: null, amount: 0, source: "reuse-no-spend" };

export type PlanResult = { readonly ok: true; readonly planned: PlannedRun } | { readonly ok: false; readonly rejection: Rejection };

export interface PlanRunInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly submission: RunSubmission;
}

const fail = (rejection: Rejection): PlanResult => ({ ok: false, rejection });

function chainsOf(source: Scope["source"], imageIds: readonly string[]): Map<string, NodeChain> | Rejection {
  const chains = new Map<string, NodeChain>();
  for (const id of imageIds) {
    try {
      const chain = promptChainOf(source.workflow, id);
      chains.set(id, { chain, selections: chain ? chain.mpw.map((node) => mpwSelectionOf(node, source.settings.mpw)) : [] });
    } catch (error) {
      if (error instanceof PromptChainError) return planRejection(422, error.code, error.message, { nodeId: id });
      throw error;
    }
  }
  return chains;
}

/** The keys of the prompt steps of each image node: one list per position of its chain, one key per image from the varying step on. */
type ChainKeys = ReadonlyMap<string, readonly (readonly string[])[]>;

/**
 * Keys in code-unit order, except that the copies of one step go by number (`k` of `<key>` + VARIANT_SEP + `k`): image 10 after
 * image 9, not after image 1. Keys without a copy number compare exactly as a plain sort does, so plans without copies keep their order.
 */
function byKey(a: string, b: string): number {
  const [baseA, copyA] = splitCopy(a), [baseB, copyB] = splitCopy(b);
  if (baseA !== baseB) return baseA < baseB ? -1 : 1;
  return copyA - copyB;
}

function splitCopy(key: string): [string, number] {
  const at = key.lastIndexOf(VARIANT_SEP);
  const copy = at < 0 ? NaN : Number(key.slice(at + 1));
  return Number.isInteger(copy) && copy > 1 ? [key.slice(0, at), copy] : [key, 1];
}

/** The nodes of the run in an order where each comes after everything it reads. Ties go to the smaller key, so the same graph always gives the same order. */
function orderOf(workflow: Workflow, imageIds: readonly string[], chainKeys: ChainKeys): string[] {
  const deps = new Map<string, string[]>();
  const imageSet = new Set(imageIds);
  for (const id of imageIds) {
    const positions = chainKeys.get(id)!;
    const parents = imageParents(workflow, id).filter((parent) => imageSet.has(parent));
    positions.forEach((keys, position) => keys.forEach((key, copy) => {
      const before = position > 0 ? positions[position - 1]! : [];
      deps.set(key, [...(before.length ? [before[Math.min(copy, before.length - 1)]!] : []), ...parents]);
    }));
    deps.set(id, [...parents, ...(positions.length ? positions[positions.length - 1]! : [])]);
  }
  const placed = new Set<string>();
  const order: string[] = [];
  while (order.length < deps.size) {
    const ready = [...deps.keys()].filter((key) => !placed.has(key) && deps.get(key)!.every((dep) => placed.has(dep))).sort(byKey);
    if (ready.length === 0) throw new Error("The workflow has a dependency cycle");
    placed.add(ready[0]!);
    order.push(ready[0]!);
  }
  return order;
}

/**
 * How many images of a node have a prompt of their own: its image count when a writer of its chain varies its batch (U3c),
 * else one. A count the plan refuses counts as one here; the image step reports the refusal.
 */
function promptCopies(scope: Scope, id: string): number {
  if (varyingPosition(scope, id) < 0) return 1;
  const count = countOf(scope, id, scope.source.targets.includes(id));
  return typeof count === "number" ? count : 1;
}

/** Every prompt step key of the run, and which image node, chain position and image each one is for. */
function chainKeysOf(scope: Scope, imageIds: readonly string[]) {
  const steps = new Map<string, { readonly imageId: string; readonly position: number; readonly copy: number }>();
  const chainKeys = new Map<string, string[][]>();
  for (const id of imageIds) {
    const from = varyingPosition(scope, id);
    const copies = promptCopies(scope, id);
    const positions = enabledSelections(scope.chains.get(id)!.selections).map((_, position) => {
      const count = from >= 0 && position >= from ? copies : 1;
      return Array.from({ length: count }, (_unused, index) => {
        const key = mpwStepKey(scope, id, position, index + 1);
        steps.set(key, { imageId: id, position, copy: index + 1 });
        return key;
      });
    });
    chainKeys.set(id, positions);
  }
  return { steps, chainKeys };
}

/** The image steps of a node: one draft and its plain copies, or - when each image has its own prompt - one draft per image. */
async function draftImageSteps(scope: Scope, id: string): Promise<Rejection | null> {
  const copies = promptCopies(scope, id);
  for (let copy = 1; copy <= copies; copy += 1) {
    const drafted = await draftImageStep(scope, id, copies > 1 ? copy : undefined);
    if ("rejection" in drafted) return drafted.rejection;
    if (drafted.kind === "unchanged") scope.unchanged.push(drafted.entry);
    else scope.drafts.push(...expandVariants(scope, drafted.draft, drafted.count));
  }
  return null;
}

async function verifiedParentsOf(
  source: Scope["source"], parts: ImageRequestParts, readDerivedOutput: ReadDerivedOutput,
): Promise<ReadonlyMap<string, VerifiedDerivedImage>> {
  const { nodeId } = parts;
  const types = new Map(source.workflow.nodes.map((node) => [node.id, node.type] as const));
  const into = source.workflow.edges.filter((edge) => edge.to.node === nodeId && (edge.to.port === "source" || edge.to.port === "refs"));
  const derived = into.filter((edge) => isDerivedImageNodeType(types.get(edge.from.node)));
  const verified = new Map<string, VerifiedDerivedImage>();
  if (derived.length === 0) return verified;

  const byId = new Map(source.nodes.map((node) => [node.id, node.data] as const));
  const storedParent = byId.get(nodeId)?.parentServerNodeId;
  const refs = into.filter((edge) => edge.to.port === "refs" && types.get(edge.from.node) !== "element.reference").sort((a, b) => a.index - b.index);
  const stems = refs.map((edge) => byId.get(edge.from.node)?.serverNodeId)
    .filter((stem): stem is string => typeof stem === "string" && Boolean(stem) && stem !== storedParent && stem !== parts.base.parentNodeId);
  const expected = [...new Set(stems)];
  const extra = Array.isArray(parts.base.extraParentNodeIds) ? parts.base.extraParentNodeIds : [];
  if (extra.length !== expected.length || expected.some((stem, index) => stem !== extra[index])) {
    throw new RequestBuildError(400, "NODE_PARENT_MISMATCH", "저장된 참조 이미지가 연결된 노드의 결과와 다릅니다. 연결을 다시 확인하세요.", nodeId);
  }
  for (const edge of derived) {
    const image = await readDerivedOutput(edge.from.node, nodeId);
    if (!image) continue;
    const stem = image.filename.replace(/\.[^.]+$/, "");
    const prior = verified.get(stem);
    if (prior && prior.filename !== image.filename) {
      throw new RequestBuildError(400, "NODE_PARENT_MISMATCH", "연결된 이미지가 같은 식별자를 사용합니다. 연결을 다시 확인하세요.", nodeId);
    }
    verified.set(stem, image);
  }
  return verified;
}

async function consumersOf(
  ctx: RuntimeContext, source: Scope["source"], imageIds: readonly string[], stepNodes: ReadonlySet<string>, readDerivedOutput: ReadDerivedOutput,
  chains: ReadonlyMap<string, NodeChain>,
): Promise<Map<string, Consumer> | Rejection> {
  const consumers = new Map<string, Consumer>();
  for (const id of imageIds) {
    const node = source.workflow.nodes.find((candidate) => candidate.id === id)!;
    const sessionData = source.nodes.find((candidate) => candidate.id === id)?.data ?? {};
    const given = source.inputs.get(id);
    try {
      const own = given?.references ?? [];
      // An image node whose prompt comes from a styling text node reads that node's photo slots, in the fixed slot order, and nothing else.
      const text = chains.get(id)?.chain?.text;
      const styling = text && isStylingNodeData(text.params) ? text : null;
      const collected = collectElementInputs(source.workflow, id);
      const slotInputs = styling ? stylingElementInputs(source.workflow, id, styling, collected, own.length, enabledSelections(chains.get(id)!.selections).length) : null;
      const elements = await resolveElements(ctx, slotInputs ?? collected, id);
      const parts = imageRequestParts({ ctx, workflow: source.workflow, node, sessionData, settings: source.settings, sessionId: source.sessionId,
        // A pick node's image is read only when its saved output is the one the shared judgement gives (see pickOutput.ts).
        resultFileOf: (nodeId) => {
          if (isPickNodeOf(source.workflow, nodeId)) return verifiedPickOutput(source, nodeId)?.url ?? null;
          const url = source.nodes.find((candidate) => candidate.id === nodeId)?.data?.imageUrl;
          return typeof url === "string" ? url : null;
        },
        sizeOverride: given?.size, parentOverride: given?.parentNodeId, references: own, elements,
        parentFromRun: imageParents(source.workflow, id).some((parent) => stepNodes.has(parent)) });
      if (slotInputs) checkStylingDelivery(parts.base, parts.references, slotInputs, id);
      const verifiedParents = await verifiedParentsOf(source, parts, readDerivedOutput);
      consumers.set(id, { node, sessionData, parts, ownReferences: own, elements, verifiedParents });
    } catch (error) {
      if (error instanceof RequestBuildError) return planRejection(error.status, error.code, error.message, { nodeId: error.nodeId ?? id });
      throw error;
    }
  }
  return consumers;
}

/**
 * The identity of a request: what was asked, as the app asked it - never what the ledger said about it at the time. The same
 * request id with the same content is a repeat and is answered from its run, however the world has moved since (an earlier
 * result that could have been reused, a price that changed). Image bytes are in it as digests.
 */
export function submissionFingerprint(submission: RunSubmission): string {
  const refs = (list: readonly unknown[] | undefined) => (list ?? []).map((ref) => (typeof ref === "string" ? { sha256: sha256Text(ref) } : ref));
  const inputs = Object.fromEntries(Object.entries(submission.nodeInputs ?? {}).map(([id, input]) => [id, { ...input, references: refs(input.references) }]));
  const template = submission.template ? { ...submission.template, bindings: { ...submission.template.bindings,
    ...(Array.isArray(submission.template.bindings.references) ? { references: refs(submission.template.bindings.references) } : {}) } } : null;
  // `count` names an extra of this submission, not of the run: a submission without it is fingerprinted exactly as before,
  // so an id already in the ledger with the same body is still answered from the ledger.
  const count = submission.count === undefined ? {} : { count: submission.count, ...(submission.slots ? { slots: submission.slots } : {}) };
  return hashCanonical({ v: 2, sessionId: submission.sessionId ?? null, graphVersion: submission.graphVersion ?? null, targets: submission.targets ?? null,
    mode: submission.mode ?? null, template, spendCap: submission.spendCap ?? null, reuse: submission.reuse ?? "never",
    upstreamReuse: submission.upstreamReuse ?? "if-same-input", settings: submission.settings ?? null, nodeInputs: inputs, ...count });
}

function assemble(scope: Scope, submission: RunSubmission): PlannedRun {
  const { drafts, source, unchanged } = scope;
  const stepIdOfKey = new Map(drafts.map((draft) => [draft.key, newStepId()] as const));
  const planSteps: PlanStep[] = [];
  const steps: PlannedStep[] = drafts.map((draft, ordinal) => {
    const stepId = stepIdOfKey.get(draft.key)!;
    const jobRequestId = draft.key === source.target ? scope.requestId : `${scope.requestId}.${ordinal}`;
    const reuse: ReusePlan = { policy: draft.policy, candidate: draft.candidate, applied: draft.disposition === "reuse" };
    const planStep: PlanStep = { stepId, ordinal, jobRequestId, disposition: draft.disposition, dependsOn: draft.parents.filter((parent) => stepIdOfKey.has(parent)).map((parent) => stepIdOfKey.get(parent)!),
      inputsFinal: !draft.dependent, outputNodeId: draft.outputNodeId, estimate: draft.disposition === "run" ? draft.estimate : REUSE_ESTIMATE,
      nodeId: draft.nodeId, ...(draft.consumer ? { consumer: draft.consumer } : {}),
      nodeType: draft.kind === "image" ? NODE_STEP_TYPE : MPW_STEP_TYPE, typeVersion: draft.kind === "image" ? NODE_STEP_TYPE_VERSION : MPW_STEP_TYPE_VERSION,
      inputHash: draft.inputHash, requestHash: draft.requestHash, intentHash: draft.intentHash, inputs: draft.inputs as PlanStep["inputs"], lane: draft.lane, reuse };
    planSteps.push(planStep);
    const init: StepInit = { id: stepId, ordinal, nodeId: draft.nodeId, nodeType: planStep.nodeType, typeVersion: planStep.typeVersion,
      inputHash: draft.inputHash, requestHash: draft.requestHash, reuse, reusedFromAttemptId: draft.candidate?.attemptId ?? null, jobRequestId };
    return { key: draft.key, kind: draft.kind, nodeId: draft.nodeId, planStep, params: draft.params, init,
      attemptId: draft.disposition === "run" ? newAttemptId() : null, image: draft.image, mpw: draft.mpw };
  });
  const running = drafts.filter((draft) => draft.disposition === "run");
  const summary = { run: running.length, reuse: drafts.length - running.length, unchanged: unchanged.length, estimate: summarizeEstimates(running.map((draft) => draft.estimate)) };
  const plan: RunPlan = {
    schema: RUN_PLAN_SCHEMA_ID, planHash: computePlanHash({ steps: planSteps, unchanged }), provenance: source.provenance, source: source.kind,
    sessionId: source.sessionId, graphVersion: source.graphVersion, mode: source.mode, targets: [...source.targets], spendCap: submission.spendCap ?? null,
    upstreamReuse: scope.upstreamReuse, unchanged, summary, steps: planSteps,
  };
  return { requestId: scope.requestId, plan, fingerprint: submissionFingerprint(submission), steps, workflow: source.workflow,
    settings: source.settings, upstreamReuse: scope.upstreamReuse };
}

export async function planRun(input: PlanRunInput): Promise<PlanResult> {
  const { ctx, core, submission } = input;
  const found = await resolveRunSource(ctx, core.db, submission);
  if (found.ok === false) return fail(found.rejection);
  const { source } = found;
  const { workflow } = source;
  // Several targets share their ancestors: each node is planned once, and a target that feeds another stays a target.
  const ancestors = source.mode === "node" ? [] : [...new Set(source.targets.flatMap((target) => imageAncestors(workflow, target)))]
    .filter((id) => !source.targets.includes(id)).sort();
  const allImages = [...source.targets, ...ancestors];
  const stray = [...source.inputs.keys()].filter((id) => !allImages.includes(id));
  if (stray.length) return fail(planRejection(400, "RUN_REQUEST_INVALID", "Inputs were sent for a node that the target does not run", { nodes: stray }));

  const chains = chainsOf(source, allImages);
  if (!(chains instanceof Map)) return fail(chains);
  const draftable = allImages.filter((id) => !isInputOnly({ source, chains }, id));
  const readDerivedOutput = derivedOutputReader(ctx, core.db, source);
  const consumers = await consumersOf(ctx, source, draftable, new Set(draftable), readDerivedOutput, chains);
  if (!(consumers instanceof Map)) return fail(consumers);
  const stepKeys = new Set<string>(draftable);
  const scope: Scope = { ctx, db: core.db, core, source, requestId: submission.requestId, targetCount: submission.count,
    ...(submission.slots ? { targetSlots: submission.slots } : {}),
    upstreamReuse: submission.upstreamReuse ?? "if-same-input",
    targetReuse: submission.reuse ?? "never", workflow, chains, consumers, readDerivedOutput,
    stepKeys, produced: new Map(), pending: new Map(), textOut: new Map(), drafts: [], unchanged: [] };
  const { steps: promptSteps, chainKeys } = chainKeysOf(scope, draftable);
  for (const key of promptSteps.keys()) stepKeys.add(key);
  const order = orderOf(workflow, draftable, chainKeys);
  const nodeOfKey = (key: string): string => {
    const prompt = promptSteps.get(key);
    return prompt ? enabledSelections(chains.get(prompt.imageId)!.selections)[prompt.position]!.node.id : key;
  };
  if (source.sessionId) for (const key of order) await core.settleDeadOwnersOfNode(source.sessionId, nodeOfKey(key));

  try {
    for (const key of order) {
      const prompt = promptSteps.get(key);
      if (prompt) {
        scope.drafts.push(await draftMpwStep(scope, prompt.imageId, prompt.position, prompt.copy));
        continue;
      }
      const rejection = await draftImageSteps(scope, key);
      if (rejection) return fail(rejection);
    }
  } catch (error) {
    if (error instanceof RequestBuildError) return fail(planRejection(error.status, error.code, error.message, error.nodeId ? { nodeId: error.nodeId } : undefined));
    throw error;
  }
  const running = scope.drafts.filter((draft) => draft.disposition === "run");
  const estimate = summarizeEstimates(running.map((draft) => draft.estimate));
  const unpriced = running.map((draft) => checkCreditEstimate(draft.lane, draft.estimate)).find((found) => found !== null) ?? null;
  const violation = unpriced ?? checkSpendCap(submission.spendCap ?? null, estimate);
  if (violation) {
    return fail(planRejection(422, violation.code, violation.message, { spendCap: submission.spendCap ?? null, estimate,
      steps: scope.drafts.map((draft) => ({ nodeId: draft.nodeId, disposition: draft.disposition, estimate: draft.disposition === "run" ? draft.estimate : REUSE_ESTIMATE })) }));
  }
  return { ok: true, planned: assemble(scope, submission) };
}

