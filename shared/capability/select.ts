import type { WorkflowNode } from "../workflow/schema.js";
import type { CapabilityCheck, InboundEdges, WorkflowIssue } from "../workflow/validate.js";
import type { ModelCapability, OutputSizeKind, ReferenceMode } from "./schema.js";

/**
 * Selectors over a capability list. The create form and the node inspector both go
 * through these, so a limit that changes here changes everywhere.
 */
export interface CapabilityKey {
  readonly lane: string;
  readonly model: string;
  /** Omitted: the lane's default renderer (the first one listed). null: only a renderer-less entry. */
  readonly renderer?: string | null | undefined;
}

export function selectModelCapability(
  capabilities: readonly ModelCapability[],
  key: CapabilityKey,
): ModelCapability | undefined {
  return capabilities.find((entry) =>
    entry.lane === key.lane
    && entry.model === key.model
    && (key.renderer === undefined || entry.renderer === key.renderer));
}

export function selectLaneCapabilities(capabilities: readonly ModelCapability[], lane: string): ModelCapability[] {
  return capabilities.filter((entry) => entry.lane === lane);
}

/** Distinct renderers a user can pick for a model, in listed order. */
export function selectRenderers(capabilities: readonly ModelCapability[], lane: string, model: string): Array<string | null> {
  return capabilities.filter((entry) => entry.lane === lane && entry.model === model).map((entry) => entry.renderer);
}

export function referenceLimit(capability: ModelCapability, mode: ReferenceMode): number {
  return capability.referenceLimits[mode];
}

/**
 * How many reference images a request may add. With an edit source the source takes
 * one slot of the edit limit; without one the plain reference limit applies.
 */
export function maxReferences(capability: ModelCapability, hasSource: boolean): number {
  if (!hasSource) return capability.referenceLimits.image;
  return Math.max(0, capability.referenceLimits.edit - 1);
}

/**
 * How many image input slots a node can draw for this model (U7): the larger of the two modes, because the same slots hold
 * either the references of a generation or the edit source plus its references. GPT takes 16 in both, so 16 slots; a lane
 * with 5 takes 5. Which mode a run is in is decided by what is connected (`imageInputRoom`), not by the slot count.
 */
export function maxImageInputs(capability: ModelCapability): number {
  return Math.max(capability.referenceLimits.image, capability.referenceLimits.edit);
}

/**
 * How many references fit next to what a request already spends of the model's input images. The edit source takes one of the
 * edit limit and a `guide` mask takes one more (lib/providers/execution/admission.ts says the same for the server): GPT is 16
 * for a generation, source + 15 for an edit and source + mask + 14 for a guided mask edit.
 */
export function imageInputRoom(capability: ModelCapability, spent: { readonly hasSource: boolean; readonly maskGuide?: boolean }): number {
  const total = spent.hasSource ? capability.referenceLimits.edit : capability.referenceLimits.image;
  return Math.max(0, total - Number(spent.hasSource) - Number(spent.maskGuide === true));
}

export function canPromiseOutputSize(capability: ModelCapability): boolean {
  return capability.outputSize === "exact";
}

export function describeOutputSize(kind: OutputSizeKind): string {
  if (kind === "exact") return "exact";
  return kind === "ratio-only" ? "aspect ratio requested; pixel size not guaranteed" : "not verified";
}

/** Reads the lane, model and renderer a node asks for out of its `params`. */
export function capabilityKeyFromParams(
  params: Readonly<Record<string, unknown>>,
  defaultLane: string,
): CapabilityKey | null {
  const lane = typeof params.provider === "string" && params.provider ? params.provider : defaultLane;
  const model = params.model;
  if (typeof model !== "string" || !model) return null;
  const renderer = params.imageToolModel;
  return typeof renderer === "string" && renderer ? { lane, model, renderer } : { lane, model };
}

function countOn(inbound: readonly InboundEdges[], port: string): number {
  return inbound.find((group) => group.port === port)?.edges.length ?? 0;
}

/**
 * Capability hook for `validateWorkflow`. `resolve` maps a node to its capability
 * (usually via `capabilityKeyFromParams` + `selectModelCapability`); nodes it cannot
 * resolve are skipped, since an unknown model is a different problem than a limit.
 * Element-reference edges count once each here: how many images an element expands
 * to is only known at run time.
 */
export function referenceLimitCheck(
  resolve: (node: WorkflowNode) => ModelCapability | undefined,
): CapabilityCheck {
  return (node, inbound) => {
    if (node.type !== "image.generate") return [];
    const capability = resolve(node);
    if (!capability) return [];
    const issues: WorkflowIssue[] = [];
    const hasSource = countOn(inbound, "source") > 0;
    const refs = countOn(inbound, "refs");
    const label = `${capability.lane}/${capability.model}`;
    if (hasSource && !capability.operations.edit) {
      issues.push({ code: "CAPABILITY_LIMIT_EXCEEDED", message: `${label} cannot edit an input image`, node: node.id });
    }
    const allowed = maxReferences(capability, hasSource);
    if (refs > allowed) {
      issues.push({
        code: "CAPABILITY_LIMIT_EXCEEDED",
        message: `${label} takes at most ${allowed} reference image(s) here, got ${refs}`,
        node: node.id,
      });
    }
    return issues;
  };
}
