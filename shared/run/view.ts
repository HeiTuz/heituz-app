import type { AttemptState, RunState, StepState } from "./states.js";
import type { PlanSummary, ReusePlan, RunProvenance, StepDisposition, StepEstimate, UnchangedNode } from "./plan.js";

/** What `GET /api/runs` returns: a read model of the ledger, never the plan's request bytes. */
export const RUN_VIEW_SCHEMA_ID = "imggen2.run/1" as const;

export interface ResultView {
  readonly nodeId: string;
  readonly filename: string;
  readonly sha256: string;
  readonly bytes: number;
  /** The pixels the stored file really has; absent when they could not be measured. */
  readonly width?: number;
  readonly height?: number;
  /**
   * Where the stored file is on the disk of the server that answered, as that server found it when it answered. Absent when it
   * was not there to be found (and in a view read straight from the ledger): a client never builds this path from its own settings.
   */
  readonly path?: string;
}

export interface AttemptView {
  readonly attemptId: string;
  readonly number: number;
  readonly state: AttemptState;
  /** The earlier attempt this one was made after (an unknown or failed one), kept as evidence. */
  readonly supersedes: string | null;
  readonly provider: string;
  readonly model: string;
  readonly renderer: string | null;
  readonly providerTaskId: string | null;
  readonly stage: string | null;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly requestHash: string;
  /**
   * "Look again" can still change what is known about this attempt: it has a task the provider can be
   * asked about, a result that was received and staged but not stored, or it is still open. False for a
   * settled attempt and for an unknown one with nothing left to look at.
   */
  readonly reconcilable: boolean;
  /**
   * When the user dismissed this attempt from the list of things to check ("목록에서 지우기"), or null/absent while nobody did. The attempt itself
   * is unchanged (a dismissal is its own record in the ledger): an attempt that is later settled by a late result still carries the time it was
   * dismissed. Optional so a view built before schema 8 still reads.
   */
  readonly dismissedAt?: number | null;
  /** What the attempt is paid with ("subscription", "credits", "dev"): what a decision to ignore it may have cost. Absent on a view built before schema 8. */
  readonly billing?: string;
  readonly result: ResultView | null;
  /** The text a prompt step (`mpw.enhance`) produced; null for an image step or an attempt that has not succeeded. */
  readonly resultText: string | null;
  /** Every result of the attempt: `result` first, then the other images of a multimode call. Empty until it succeeded. */
  readonly results: readonly ResultView[];
  readonly createdAt: number;
  readonly submittedAt: number | null;
  readonly finishedAt: number | null;
}

export interface StepView {
  readonly stepId: string;
  readonly ordinal: number;
  readonly nodeId: string;
  readonly nodeType: string;
  /** The id of this step's job events (the run's request id for the target step). */
  readonly requestId: string | null;
  readonly disposition: StepDisposition;
  /** Step ids this step reads results from. */
  readonly dependsOn: readonly string[];
  readonly estimate: StepEstimate | null;
  /** Why a skipped step was not submitted (UPSTREAM_FAILED, UPSTREAM_UNKNOWN, ...). */
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly state: StepState;
  readonly inputHash: string;
  readonly reuse: ReusePlan;
  /** The text a prompt step ended with, its own or the one it took from an earlier attempt; null for an image step or a step without one. */
  readonly resultText: string | null;
  /** Set when this step took the result of an earlier succeeded attempt instead of dispatching. */
  readonly reusedFromAttemptId: string | null;
  /** What the result was made with (the request without image bytes, reference digests, MPW selection), built by the engine. Null for a step with none. */
  readonly clientSnapshot: Record<string, unknown> | null;
  readonly attempts: readonly AttemptView[];
}

export interface RunView {
  readonly schema: typeof RUN_VIEW_SCHEMA_ID;
  readonly runId: string;
  readonly requestId: string;
  readonly sessionId: string | null;
  readonly graphVersion: number | null;
  readonly mode: string;
  readonly source: "graph" | "template" | "direct";
  /** Which route made a `direct` run: the classic routes name theirs; the node route's runs have none. */
  readonly surface: "generate" | "edit" | "multimode" | "layers" | null;
  readonly state: RunState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
  /** The plan hash (what the user confirms and `expectedPlanHash` carries): the content of the plan, not its identity. */
  readonly planHash: string;
  /** Where the run came from: the workflow hash, and the template and bindings of a form run. */
  readonly provenance: RunProvenance | null;
  readonly summary: PlanSummary | null;
  readonly unchanged: readonly UnchangedNode[];
  readonly spendCap: number | null;
  readonly steps: readonly StepView[];
}
