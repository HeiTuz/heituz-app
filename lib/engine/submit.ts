import { join } from "node:path";
import type Database from "better-sqlite3";
import type { ReuseCandidate, ReusePolicy, RunRequest, Workflow } from "../../shared/index.js";
import type { RuntimeContext } from "../runtimeContext.js";
import type { KieRecovery } from "../kie/taskStore.js";
import { inspectPublished } from "../atomicPublish.js";
import { newNodeId } from "../nodeStore.js";
import type { NodeGenerateBody } from "../nodeHelpers.js";
import { checkRunGraph } from "./graphCheck.js";
import { checkCreditEstimate, checkSpendCap, estimateStep, summarizeEstimates } from "./estimate.js";
import { judgeStepHolds } from "./holds.js";
import { createRun, DIRECT_SCOPE, findSucceededByInputHash, getAttempt, getRunByJobRequestId, type NodeHold } from "./ledger.js";
import { pinLane } from "./lanePin.js";
import { isGenerationIntentKey } from "./requestIdentity.js";
import { prepareNodeStep, type PreparedNodeStep, type Rejection } from "./nodeStepPrepare.js";
import { buildRunPlan, hashStep, type BuiltPlan } from "./plan.js";
import { newAttemptId, newRunId, type AttemptRecord, type RunRecord } from "./records.js";
import type { RunCore } from "./core.js";

/**
 * Turns a request into a run in the ledger: validate the saved graph (for graph runs),
 * prepare the step without touching a provider, build the immutable plan with its hashes,
 * and commit run, step and attempt in one transaction. Nothing here sends anything to a
 * provider; the attempt it creates is `planned`.
 *
 * One node, one provider call at a time, and never a second call beside work that may have
 * been paid for: while the node's latest attempt is working, or in doubt (unknown, a task only
 * waiting to be looked up again, a result received but not yet stored), a new run is refused.
 * The one way past an attempt that is merely in doubt is the user's explicit "generate anew"
 * (`supersedesAttemptId` naming exactly that attempt); the new attempt then points at it and
 * the old one stays in the ledger, still completable. This holds for graph runs and for direct
 * runs (CLI, MCP) alike, since both are identified by session and node.
 */

export interface GraphSubmission extends RunRequest {
  readonly reuse?: ReusePolicy | undefined;
}

export interface SubmitInput {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly body: NodeGenerateBody;
  readonly requestId: string;
  /** null: a direct node run (CLI, MCP, programmatic) with no saved graph behind it. */
  readonly graph: GraphSubmission | null;
  readonly kieRecovery?: KieRecovery | undefined;
  /** Stored with the attempt and returned by the run view; never interpreted. */
  readonly clientSnapshot?: Record<string, unknown> | undefined;
  /** The user's explicit decision to generate again although this attempt of the node is in doubt. */
  readonly supersedesAttemptId?: string | undefined;
  /** Records a task the provider already accepted (a KIE receipt that predates the ledger); never refused for the node's sake. */
  readonly adoptsAcceptedTask?: boolean | undefined;
}

export type SubmitOutcome =
  | { readonly kind: "rejected"; readonly rejection: Rejection }
  | { readonly kind: "duplicate"; readonly run: RunRecord; readonly sameRequest: boolean }
  | { readonly kind: "busy"; readonly open: { runId: string; requestId: string }; readonly hold: NodeHold }
  | { readonly kind: "uncertain"; readonly hold: NodeHold }
  | { readonly kind: "created"; readonly run: RunRecord; readonly attempt: AttemptRecord | null; readonly step: PreparedNodeStep; readonly built: BuiltPlan };

/** The 409 a node hold is answered with. `RUN_STEP_UNCERTAIN` carries what the client needs to offer "look again" or "generate anew". */
export function holdRejection(outcome: { readonly kind: "busy" | "uncertain"; readonly hold: NodeHold; readonly nodeId?: string }): Rejection {
  const { hold } = outcome;
  const details = { runId: hold.runId, requestId: hold.requestId, attemptId: hold.attemptId, state: hold.state, stage: hold.stage, reconcilable: hold.reconcilable,
    ...(outcome.nodeId ? { nodeId: outcome.nodeId } : {}) };
  return outcome.kind === "busy"
    ? { status: 409, body: { error: { code: "RUN_STEP_IN_PROGRESS", message: "This node already has a generation in progress", details } } }
    : { status: 409, body: { error: { code: "RUN_STEP_UNCERTAIN",
      message: "An earlier generation of this node may have finished and been billed; look at it again, or generate anew explicitly", details } } };
}

function rejectedGraph(error: { status: number; code: string; message: string; details?: Record<string, unknown> | undefined }): SubmitOutcome {
  return { kind: "rejected", rejection: { status: error.status, body: { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } } } };
}

async function verifiedCandidate(ctx: RuntimeContext, core: RunCore, inputHash: string): Promise<ReuseCandidate | null> {
  const found = findSucceededByInputHash(core.db, inputHash);
  if (!found?.resultFilename || !found.resultSha256) return null;
  const published = await inspectPublished(join(ctx.config.storage.generatedDir, found.resultFilename));
  if (published?.sha256 !== found.resultSha256) return null;
  return { attemptId: found.id, resultNodeId: found.outputNodeId, resultFilename: found.resultFilename, resultSha256: found.resultSha256 };
}

function requestSnapshot(built: BuiltPlan, lane: BuiltPlan["plan"]["steps"][number]["lane"], nodeId: string,
  client: Record<string, unknown> | undefined): Record<string, unknown> {
  return { schema: "imggen2.attempt-request/1", nodeId, inputHash: built.inputHash, requestHash: built.requestHash,
    lane, params: built.params, inputs: built.inputs, ...(client ? { client } : {}) };
}

interface NodeScope {
  readonly sessionId: string;
  readonly nodeId: string;
}

/**
 * The (session, node) a run occupies, or null for a direct run with nothing to lock on. A direct run needs a session
 * and a client node id, as before; one that names a generation intent key (`gi-...`, see requestIdentity.ts) needs no
 * session and is locked under DIRECT_SCOPE: every run of the same intent is one node. Other session-less ids ("n1")
 * stay unlocked, so unrelated callers cannot collide on a common name.
 */
function nodeScope(input: SubmitInput, step: PreparedNodeStep, nodeId: string): NodeScope | null {
  if (input.graph) return { sessionId: input.graph.sessionId, nodeId };
  if (!step.clientNodeId) return null;
  if (step.sessionId) return { sessionId: step.sessionId, nodeId: step.clientNodeId };
  return isGenerationIntentKey(step.clientNodeId) ? { sessionId: DIRECT_SCOPE, nodeId: step.clientNodeId } : null;
}

export function insertPlannedRun(core: RunCore, input: SubmitInput, step: PreparedNodeStep, built: BuiltPlan, nodeId: string): SubmitOutcome {
  const db: Database.Database = core.db;
  const scope = nodeScope(input, step, nodeId);
  return db.transaction((): SubmitOutcome => {
    const existing = getRunByJobRequestId(db, input.requestId);
    if (existing) return { kind: "duplicate", run: existing, sameRequest: existing.fingerprint === built.fingerprint };
    const planStep = built.plan.steps[0]!;
    const reused = planStep.reuse.applied ? planStep.reuse.candidate : null;
    // A run that takes an earlier result calls no provider, so it is not held back by anything.
    const verdict = reused || input.adoptsAcceptedTask ? ({ kind: "free", supersedes: null } as const) : judgeStepHolds(db, {
      node: scope ? { scope: scope.sessionId, nodeId: scope.nodeId } : null,
      intent: { scope: scope?.sessionId ?? step.sessionId ?? DIRECT_SCOPE, hash: planStep.intentHash ?? built.inputHash },
      supersedesAttemptId: input.supersedesAttemptId });
    if (verdict.kind === "busy") return { kind: "busy", open: { runId: verdict.hold.runId, requestId: verdict.hold.requestId }, hold: verdict.hold };
    if (verdict.kind === "uncertain") return { kind: "uncertain", hold: verdict.hold };
    const attemptId = newAttemptId();
    const run = createRun(db, {
      runId: newRunId(), requestId: input.requestId, plan: built.plan, fingerprint: built.fingerprint,
      steps: [{ id: built.stepId, ordinal: 0, nodeId, nodeType: planStep.nodeType, typeVersion: planStep.typeVersion,
        inputHash: built.inputHash, requestHash: built.requestHash, reuse: planStep.reuse, reusedFromAttemptId: reused?.attemptId ?? null,
        jobRequestId: planStep.jobRequestId }],
      attempts: reused ? [] : [{ id: attemptId, stepId: built.stepId, number: 1, supersedes: verdict.supersedes, intentHash: planStep.intentHash ?? built.inputHash,
        provider: planStep.lane.provider, model: planStep.lane.model, renderer: planStep.lane.renderer, billing: planStep.lane.billing,
        supportsReconcile: planStep.lane.supportsReconcile, requestHash: built.requestHash, inputHash: built.inputHash,
        requestSnapshot: requestSnapshot(built, planStep.lane, nodeId, input.clientSnapshot), outputNodeId: planStep.outputNodeId ?? newNodeId(),
        ownerPid: process.pid, ownerInstance: core.instanceId, ownerStartedAt: core.ownerStartedAt }],
    });
    return { kind: "created", run, attempt: reused ? null : getAttempt(db, attemptId), step, built };
  }).immediate();
}

/** Validates, prepares and plans one node run, then commits it as `planned`. May throw (a missing input file). */
export async function submitNodeRun(input: SubmitInput): Promise<SubmitOutcome> {
  const { ctx, core, graph } = input;
  let workflow: Workflow | null = null;
  if (graph) {
    const checked = checkRunGraph(ctx, graph);
    if (checked.ok === false) return rejectedGraph(checked.error);
    workflow = checked.workflow;
  }
  const prepared = await prepareNodeStep(ctx, input.body, { requestId: input.requestId, kieRecovery: input.kieRecovery });
  if (prepared.ok === false) return { kind: "rejected", rejection: prepared.rejection };
  const step = prepared.step;
  const nodeId = graph ? graph.targets[0]! : (step.clientNodeId ?? input.requestId);
  const scope = nodeScope(input, step, nodeId);
  // An owner that died after the last sweep must not keep the node busy until the next one.
  if (scope && !input.adoptsAcceptedTask) await core.settleDeadOwnersOfNode(scope.sessionId, scope.nodeId);
  const lane = pinLane(ctx, { provider: step.provider, model: step.model, imageToolModel: step.imageToolModel });
  const reuse: ReusePolicy = graph?.reuse ?? "never";
  const hashed = hashStep(step, nodeId, workflow);
  const candidate = reuse === "if-same-input" ? await verifiedCandidate(ctx, core, hashed.inputHash) : null;
  const estimate = estimateStep(ctx, lane, { model: step.model, size: step.size, quality: step.quality, inputImages: step.inputImageCount, promptChars: step.generationPrompt.length });
  const spendCap = graph?.spendCap ?? null;
  const violation = candidate ? null : (checkCreditEstimate(lane, estimate) ?? checkSpendCap(spendCap, summarizeEstimates([estimate])));
  if (violation) {
    return { kind: "rejected", rejection: { status: 422, body: { error: { code: violation.code, message: violation.message,
      details: { spendCap, steps: [{ nodeId, estimate }] } } } } };
  }
  const built = buildRunPlan({ source: graph ? "graph" : "direct", sessionId: graph?.sessionId ?? step.sessionId, graphVersion: graph?.graphVersion ?? null,
    mode: "node", targets: [nodeId], spendCap, nodeId, step, lane, reuse, candidate, workflow, hashed,
    jobRequestId: input.requestId, estimate, outputNodeId: newNodeId() });
  return insertPlannedRun(core, input, step, built, nodeId);
}
