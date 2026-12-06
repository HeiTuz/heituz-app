import type Database from "better-sqlite3";
import { RUN_VIEW_SCHEMA_ID, type AttemptView, type PlanStep, type RunView, type StepView } from "../../shared/run/index.js";
import { dismissalResolver, type DismissalResolver } from "./holdDismissals.js";
import { getAttempt, getRun, listAttempts, listSteps } from "./ledger.js";
import type { AttemptRecord, RunRecord, StepRecord } from "./records.js";

const SETTLED: readonly string[] = ["succeeded", "failed", "canceled"];

export function isReconcilable(attempt: AttemptRecord): boolean {
  if (SETTLED.includes(attempt.status) || attempt.status === "awaiting_user") return false;
  if (attempt.status !== "unknown") return true;
  return attempt.commitIntent !== null || attempt.received !== null;
}

function attemptView(attempt: AttemptRecord, dismissedAt: DismissalResolver): AttemptView {
  const result = attempt.resultFilename && attempt.resultSha256 && attempt.status === "succeeded"
    ? { nodeId: attempt.outputNodeId, filename: attempt.resultFilename, sha256: attempt.resultSha256, bytes: attempt.resultBytes ?? 0 }
    : null;
  const results = result ? [result, ...attempt.extraResults.map((extra) => ({ nodeId: attempt.outputNodeId, filename: extra.filename, sha256: extra.sha256, bytes: extra.bytes }))] : [];
  return {
    attemptId: attempt.id, number: attempt.number, state: attempt.status, supersedes: attempt.supersedes,
    provider: attempt.provider, model: attempt.model, renderer: attempt.renderer,
    providerTaskId: attempt.providerTaskId, stage: attempt.stage, reasonCode: attempt.reasonCode,
    reason: attempt.reason, requestHash: attempt.requestHash, reconcilable: isReconcilable(attempt), dismissedAt: dismissedAt(attempt.id), billing: attempt.billing, result, results,
    resultText: attempt.status === "succeeded" ? attempt.resultText : null, createdAt: attempt.createdAt,
    submittedAt: attempt.submittedAt, finishedAt: attempt.finishedAt,
  };
}

function clientSnapshotOf(attempts: readonly AttemptRecord[]): Record<string, unknown> | null {
  const snapshot = attempts[0]?.requestSnapshot.client;
  return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : null;
}

function stepView(step: StepRecord, attempts: readonly AttemptRecord[], planned: PlanStep | undefined, textOf: TextResolver, dismissedAt: DismissalResolver): StepView {
  const own = attempts.filter((attempt) => attempt.stepId === step.id);
  return {
    stepId: step.id, ordinal: step.ordinal, nodeId: step.nodeId, nodeType: step.nodeType, state: step.status, inputHash: step.inputHash,
    requestId: step.jobRequestId ?? planned?.jobRequestId ?? null,
    disposition: step.reusedFromAttemptId ? "reuse" : (planned?.disposition ?? "run"),
    dependsOn: planned?.dependsOn ?? [], estimate: planned?.estimate ?? null,
    reasonCode: step.reasonCode, reason: step.reason,
    reuse: step.reuse, reusedFromAttemptId: step.reusedFromAttemptId,
    resultText: step.status !== "succeeded" ? null : (step.reusedFromAttemptId ? textOf(step.reusedFromAttemptId) : (own.find((attempt) => attempt.status === "succeeded")?.resultText ?? null)),
    clientSnapshot: clientSnapshotOf(own), attempts: own.map((attempt) => attemptView(attempt, dismissedAt)),
  };
}

/** The text of an attempt that is not part of the run (a step that took an earlier one). */
export type TextResolver = (attemptId: string) => string | null;
export const NO_TEXT: TextResolver = () => null;

/**
 * Both resolvers are required, with no default: a view built without the dismissal lookup would show a hold that the gates no longer
 * see ("something to check" on screen, nothing in the way on the server). `dismissalResolver(db, attempts)` is what every caller with a database passes.
 */
export function toRunView(run: RunRecord, steps: readonly StepRecord[], attempts: readonly AttemptRecord[], textOf: TextResolver, dismissedAt: DismissalResolver): RunView {
  const planned = new Map((run.plan.steps ?? []).map((step) => [step.stepId, step] as const));
  return {
    schema: RUN_VIEW_SCHEMA_ID, runId: run.id, requestId: run.requestId, sessionId: run.sessionId,
    graphVersion: run.graphVersion, mode: run.mode, source: run.source, surface: run.plan.surface ?? null, state: run.status,
    createdAt: run.createdAt, updatedAt: run.updatedAt, finishedAt: run.finishedAt,
    planHash: run.plan.planHash ?? run.fingerprint, provenance: run.plan.provenance ?? null, summary: run.plan.summary ?? null, unchanged: run.plan.unchanged ?? [], spendCap: run.spendCap,
    steps: steps.map((step) => stepView(step, attempts, planned.get(step.id), textOf, dismissedAt)),
  };
}

export function buildRunView(db: Database.Database, runId: string): RunView | null {
  const run = getRun(db, runId);
  if (!run) return null;
  const attempts = listAttempts(db, { runId });
  return toRunView(run, listSteps(db, runId), attempts, textResolver(db), dismissalResolver(db, attempts));
}

export function textResolver(db: Database.Database): TextResolver {
  return (attemptId) => getAttempt(db, attemptId)?.resultText ?? null;
}

/**
 * What a request answers when its id already belongs to the same run: the run as the ledger has it and, if it
 * succeeded, the stored result. Nothing is sent to a provider; asking again is how a client finds out how it ended.
 */
export function replayBody(db: Database.Database, run: RunRecord): Record<string, unknown> {
  const attempts = listAttempts(db, { runId: run.id });
  const view = toRunView(run, listSteps(db, run.id), attempts, textResolver(db), dismissalResolver(db, attempts));
  const result = view.steps[0]?.attempts.find((attempt) => attempt.state === "succeeded")?.result ?? null;
  // `ok` says whether the result exists; a 200 here means "this is the run", not "it succeeded".
  return { ok: result !== null, requestId: run.requestId, runId: run.id, state: run.status, deduplicated: true,
    ...(result ? { result: { nodeId: result.nodeId, filename: result.filename, url: `/generated/${result.filename}` } } : {}), run: view };
}
