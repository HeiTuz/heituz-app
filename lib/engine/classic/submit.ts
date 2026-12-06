import type Database from "better-sqlite3";
import { RUN_PLAN_SCHEMA_ID, type PinnedLane, type PlanInput, type PlanStep, type RunPlan, type StepEstimate } from "../../../shared/index.js";
import { newNodeId } from "../../nodeStore.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import type { RunCore } from "../core.js";
import { estimateStep, summarizeEstimates } from "../estimate.js";
import { computePlanHash, NODE_STEP_TYPE } from "../plan.js";
import { hashCanonical } from "../hash.js";
import {
  chainTips, createRun, DIRECT_SCOPE, findIntentHolds, findOpenSupersedersOfAttempts, findUncertainHolds, getRunByIdempotencyKey, getRunByJobRequestId, isStepJobRequestId, listAttempts, listSteps,
  type NodeHold,
} from "../ledger.js";
import { newAttemptId, newRunId, newStepId, type AttemptRecord, type RunRecord, type StepRecord } from "../records.js";
import { classicIntentKey, type ClassicSurface } from "./intent.js";
import { validateFailedRetry } from "./retryFailed.js";
import { classicOutputOptions } from "./outputOptions.js";

/**
 * Turns a classic request (generate, edit, multimode) into a run in the ledger, before any provider is called.
 *
 * What a run looks like:
 *   generate   one step per requested image (`n`), each its own provider call and its own attempt
 *   edit       one step, one attempt
 *   multimode  one step, one attempt: one call that returns a sequence of images (they are that attempt's results)
 *   layers     one step, one attempt: one call that returns a picture's base image and its layers (the same kind of result as a sequence)
 *
 * Every step is the same "node" to the ledger: the request's intent key (see intent.ts), under the request's session or
 * the sessionless scope. That is what the hold is keyed on. A new request whose intent has an attempt that may have been
 * billed and is not known to have ended is refused (`uncertain`) unless it names every such attempt in
 * `supersedesAttemptIds`: the user's explicit "generate anew". Work that is merely in progress holds nothing, so two
 * clicks of Generate still make two images, as they always did.
 *
 * A request that is already in the ledger - the same request id, or the same Idempotency-Key - is a repeat: it is
 * answered from the ledger and nothing is sent. The same id or key with a different request is a conflict.
 */

/**
 * A generate request is an `image.generate` step: the same thing the form and a graph node ask for, with the same hashes when
 * the provider request is the same. Edit (a mask, a different wire) and multimode (one call, a sequence of images, parts that may
 * arrive or not) are not that step and keep their own types.
 */
export const CLASSIC_NODE_TYPE: Readonly<Record<ClassicSurface, string>> = {
  generate: NODE_STEP_TYPE, edit: "classic.edit", multimode: "classic.multimode", layers: "classic.layers",
};
export const CLASSIC_TYPE_VERSION = 1;

export interface ClassicSubmitInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly surface: ClassicSurface;
  readonly body: Record<string, unknown>;
  readonly requestId: string;
  readonly idempotencyKey: string | null;
  readonly sessionId: string | null;
  /** How many provider calls: `n` for generate, 1 otherwise. */
  readonly count: number;
  readonly lane: PinnedLane;
  /** What decides the result besides the inputs (model, size, quality, moderation, format, prompt mode, ...). */
  readonly params: Record<string, unknown>;
  /**
   * The parameters in the shape the request had before its wish was recorded (generate only). They reproduce the old intent key, which
   * a database from that version still holds its unfinished attempts under.
   */
  readonly legacyParams?: Record<string, unknown> | undefined;
  readonly inputs: readonly PlanInput[];
  readonly size: string;
  /** The attempts the user chose to generate anew over; the new steps replace the holds found, in order. */
  readonly supersedes: readonly string[];
  readonly clientSnapshot?: Record<string, unknown> | undefined;
  /** A KIE receipt that predates the ledger is being recorded: the task is already paid for, nothing is held back for it. */
  readonly adoptsAcceptedTask?: boolean | undefined;
}

export type ClassicConflict = "REQUEST_ID_CONFLICT" | "IDEMPOTENCY_KEY_CONFLICT";

export type ClassicSubmitOutcome =
  | { readonly kind: "duplicate"; readonly run: RunRecord; readonly conflict: ClassicConflict | null }
  | { readonly kind: "uncertain"; readonly holds: readonly NodeHold[]; readonly intentKey: string; readonly reason: "unresolved" | "too-few-steps" | "superseder-running" }
  | { readonly kind: "id-conflict"; readonly jobRequestId: string }
  | { readonly kind: "created"; readonly run: RunRecord; readonly steps: StepRecord[]; readonly attempts: AttemptRecord[]; readonly intentKey: string };

/** The job id of the n-th step: the request's own id for the first, `<id>.<n>` after it (events stay under the request id). */
export const classicStepJobId = (requestId: string, ordinal: number): string => (ordinal === 0 ? requestId : `${requestId}.${ordinal}`);

export function classicScopeSession(sessionId: string | null): string {
  return sessionId ?? DIRECT_SCOPE;
}

interface BuiltClassicPlan {
  readonly plan: RunPlan;
  readonly stepIds: string[];
  readonly outputIds: string[];
  readonly inputHash: string;
  readonly requestHash: string;
  readonly fingerprint: string;
  readonly estimate: StepEstimate;
}

/** The two hashes of a classic request, by the same formulas a graph step uses (see plan.ts), so the same provider request has the same hash. */
function classicHashes(input: ClassicSubmitInput): { inputHash: string; requestHash: string } {
  const nodeType = CLASSIC_NODE_TYPE[input.surface];
  const bindable = input.inputs.map(({ port, index, type, sha256, pendingFrom }) => ({ port, index, type, sha256, pendingFrom }));
  const { outputCompression } = classicOutputOptions(input.body);
  const params = outputCompression === undefined ? input.params : { ...input.params, outputCompression };
  return {
    inputHash: hashCanonical({ nodeType, typeVersion: CLASSIC_TYPE_VERSION, params, inputs: bindable }),
    requestHash: hashCanonical({ lane: { provider: input.lane.provider, model: input.lane.model, renderer: input.lane.renderer }, params, inputs: bindable }),
  };
}

/** A generate request's node id in the ledger is its wish: `gi-` and the start of the hash, so the same wish is the same node whoever asks. */
export const generateIntentKey = (inputHash: string): string => `gi-${inputHash.slice(0, 32)}`;

function buildClassicPlan(input: ClassicSubmitInput, intentKey: string, estimate: StepEstimate, hashes: { inputHash: string; requestHash: string }): BuiltClassicPlan {
  const nodeType = CLASSIC_NODE_TYPE[input.surface];
  const { inputHash, requestHash } = hashes;
  const stepIds = Array.from({ length: input.count }, () => newStepId());
  const outputIds = Array.from({ length: input.count }, () => newNodeId());
  const steps: PlanStep[] = stepIds.map((stepId, ordinal) => ({
    stepId, ordinal, jobRequestId: classicStepJobId(input.requestId, ordinal), disposition: "run", dependsOn: [], inputsFinal: true,
    outputNodeId: outputIds[ordinal]!, estimate, nodeId: intentKey, nodeType, typeVersion: CLASSIC_TYPE_VERSION, inputHash, requestHash, intentHash: inputHash,
    inputs: input.inputs, lane: input.lane, reuse: { policy: "never", candidate: null, applied: false },
  }));
  const plan: RunPlan = {
    schema: RUN_PLAN_SCHEMA_ID, planHash: computePlanHash({ steps, unchanged: [] }), source: "direct", surface: input.surface, sessionId: input.sessionId, graphVersion: null, mode: "node",
    targets: [intentKey], spendCap: null, upstreamReuse: null, unchanged: [],
    summary: { run: input.count, reuse: 0, unchanged: 0, estimate: summarizeEstimates(Array.from({ length: input.count }, () => estimate)) },
    steps,
  };
  // The fingerprint says what was asked for - intent and count - and nothing about who asked or under which id.
  const fingerprint = hashCanonical({ v: 1, surface: input.surface, sessionId: input.sessionId, intent: intentKey, count: input.count });
  return { plan, stepIds, outputIds, inputHash, requestHash, fingerprint, estimate };
}

function existingRun(db: Database.Database, input: ClassicSubmitInput, fingerprint: string): ClassicSubmitOutcome | null {
  if (input.idempotencyKey) {
    const byKey = getRunByIdempotencyKey(db, input.idempotencyKey);
    if (byKey) return { kind: "duplicate", run: byKey, conflict: byKey.fingerprint === fingerprint ? null : "IDEMPOTENCY_KEY_CONFLICT" };
  }
  const byId = getRunByJobRequestId(db, input.requestId);
  if (byId) return { kind: "duplicate", run: byId, conflict: byId.fingerprint === fingerprint ? null : "REQUEST_ID_CONFLICT" };
  return null;
}

/**
 * The attempts in doubt that a generate request is held by: those of its wish, and those a database from before the wish was
 * recorded still holds under the request's old key (the attempt has no intent hash there). Without the second, upgrading would
 * quietly free every request that was in doubt at that moment.
 */
function generateDoubts(db: Database.Database, scope: string, inputHash: string, input: ClassicSubmitInput): NodeHold[] {
  const doubts = new Map<string, NodeHold>();
  for (const hold of findIntentHolds(db, scope, inputHash)) doubts.set(hold.attemptId, hold);
  if (input.legacyParams) for (const hold of findUncertainHolds(db, scope, classicIntentKey("generate", input.body, input.legacyParams))) doubts.set(hold.attemptId, hold);
  return [...doubts.values()];
}

/** The holds that stand in the way of this request, or null when it may go ahead (every one is named, and there are steps to replace them). */
function blockingHolds(holds: readonly NodeHold[], input: ClassicSubmitInput): "unresolved" | "too-few-steps" | null {
  if (holds.some((hold) => !input.supersedes.includes(hold.attemptId))) return "unresolved";
  return holds.length > input.count ? "too-few-steps" : null;
}

function toAttemptInit(core: RunCore, input: ClassicSubmitInput, built: BuiltClassicPlan, ordinal: number, supersedes: string | null, intentKey: string) {
  const lane = input.lane;
  const snapshot = { schema: "imggen2.attempt-request/1", nodeId: intentKey, inputHash: built.inputHash, requestHash: built.requestHash,
    lane, params: input.params, inputs: input.inputs, ...(input.clientSnapshot ? { client: input.clientSnapshot } : {}) };
  return { id: newAttemptId(), stepId: built.stepIds[ordinal]!, number: 1, supersedes, provider: lane.provider, model: lane.model,
    renderer: lane.renderer, billing: lane.billing, supportsReconcile: lane.supportsReconcile, requestHash: built.requestHash,
    inputHash: built.inputHash, intentHash: built.inputHash, requestSnapshot: snapshot, outputNodeId: built.outputIds[ordinal]!, ownerPid: process.pid, ownerInstance: core.instanceId,
    ownerStartedAt: core.ownerStartedAt };
}

function insertClassicRun(core: RunCore, input: ClassicSubmitInput, built: BuiltClassicPlan, intentKey: string): ClassicSubmitOutcome {
  const db = core.db;
  return db.transaction((): ClassicSubmitOutcome => {
    const repeat = existingRun(db, input, built.fingerprint);
    if (repeat) return repeat;
    for (let ordinal = 0; ordinal < input.count; ordinal += 1) {
      const jobId = classicStepJobId(input.requestId, ordinal);
      if (ordinal > 0 && isStepJobRequestId(db, jobId)) return { kind: "id-conflict", jobRequestId: jobId };
    }
    // A generate request is held by its wish (any surface in the scope that asked for the same thing); the others by their own intent key.
    const scope = classicScopeSession(input.sessionId);
    const doubts = input.surface === "generate" ? generateDoubts(db, scope, built.inputHash, input) : findUncertainHolds(db, scope, intentKey);
    const holds = input.adoptsAcceptedTask ? [] : chainTips(db, doubts).filter((hold) => hold.runId !== input.body.retryFailedRunId);
    const blocked = blockingHolds(holds, input);
    if (blocked) return { kind: "uncertain", holds, intentKey, reason: blocked };
    // A decision over an attempt accepts one more call. While that call is still running the attempt is not free to be decided over again.
    const running = findOpenSupersedersOfAttempts(db, holds.map((hold) => hold.attemptId));
    if (running.length > 0) return { kind: "uncertain", holds: running, intentKey, reason: "superseder-running" };
    const attempts = Array.from({ length: input.count }, (_, ordinal) => toAttemptInit(core, input, built, ordinal, holds[ordinal]?.attemptId ?? null, intentKey));
    const nodeType = CLASSIC_NODE_TYPE[input.surface];
    const run = createRun(db, {
      runId: newRunId(), requestId: input.requestId, plan: built.plan, fingerprint: built.fingerprint, idempotencyKey: input.idempotencyKey,
      steps: built.stepIds.map((id, ordinal) => ({ id, ordinal, nodeId: intentKey, nodeType, typeVersion: CLASSIC_TYPE_VERSION,
        inputHash: built.inputHash, requestHash: built.requestHash, reuse: built.plan.steps[ordinal]!.reuse, jobRequestId: classicStepJobId(input.requestId, ordinal) })),
      attempts,
    });
    return { kind: "created", run, steps: listSteps(db, run.id), attempts: listAttempts(db, { runId: run.id }), intentKey };
  }).immediate();
}

/** Validates nothing about the request itself (the routes did) and commits the run as `planned`. Nothing here calls a provider. */
export async function submitClassicRun(input: ClassicSubmitInput): Promise<ClassicSubmitOutcome> {
  const hashes = classicHashes(input);
  validateFailedRetry(input, hashes.requestHash);
  const intentKey = input.surface === "generate" ? generateIntentKey(hashes.inputHash) : classicIntentKey(input.surface, input.body, input.params);
  // An owner that died after the last sweep must not leave the intent's attempts half-open: settle them first, so the hold sees the truth.
  if (!input.adoptsAcceptedTask) await input.core.settleDeadOwnersOfNode(classicScopeSession(input.sessionId), intentKey);
  // The images that go with the request (a KIE edit bills each one); the prompt is not one.
  const estimate = estimateStep(input.ctx, input.lane, { model: String(input.params.model ?? ""), size: input.size,
    inputImages: input.inputs.filter((entry) => entry.type === "image").length });
  return insertClassicRun(input.core, input, buildClassicPlan(input, intentKey, estimate, hashes), intentKey);
}
