import { ulid } from "ulid";
import type { AttemptState, ReusePlan, RunPlan, RunState, StepState } from "../../shared/run/index.js";

export const newRunId = () => `run_${ulid()}`;
export const newStepId = () => `stp_${ulid()}`;
export const newAttemptId = () => `att_${ulid()}`;
export const newBatchId = () => `bat_${ulid()}`;
/** One row of a hold dismissal (one attempt), and the id of the one press of the user that made the rows. */
export const newDismissalId = () => `hdm_${ulid()}`;
export const newDismissalDecisionId = () => `hdd_${ulid()}`;

export interface CommitFile {
  readonly staging: string;
  readonly final: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** One published image and its sidecar. */
export interface CommitPair {
  readonly image: CommitFile;
  readonly sidecar: CommitFile;
}

/**
 * Where a result goes and what it must hash to. `image` and `sidecar` are the attempt's primary result; a call that
 * returns several images (a multimode sequence) lists the others in `extras`, in order.
 */
export interface CommitIntent extends CommitPair {
  readonly extras?: readonly CommitPair[];
}

/** A result file that belongs to an attempt besides its primary one. */
export interface ExtraResult {
  readonly filename: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * The provider's bytes, saved in the app's recovery folder (`recovery/<attemptId>/`) before the library is touched.
 * The folder is on the app-data volume, so a library that cannot be written (full, unplugged, read-only) does not
 * cost a paid result.
 */
export interface ReceivedRecord {
  readonly dir: string;
  readonly results: ReadonlyArray<{ readonly ext: string; readonly sha256: string; readonly bytes: number }>;
}

export interface RunRecord {
  readonly id: string;
  readonly requestId: string;
  readonly sessionId: string | null;
  readonly graphVersion: number | null;
  readonly mode: string;
  readonly source: "graph" | "template" | "direct";
  readonly status: RunState;
  readonly plan: RunPlan;
  readonly fingerprint: string;
  readonly spendCap: number | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
}

export interface StepRecord {
  readonly id: string;
  readonly runId: string;
  readonly ordinal: number;
  readonly nodeId: string;
  readonly nodeType: string;
  readonly typeVersion: number;
  readonly inputHash: string;
  readonly requestHash: string;
  readonly status: StepState;
  readonly reuse: ReusePlan;
  readonly reusedFromAttemptId: string | null;
  readonly latestAttemptId: string | null;
  /** The id the job events of this step are published under; null for rows written before schema 3. */
  readonly jobRequestId: string | null;
  /** Why a skipped step was not submitted. */
  readonly reasonCode: string | null;
  readonly reason: string | null;
}

export interface AttemptRecord {
  readonly id: string;
  readonly runId: string;
  readonly stepId: string;
  readonly number: number;
  readonly supersedes: string | null;
  readonly status: AttemptState;
  readonly provider: string;
  readonly model: string;
  readonly renderer: string | null;
  readonly billing: string;
  readonly supportsReconcile: boolean;
  readonly requestHash: string;
  readonly inputHash: string;
  /** What was asked for, whoever asked and however the prompt came to be: the hold of a generation intent is keyed on it. Null while it is not known yet, or on a row written before schema 6. */
  readonly intentHash: string | null;
  readonly requestSnapshot: Record<string, unknown>;
  readonly outputNodeId: string;
  readonly providerTaskId: string | null;
  readonly stage: string | null;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly resultFilename: string | null;
  readonly resultSha256: string | null;
  readonly resultBytes: number | null;
  /** What a prompt step (`mpw.enhance`) produced. Written with the state at the moment the attempt succeeds; null for an image step. */
  readonly resultText: string | null;
  /** The results after the primary one (a multimode sequence), verified together with it. */
  readonly extraResults: readonly ExtraResult[];
  readonly commitIntent: CommitIntent | null;
  /** Set once the provider's bytes are durable in the recovery folder, before they are staged in the library. */
  readonly received: ReceivedRecord | null;
  readonly ownerPid: number;
  readonly ownerInstance: string;
  /** When the owning process started (ms since the epoch), or null where it could not be read. Tells a recycled pid from the owner. */
  readonly ownerStartedAt: number | null;
  readonly createdAt: number;
  readonly submittedAt: number | null;
  readonly acceptedAt: number | null;
  readonly finishedAt: number | null;
  readonly updatedAt: number;
}

export interface StepInit {
  readonly id: string;
  readonly ordinal: number;
  readonly nodeId: string;
  readonly nodeType: string;
  readonly typeVersion: number;
  readonly inputHash: string;
  readonly requestHash: string;
  readonly reuse: ReusePlan;
  /** Set for a step that took an earlier result: no attempt is made for it. */
  readonly reusedFromAttemptId?: string | null;
  readonly jobRequestId?: string | null;
}

export interface AttemptInit {
  readonly id: string;
  readonly stepId: string;
  readonly number: number;
  readonly supersedes: string | null;
  readonly provider: string;
  readonly model: string;
  readonly renderer: string | null;
  readonly billing: string;
  readonly supportsReconcile: boolean;
  readonly requestHash: string;
  readonly inputHash: string;
  readonly intentHash?: string | null;
  readonly requestSnapshot: Record<string, unknown>;
  readonly outputNodeId: string;
  readonly ownerPid: number;
  readonly ownerInstance: string;
  readonly ownerStartedAt?: number | null;
}

/** Columns a transition may set together with the new state. */
export interface AttemptPatch {
  readonly providerTaskId?: string | null;
  readonly stage?: string | null;
  readonly reasonCode?: string | null;
  readonly reason?: string | null;
  readonly resultFilename?: string | null;
  readonly resultSha256?: string | null;
  readonly resultBytes?: number | null;
  readonly resultText?: string | null;
  readonly extraResults?: readonly ExtraResult[] | null;
  readonly commitIntent?: CommitIntent | null;
  readonly received?: ReceivedRecord | null;
  readonly ownerPid?: number;
  readonly ownerInstance?: string;
  readonly ownerStartedAt?: number | null;
}
