import type { PlanStep, ReusePolicy, RunPlan, RunSettings, Workflow } from "../../../shared/index.js";
import type { MpwEngineName } from "../../../shared/index.js";
import type { NodeGenerateBody } from "../../nodeHelpers.js";
import type { PreparedNodeStep } from "../nodeStepPrepare.js";
import type { StepInit } from "../records.js";
import type { ImageRequestParts, NodeRunSnapshot } from "../request/imageBody.js";
import type { MpwReferenceDescriptor } from "../mpw/spec.js";
import type { MpwTarget, MpwVariation } from "../../mpw/target.js";
import type { VerifiedDerivedImage } from "./derivedOutput.js";

/** A node of the saved session as the planner reads it (its results). Empty for a template instance. */
export interface SessionNode {
  readonly id: string;
  readonly data?: Record<string, unknown> | undefined;
}

/** What an image step needs to run, beyond what the ledger records. All of it lives in memory, in the process that planned the run. */
export interface ImageRecipe {
  readonly parts: ImageRequestParts;
  /** The request with the parents already pointed at the results of the steps before it; its prompt is `staticPrompt` or a stand-in. */
  readonly body: NodeGenerateBody;
  /** Key of the prompt step whose text this step sends; null when the prompt is known now. */
  readonly promptFrom: string | null;
  readonly staticPrompt: string | null;
  readonly directed: boolean;
  readonly mpw: NodeRunSnapshot["mpw"];
  /** What the prompt steps of the chain are asked for, without what they answer: the prompt's part of the wish. Null when the prompt is not written by a step. */
  readonly promptWish: string | null;
  /** The step as it was read at plan time (parents of a pending step were stand-ins). Only the lane, model and size are used again. */
  readonly prepared: PreparedNodeStep;
  readonly verifiedParents: ReadonlyMap<string, VerifiedDerivedImage>;
  /** result node id -> canvas node, the provenance of the parent images read as references. */
  readonly refSources: ReadonlyMap<string, string>;
}

/** A reference image of a prompt step: bytes it holds, or the result of an image step it waits for. */
export interface MpwReferenceRecipe extends MpwReferenceDescriptor {
  readonly b64: string | null;
  /** The result node (file) of the parent image, when the image is a parent of the node; read when the step runs. */
  readonly resultNodeId: string | null;
  /** The canvas node the parent image comes from (for the plan's record of where an input came from). */
  readonly parentNode?: string | undefined;
}

export interface MpwRecipe {
  readonly engine: MpwEngineName;
  readonly model: string;
  readonly outputSize: string | undefined;
  readonly consumer: string;
  /** Key of the prompt step before this one in the chain; null when the text node feeds it. */
  readonly inputFrom: string | null;
  readonly staticInput: string | null;
  readonly references: readonly MpwReferenceRecipe[];
  readonly target?: MpwTarget | undefined;
  readonly variation?: MpwVariation | undefined;
}

export interface PlannedStep {
  /** Plan-internal identity: the image node, or `<mpw node>@<image node>`. */
  readonly key: string;
  readonly kind: "image" | "mpw";
  readonly nodeId: string;
  readonly planStep: PlanStep;
  readonly params: Record<string, unknown>;
  readonly init: StepInit;
  /** The attempt of a step that will be submitted; null for a step that takes an earlier result. */
  readonly attemptId: string | null;
  readonly image?: ImageRecipe | undefined;
  readonly mpw?: MpwRecipe | undefined;
}

export interface PlannedRun {
  readonly requestId: string;
  readonly plan: RunPlan;
  /** The run's identity: the same request on the same graph, whatever ids it is stored under. (The plan's `planHash` is its content.) */
  readonly fingerprint: string;
  readonly steps: readonly PlannedStep[];
  readonly workflow: Workflow;
  readonly settings: RunSettings;
  readonly upstreamReuse: ReusePolicy;
}
