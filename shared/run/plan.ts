import type { BillingKind } from "../capability/schema.js";

/** Contract name of the immutable plan stored with every run. */
export const RUN_PLAN_SCHEMA_ID = "imggen2.run-plan/3" as const;

/**
 * `node`     exactly the target node.
 * `upstream` the target and every executable node it depends on (its ancestors over image
 *            edges), in dependency order. An ancestor whose result already exists for the same
 *            input is reused, not run again.
 * `dirty`    the target and only those ancestors whose input hash differs from the node's last
 *            success (or that sit downstream of such an ancestor). The ancestors that are
 *            current stay out of the steps and are listed as `unchanged`.
 */
export const RUN_MODES = ["node", "upstream", "dirty"] as const;
export type RunMode = (typeof RUN_MODES)[number];

/**
 * `never`: the target runs even if an identical input already has a result. Re-running a
 *   node is how a user asks for another variation, so this is the default.
 * `if-same-input`: a succeeded step with the same input hash (and a result file that still
 *   verifies) is reused instead of dispatched, and the plan records that it was.
 */
export const REUSE_POLICIES = ["never", "if-same-input"] as const;
export type ReusePolicy = (typeof REUSE_POLICIES)[number];

export interface RunRequest {
  readonly sessionId: string;
  readonly graphVersion: number;
  readonly targets: readonly string[];
  readonly mode: RunMode;
  readonly spendCap?: number | undefined;
}

/**
 * What a step costs, as far as the engine can say. `images` is a subscription lane (the user's
 * own account; one image each), `credits` a lane with a price source (the development price table
 * for KIE). A lane without any source is `unavailable`: its amount is unknown, never zero.
 */
export interface StepEstimate {
  /** `text` counts a prompt-writing call (MPW) on the user's own account; it is listed but never added to the spend. */
  readonly unit: "images" | "credits" | "text" | null;
  readonly amount: number | null;
  /** Where the number comes from, or why there is none. */
  readonly source: string;
  /**
   * `provisional` when the provider bills by tokens and the number is its own example for an image of that size and quality: the
   * real bill can be higher (a long prompt), so it is shown but is not a limit a spend cap can rely on. `upper-bound` is the most
   * a request can cost. Absent means exact.
   */
  readonly basis?: "exact" | "upper-bound" | "provisional" | undefined;
}

export interface EstimateSummary {
  /** Sum per unit over the steps that will be submitted and have an estimate. */
  readonly byUnit: Readonly<Record<string, number>>;
  /** The sum the spend cap is compared with: images and credits added up (one credit and one subscription image count 1 each); text calls are not in it. */
  readonly spend: number;
  /** Steps that will be submitted but have no estimate. */
  readonly unavailableSteps: number;
  /** Steps whose estimate is provisional (see `StepEstimate.basis`); present only when there are any. A spend cap cannot be checked against them. */
  readonly provisionalSteps?: number | undefined;
}

export interface PlanSummary {
  /** Steps that will be submitted to a provider. */
  readonly run: number;
  /** Steps that take an earlier result with the same input. */
  readonly reuse: number;
  /** Ancestors left out because their result is current (dirty mode). */
  readonly unchanged: number;
  readonly estimate: EstimateSummary;
}

/** An ancestor a dirty run leaves alone: its last success was made from exactly its current input. */
export interface UnchangedNode {
  readonly nodeId: string;
  readonly inputHash: string;
  readonly attemptId: string;
  readonly resultNodeId: string;
  readonly resultSha256: string;
}

/** One input edge of a step with the hash of the output that flows over it. */
export interface PlanInput {
  readonly port: string;
  readonly index: number;
  readonly fromNode: string | null;
  readonly fromPort: string | null;
  readonly type: "image" | "text";
  /**
   * sha256 of the bytes (image) or of the text that the step consumes. `null` for an image that an
   * earlier step of the same run is going to produce: it does not exist yet, and `pendingFrom`
   * names the input hash of the step that will make it.
   */
  readonly sha256: string | null;
  readonly pendingFrom?: string | undefined;
  /**
   * sha256 of the stored photo this reference was shrunk from to fit the reference limit. Provenance only: it is not hashed.
   */
  readonly shrunkFrom?: string | undefined;
}

/** Lane, model and renderer fixed when the plan was made; recovery never re-decides them. */
export interface PinnedLane {
  readonly provider: string;
  readonly model: string;
  readonly renderer: string | null;
  readonly billing: BillingKind;
  readonly supportsReconcile: boolean;
  readonly supportsCancel: boolean;
}

export interface ReuseCandidate {
  readonly attemptId: string;
  readonly resultNodeId: string;
  readonly resultFilename: string;
  readonly resultSha256: string;
  /** The pixels the reused file really has; added to run views when measurable. */
  readonly width?: number;
  readonly height?: number;
}

export interface ReusePlan {
  readonly policy: ReusePolicy;
  /** A succeeded step with the same input hash, whether or not the policy used it. */
  readonly candidate: ReuseCandidate | null;
  readonly applied: boolean;
}

/** `run`: submitted to a provider. `reuse`: takes `reuse.candidate`'s result and calls nothing. */
export type StepDisposition = "run" | "reuse";

export interface PlanStep {
  readonly stepId: string;
  /** Position in the plan's dependency order (a step comes after every step it depends on). */
  readonly ordinal: number;
  /** Id of the job events of this step (the run's request id for the target). */
  readonly jobRequestId: string;
  readonly disposition: StepDisposition;
  /** Steps whose results this one reads, with the edge each comes over (`fromNode` of its inputs). */
  readonly dependsOn: readonly string[];
  /**
   * False when an input is made by an earlier step of the run: `inputHash` and `requestHash` are then
   * provisional (built from the producing step's hash) and the ledger records the final ones, computed
   * from the real bytes, just before the step is submitted.
   */
  readonly inputsFinal: boolean;
  /** The result node the attempt will write (null for a reused step). */
  readonly outputNodeId: string | null;
  readonly estimate: StepEstimate;
  readonly nodeId: string;
  /** The image node a prompt step (`mpw.enhance`) writes the prompt of. Absent for an image step. */
  readonly consumer?: string | undefined;
  readonly nodeType: string;
  readonly typeVersion: number;
  /** H(node type, typeVersion, params, upstream output hashes, toPort/toIndex). */
  readonly inputHash: string;
  /** H(the exact request handed to the provider adapter, without request or run ids). */
  readonly requestHash: string;
  /**
   * The hash of the wish: the same whoever asks (form, graph node, classic screen, CLI) and not changed by the text a prompt
   * step happens to write. An attempt in doubt blocks a new one of the same intent. Null when it is not known yet (an input
   * is an image an earlier step of the run is going to make) or for a step that is never held (a prompt step).
   */
  readonly intentHash?: string | null | undefined;
  readonly inputs: readonly PlanInput[];
  readonly lane: PinnedLane;
  readonly reuse: ReusePlan;
}

/** Where a run came from, kept so a result can be traced back to the settings that made it. */
export interface RunProvenance {
  /** sha256 of the canonical workflow the run was planned from (a saved graph, or a template instance). */
  readonly workflowHash: string;
  readonly template: { readonly id: string; readonly version: number } | null;
  /** The values the form was run with, by exposed key. Image bytes are never in it: references are digests or result hashes. */
  readonly bindings: Readonly<Record<string, unknown>> | null;
}

export interface RunPlan {
  readonly schema: typeof RUN_PLAN_SCHEMA_ID;
  /**
   * What the plan is, whoever asked and however it is stored: the steps (type, disposition, input and request hashes,
   * dependencies) and the nodes left unchanged. The same graph, the same template instance and the same classic request
   * give the same hash. Absent on plans written before schema 3 (`imggen2.run-plan/2`); the run's fingerprint stood in.
   */
  readonly planHash?: string | undefined;
  readonly provenance?: RunProvenance | undefined;
  /** How earlier results are reused for the steps before the target (`never`: run them all again). null in node mode. */
  readonly upstreamReuse: ReusePolicy | null;
  /** Ancestors a dirty run leaves out. */
  readonly unchanged: readonly UnchangedNode[];
  readonly summary: PlanSummary;
  /** `graph`: built from a saved session at `graphVersion`. `template`: a built-in template instance (the form). `direct`: one node, no graph (CLI, MCP, the classic routes). */
  readonly source: "graph" | "template" | "direct";
  /** Which route made a `direct` run: the node route (absent), or one of the classic routes. */
  readonly surface?: "generate" | "edit" | "multimode" | "layers" | undefined;
  readonly sessionId: string | null;
  readonly graphVersion: number | null;
  readonly mode: RunMode;
  readonly targets: readonly string[];
  readonly spendCap: number | null;
  readonly steps: readonly PlanStep[];
}
