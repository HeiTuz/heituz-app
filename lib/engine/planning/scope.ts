import type Database from "better-sqlite3";
import type { PlanStep, ReusePolicy, StepEstimate, UnchangedNode, Workflow, WorkflowNode } from "../../../shared/index.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import type { PromptChain } from "../request/promptChain.js";
import type { ImageRequestParts } from "../request/imageBody.js";
import type { ResolvedElement } from "../request/references.js";
import type { MpwSelection } from "../request/promptChain.js";
import type { ImageRecipe, MpwRecipe } from "./types.js";
import type { RunCore } from "../core.js";
import type { RunSource } from "./source.js";
import type { ReuseCandidate } from "../../../shared/index.js";
import type { PlanInput } from "../../../shared/index.js";
import type { ReadDerivedOutput, VerifiedDerivedImage } from "./derivedOutput.js";

/** What the planner knows while it works through the nodes of a run in dependency order. */

/** The text a prompt step hands on: the text itself when it is known (a step that takes an earlier result), else the hash that names it. */
export type TextOut = { readonly text: string; readonly pending?: undefined } | { readonly pending: string; readonly text?: undefined };

export interface Draft {
  readonly key: string;
  readonly kind: "image" | "mpw";
  readonly nodeId: string;
  readonly consumer?: string | undefined;
  readonly disposition: "run" | "reuse";
  readonly params: Record<string, unknown>;
  readonly inputs: readonly PlanInput[];
  readonly inputHash: string;
  readonly requestHash: string;
  /** The wish, when it is final (see PlanStep.intentHash). */
  readonly intentHash: string | null;
  readonly lane: PlanStep["lane"];
  readonly estimate: StepEstimate;
  readonly candidate: ReuseCandidate | null;
  readonly policy: ReusePolicy;
  /** An input is made by a step of this run, so the hashes are provisional. */
  readonly dependent: boolean;
  readonly outputNodeId: string | null;
  /** Keys of the steps whose results this one reads. */
  readonly parents: readonly string[];
  readonly image?: ImageRecipe | undefined;
  readonly mpw?: MpwRecipe | undefined;
}

/** An image node as the planner reads it once: its request parts, and what the prompt steps of its chain need to know of it. */
export interface Consumer {
  readonly node: WorkflowNode;
  readonly sessionData: Readonly<Record<string, unknown>>;
  readonly parts: ImageRequestParts;
  /** The references the app holds for the node (not merged with the elements'), as base64. */
  readonly ownReferences: readonly string[];
  readonly elements: readonly ResolvedElement[];
  readonly verifiedParents: ReadonlyMap<string, VerifiedDerivedImage>;
}

export interface NodeChain {
  readonly chain: PromptChain | null;
  readonly selections: readonly MpwSelection[];
}

export interface Scope {
  readonly ctx: RuntimeContext;
  readonly db: Database.Database;
  readonly core: RunCore;
  readonly source: RunSource;
  readonly requestId: string;
  /** The images the target makes in this run, when the submission overrides the graph's `n` ("run the failed cells again"). */
  readonly targetCount: number | undefined;
  /** The 0-based places in the target's batch of the images `targetCount` makes again, when the submission names them. */
  readonly targetSlots?: readonly number[];
  readonly upstreamReuse: ReusePolicy;
  readonly targetReuse: ReusePolicy;
  readonly workflow: Workflow;
  readonly chains: ReadonlyMap<string, NodeChain>;
  readonly consumers: ReadonlyMap<string, Consumer>;
  readonly readDerivedOutput: ReadDerivedOutput;
  /** Keys of the nodes that become steps. */
  readonly stepKeys: ReadonlySet<string>;
  /** image node -> the result its dependents read (a planned file, or the result of an earlier success a step takes) */
  readonly produced: Map<string, string>;
  /** planned result file -> the provisional input hash of the step that writes it */
  readonly pending: Map<string, string>;
  readonly textOut: Map<string, TextOut>;
  readonly drafts: Draft[];
  readonly unchanged: UnchangedNode[];
}

export const mpwKey = (mpwNodeId: string, consumer: string): string => `${mpwNodeId}@${consumer}`;
