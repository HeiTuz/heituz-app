import {
  RUN_PLAN_SCHEMA_ID, type PinnedLane, type PlanInput, type PlanStep, type ReusePlan, type ReusePolicy, type ReuseCandidate,
  type RunMode, type RunPlan, type StepEstimate, type Workflow, type WorkflowEdge,
} from "../../shared/index.js";
import { summarizeEstimates } from "./estimate.js";
import { hashCanonical, sha256Base64, sha256Text } from "./hash.js";
import { canonicalJson } from "../../shared/run/canonical.js";
import { newStepId } from "./records.js";
import type { PreparedNodeStep } from "./nodeStepPrepare.js";
import { falEndpointFor, isFalModel } from "../fal/models.js";

/** Node type and version of the only step type P4a runs. */
export const NODE_STEP_TYPE = "image.generate";
export const NODE_STEP_TYPE_VERSION = 1;

/**
 * The parameters that decide what the provider is asked to make. Anything that does not change
 * the result (request ids, element revision stamps, progress options) stays out, so the same
 * input hashes the same however it was submitted.
 */
export function nodeStepParams(step: PreparedNodeStep, pendingPrompt?: string): Record<string, unknown> {
  // A prompt that a step of the same run is going to write has no text yet: the plan names it by that step's hash.
  const prompt = pendingPrompt === undefined ? step.prompt : pendingPromptMark(pendingPrompt);
  const generationPrompt = pendingPrompt === undefined ? step.generationPrompt : pendingPromptMark(pendingPrompt);
  return {
    provider: step.provider, model: step.model, imageToolModel: step.imageToolModel ?? null,
    reasoningEffort: step.reasoningEffort ?? null, size: step.size, quality: step.quality, format: step.format,
    moderation: step.moderation, webSearchEnabled: step.webSearchEnabled, promptMode: step.promptMode,
    contextMode: step.contextMode, searchMode: step.searchMode, operation: step.operation,
    prompt, generationPrompt, elementIds: step.elementIds, nai: step.nai,
    // The fal endpoint serves text-to-image and edit separately and prices them apart, so the one chosen is part of what the plan names.
    ...(step.provider === "fal" && isFalModel(step.model) ? { falEndpoint: falEndpointFor(step.model, step.inputImageCount) } : {}),
  };
}

/** What stands in for a prompt that does not exist yet, inside a provisional hash. */
export const pendingPromptMark = (pendingFrom: string): string => `\u0000pending-prompt:${pendingFrom}`;

function edgeInto(edges: readonly WorkflowEdge[], nodeId: string, port: string) {
  const matches = edges.filter((edge) => edge.to.node === nodeId && edge.to.port === port);
  return matches.length === 1 ? { fromNode: matches[0]!.from.node, fromPort: matches[0]!.from.port } : { fromNode: null, fromPort: null };
}

/**
 * The inputs of the step with the hash of what actually flows in. They come from the
 * resolved request, not from the edge list, because an element-reference edge expands to
 * several images and only the resolved request knows how many. Edges add provenance
 * (`fromNode`) where exactly one edge feeds a port.
 */
export interface InputOrigins {
  /** The prompt is written by a step of this run; this is that step's (provisional) input hash. */
  readonly promptPending?: string | undefined;
  /**
   * Result nodes that earlier steps of the same run are going to write, each with the provisional input hash of the
   * step that makes it. An input that reads one of them has no bytes yet; it is hashed by that step's hash instead,
   * and the final hash is taken from the real bytes just before the step is submitted.
   */
  readonly pending?: ReadonlyMap<string, string> | undefined;
  /**
   * The canvas node behind each parent result read as a reference, by the result's node id, for the plan's
   * record of where an input came from. Only provenance: it is not hashed.
   */
  readonly refSources?: ReadonlyMap<string, string> | undefined;
}

function imageInput(port: string, index: number, nodeId: string | null, bytesB64: string, parentId: string | null | undefined,
  pending: ReadonlyMap<string, string> | undefined): PlanInput {
  const from = { fromNode: nodeId, fromPort: nodeId ? "image" : null };
  const pendingFrom = parentId ? pending?.get(parentId) : undefined;
  if (pendingFrom !== undefined) return { port, index, type: "image", sha256: null, pendingFrom, ...from };
  return { port, index, type: "image", sha256: sha256Base64(bytesB64), ...from };
}

export function nodeStepInputs(step: PreparedNodeStep, nodeId: string, edges: readonly WorkflowEdge[] = [], origins: InputOrigins = {}): PlanInput[] {
  const prompt = origins.promptPending === undefined
    ? { sha256: sha256Text(step.prompt) }
    : { sha256: null, pendingFrom: origins.promptPending };
  const inputs: PlanInput[] = [{ port: "prompt", index: 0, type: "text", ...prompt, ...edgeInto(edges, nodeId, "prompt") }];
  if (step.parentB64) {
    const source = edgeInto(edges, nodeId, "source");
    inputs.push({ ...imageInput("source", 0, source.fromNode, step.parentB64, step.parentNodeId, origins.pending) });
  }
  // The extra parents come first among the references (resolveNodeReferences), the user's own after them.
  const extras = step.contextMode === "parent-only" ? [] : step.extraParentNodeIds;
  step.references.forEach((reference, index) => {
    const isExtra = index < extras.length;
    inputs.push(imageInput("refs", index, isExtra ? (origins.refSources?.get(extras[index]!) ?? null) : null, reference.b64,
      isExtra ? extras[index] : null, origins.pending));
  });
  return inputs;
}

const bindable = ({ port, index, type, sha256, pendingFrom }: PlanInput) => ({ port, index, type, sha256, pendingFrom });

export function computeInputHash(params: Record<string, unknown>, inputs: readonly PlanInput[]): string {
  return hashCanonical({ nodeType: NODE_STEP_TYPE, typeVersion: NODE_STEP_TYPE_VERSION, params, inputs: inputs.map(bindable) });
}

export function computeRequestHash(params: Record<string, unknown>, inputs: readonly PlanInput[], lane: PinnedLane): string {
  return hashCanonical({ lane: { provider: lane.provider, model: lane.model, renderer: lane.renderer }, params, inputs: inputs.map(bindable) });
}

export interface BuildPlanInput {
  readonly source: "graph" | "direct";
  readonly sessionId: string | null;
  readonly graphVersion: number | null;
  readonly mode: RunMode;
  readonly targets: readonly string[];
  readonly spendCap: number | null;
  readonly nodeId: string;
  readonly step: PreparedNodeStep;
  readonly lane: PinnedLane;
  readonly reuse: ReusePolicy;
  readonly candidate: ReuseCandidate | null;
  readonly workflow: Workflow | null;
  /** Hashes already computed for this step (the caller needed the input hash to find a reuse candidate). */
  readonly hashed?: StepHashes;
  /** The id this step's job events are published under. */
  readonly jobRequestId: string;
  readonly estimate: StepEstimate;
  readonly outputNodeId: string | null;
}

export interface StepHashes {
  readonly params: Record<string, unknown>;
  readonly inputs: readonly PlanInput[];
  readonly inputHash: string;
}

export function hashStep(step: PreparedNodeStep, nodeId: string, workflow: Workflow | null, origins: InputOrigins = {}): StepHashes {
  const params = nodeStepParams(step, origins.promptPending);
  const inputs = nodeStepInputs(step, nodeId, workflow?.edges, origins);
  return { params, inputs, inputHash: computeInputHash(params, inputs) };
}

/**
 * The content of a plan: what its steps are and what each will do (type, disposition, hashes, whether the inputs are final,
 * the wish, what it waits for, what it will cost, which earlier result it takes) and which nodes stay as they are. Nothing
 * about who asked or under which ids: the same graph, the same template instance and the same classic request give the same
 * hash, and so do two graphs that draw the same workflow with other node ids. The steps are compared as a multiset (a plan
 * with two identical steps is not the plan with one), and what a step waits for is named by the input hashes of those steps.
 */
export function computePlanHash(plan: Pick<RunPlan, "steps" | "unchanged">): string {
  const inputOf = new Map(plan.steps.map((step) => [step.stepId, step.inputHash] as const));
  const steps = plan.steps.map((step) => ({
    type: step.nodeType, version: step.typeVersion, disposition: step.disposition, input: step.inputHash, request: step.requestHash,
    intent: step.intentHash ?? null, final: step.inputsFinal, dependsOn: step.dependsOn.map((id) => inputOf.get(id) ?? "").sort(),
    estimate: [step.estimate.unit, step.estimate.amount], reused: step.reuse.applied ? (step.reuse.candidate?.resultSha256 ?? null) : null,
  })).sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1));
  return hashCanonical({ v: 2, steps, unchanged: plan.unchanged.map((entry) => entry.inputHash).sort() });
}

export interface BuiltPlan {
  readonly plan: RunPlan;
  readonly stepId: string;
  readonly params: Record<string, unknown>;
  readonly inputs: readonly PlanInput[];
  readonly inputHash: string;
  readonly requestHash: string;
  /** Same for the same request however often and under whatever ids it is submitted. */
  readonly fingerprint: string;
}

export function buildRunPlan(input: BuildPlanInput): BuiltPlan {
  const { params, inputs, inputHash } = input.hashed ?? hashStep(input.step, input.nodeId, input.workflow);
  const requestHash = computeRequestHash(params, inputs, input.lane);
  const reuse: ReusePlan = { policy: input.reuse, candidate: input.candidate, applied: input.reuse === "if-same-input" && input.candidate !== null };
  const stepId = newStepId();
  const planStep: PlanStep = {
    stepId, ordinal: 0, jobRequestId: input.jobRequestId, disposition: reuse.applied ? "reuse" : "run", dependsOn: [], inputsFinal: true,
    outputNodeId: reuse.applied ? null : input.outputNodeId, estimate: input.estimate,
    nodeId: input.nodeId, nodeType: NODE_STEP_TYPE, typeVersion: NODE_STEP_TYPE_VERSION,
    inputHash, requestHash, intentHash: inputHash, inputs, lane: input.lane, reuse,
  };
  const content = { unchanged: [] as RunPlan["unchanged"], steps: [planStep] };
  const plan: RunPlan = {
    schema: RUN_PLAN_SCHEMA_ID, planHash: computePlanHash(content), source: input.source, sessionId: input.sessionId, graphVersion: input.graphVersion,
    mode: input.mode, targets: input.targets, spendCap: input.spendCap, upstreamReuse: null, unchanged: [],
    summary: { run: reuse.applied ? 0 : 1, reuse: reuse.applied ? 1 : 0, unchanged: 0,
      estimate: summarizeEstimates(reuse.applied ? [] : [input.estimate]) },
    steps: [planStep],
  };
  const fingerprint = hashCanonical({
    source: plan.source, sessionId: plan.sessionId, graphVersion: plan.graphVersion, mode: plan.mode, targets: plan.targets,
    spendCap: plan.spendCap, reuse: input.reuse, steps: [{ nodeId: input.nodeId, inputHash, requestHash }],
  });
  return { plan, stepId, params, inputs, inputHash, requestHash, fingerprint };
}
