import type Database from "better-sqlite3";
import {
  canTransition, isTerminalAttemptState, isTerminalRunState, runStateFromSteps, UNKNOWN_BLOCK_REASONS,
  type AttemptState, type RunPlan, type RunState, type SkipReason,
} from "../../shared/run/index.js";
import { activeDismissalSql } from "./holdDismissals.js";
import { toAttempt, toRun, toStep, type AttemptRow, type RunRow, type StepRow } from "./ledgerRows.js";
import type { AttemptInit, AttemptPatch, AttemptRecord, RunRecord, StepInit, StepRecord } from "./records.js";

/**
 * The execution ledger. Every method is synchronous (better-sqlite3), so "committed" means
 * the row is in the database file's WAL before the call returns - which is what lets the
 * engine write an attempt BEFORE the first network byte and trust it afterwards.
 */

export interface CreateRunInput {
  readonly runId: string;
  readonly requestId: string;
  readonly plan: RunPlan;
  readonly fingerprint: string;
  readonly steps: readonly StepInit[];
  readonly attempts: readonly AttemptInit[];
  /** The key a client named the request with (the classic routes' Idempotency-Key); unique across runs. */
  readonly idempotencyKey?: string | null;
  readonly now?: number;
}

/**
 * The "session" of a direct run that names a node (a client id of its own) but no saved session: such runs have no
 * session id in the ledger, and this stands in for it when the node is looked up, so the node lock applies to them too.
 */
export const DIRECT_SCOPE = "";

const OPEN_STATES: readonly AttemptState[] = ["planned", "submitting", "accepted", "awaiting_user"];

export class LedgerConflictError extends Error {
  constructor(readonly code: "REQUEST_ID_EXISTS" | "TRANSITION_REFUSED", message: string) { super(message); }
}

export function createRun(db: Database.Database, input: CreateRunInput): RunRecord {
  const now = input.now ?? Date.now();
  const reusedAll = input.steps.length > 0 && input.steps.every((step) => step.reusedFromAttemptId);
  const status: RunState = reusedAll ? "succeeded" : "planned";
  db.transaction(() => {
    db.prepare(`INSERT INTO runs (id, request_id, session_id, graph_version, mode, source, status, plan, fingerprint,
      spend_cap, created_at, updated_at, finished_at, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.runId, input.requestId, input.plan.sessionId, input.plan.graphVersion, input.plan.mode,
        input.plan.source, status, JSON.stringify(input.plan), input.fingerprint, input.plan.spendCap, now, now,
        reusedAll ? now : null, input.idempotencyKey ?? null);
    for (const step of input.steps) insertStep(db, input.runId, step, now);
    for (const attempt of input.attempts) insertAttempt(db, input.runId, attempt, now);
  })();
  return getRun(db, input.runId)!;
}

function insertStep(db: Database.Database, runId: string, step: StepInit, now: number): void {
  const reused = step.reusedFromAttemptId ?? null;
  db.prepare(`INSERT INTO run_steps (id, run_id, ordinal, node_id, node_type, type_version, input_hash, request_hash,
    status, reuse, reused_from_attempt_id, latest_attempt_id, job_request_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
    .run(step.id, runId, step.ordinal, step.nodeId, step.nodeType, step.typeVersion, step.inputHash,
      step.requestHash, reused ? "succeeded" : "planned", JSON.stringify(step.reuse), reused, step.jobRequestId ?? null, now, now);
}

function insertAttempt(db: Database.Database, runId: string, attempt: AttemptInit, now: number): void {
  db.prepare(`INSERT INTO attempts (id, run_id, step_id, number, supersedes_attempt_id, status, provider, model,
    renderer, billing, supports_reconcile, request_hash, input_hash, intent_hash, request_snapshot, output_node_id, owner_pid,
    owner_instance, owner_started_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(attempt.id, runId, attempt.stepId, attempt.number, attempt.supersedes, attempt.provider, attempt.model,
      attempt.renderer, attempt.billing, attempt.supportsReconcile ? 1 : 0, attempt.requestHash, attempt.inputHash, attempt.intentHash ?? null,
      JSON.stringify(attempt.requestSnapshot), attempt.outputNodeId, attempt.ownerPid, attempt.ownerInstance,
      attempt.ownerStartedAt ?? null, now, now);
  db.prepare("UPDATE run_steps SET latest_attempt_id = ?, updated_at = ? WHERE id = ?").run(attempt.id, now, attempt.stepId);
}

export function getRun(db: Database.Database, runId: string): RunRecord | null {
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
  return row ? toRun(row) : null;
}

export function getRunByRequestId(db: Database.Database, requestId: string): RunRecord | null {
  const row = db.prepare("SELECT * FROM runs WHERE request_id = ?").get(requestId) as RunRow | undefined;
  return row ? toRun(row) : null;
}

/** The run a client's idempotency key names, if one was recorded. */
export function getRunByIdempotencyKey(db: Database.Database, key: string): RunRecord | null {
  const row = db.prepare("SELECT * FROM runs WHERE idempotency_key = ?").get(key) as RunRow | undefined;
  return row ? toRun(row) : null;
}

/** The run a request id belongs to, whether it is the run's own id or the job id of one of its steps. */
export function getRunByJobRequestId(db: Database.Database, requestId: string): RunRecord | null {
  const own = getRunByRequestId(db, requestId);
  if (own) return own;
  const row = db.prepare(`SELECT r.* FROM runs r JOIN run_steps s ON s.run_id = r.id WHERE s.job_request_id = ? LIMIT 1`)
    .get(requestId) as RunRow | undefined;
  return row ? toRun(row) : null;
}

/** True when this id is already a step's job id of some run (a new run may not take it as its own). */
export function isStepJobRequestId(db: Database.Database, requestId: string): boolean {
  return db.prepare("SELECT 1 FROM run_steps WHERE job_request_id = ? LIMIT 1").get(requestId) !== undefined;
}

export function listSteps(db: Database.Database, runId: string): StepRecord[] {
  return (db.prepare("SELECT * FROM run_steps WHERE run_id = ? ORDER BY ordinal").all(runId) as StepRow[]).map(toStep);
}

export function listAttempts(db: Database.Database, filter: { runId?: string; stepId?: string }): AttemptRecord[] {
  const column = filter.stepId ? "step_id" : "run_id";
  const value = filter.stepId ?? filter.runId ?? "";
  return (db.prepare(`SELECT * FROM attempts WHERE ${column} = ? ORDER BY number, created_at`).all(value) as AttemptRow[]).map(toAttempt);
}

export function getAttempt(db: Database.Database, attemptId: string): AttemptRecord | null {
  const row = db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

/** The job id of the step an attempt belongs to (the run's own request id for a row written before schema 3). */
export function jobRequestIdOfAttempt(db: Database.Database, attemptId: string): string | null {
  const row = db.prepare(`SELECT COALESCE(s.job_request_id, r.request_id) AS id FROM attempts a JOIN run_steps s ON s.id = a.step_id
    JOIN runs r ON r.id = a.run_id WHERE a.id = ?`).get(attemptId) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * The run a job id belongs to and the attempt of the step that job id names. In a run of several steps the
 * run's latest attempt is some other step's, so anything that is handed a job id (a KIE receipt, a node's
 * "check again") must come through here. A row without job ids is a single-step run: its one attempt.
 */
export function attemptOfJobRequest(db: Database.Database, requestId: string): { run: RunRecord; attempt: AttemptRecord | null } | null {
  const run = getRunByJobRequestId(db, requestId);
  if (!run) return null;
  const step = listSteps(db, run.id).find((entry) => entry.jobRequestId === requestId);
  if (step) return { run, attempt: step.latestAttemptId ? getAttempt(db, step.latestAttemptId) : null };
  return { run, attempt: latestAttemptOfRun(db, run.id) };
}

export function latestAttemptOfRun(db: Database.Database, runId: string): AttemptRecord | null {
  const row = db.prepare("SELECT * FROM attempts WHERE run_id = ? ORDER BY created_at DESC, number DESC LIMIT 1").get(runId) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

const PATCH_COLUMNS: Record<keyof AttemptPatch, string> = {
  providerTaskId: "provider_task_id", stage: "stage", reasonCode: "reason_code", reason: "reason",
  resultFilename: "result_filename", resultSha256: "result_sha256", resultBytes: "result_bytes", resultText: "result_text",
  extraResults: "extra_results", commitIntent: "commit_intent", received: "received",
  ownerPid: "owner_pid", ownerInstance: "owner_instance", ownerStartedAt: "owner_started_at",
};

/** Columns that hold JSON; an empty value is stored as NULL. */
const JSON_COLUMNS: ReadonlySet<keyof AttemptPatch> = new Set(["extraResults", "commitIntent", "received"]);

function patchAssignments(patch: AttemptPatch): { sql: string; values: unknown[] } {
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(PATCH_COLUMNS) as Array<[keyof AttemptPatch, string]>) {
    if (!(key in patch)) continue;
    const value = patch[key];
    parts.push(`${column} = ?`);
    const empty = Array.isArray(value) ? value.length === 0 : !value;
    values.push(JSON_COLUMNS.has(key) ? (empty ? null : JSON.stringify(value)) : (value ?? null));
  }
  return { sql: parts.length ? `, ${parts.join(", ")}` : "", values };
}

export interface TransitionInput {
  readonly attemptId: string;
  readonly from: AttemptState | readonly AttemptState[];
  readonly to: AttemptState;
  readonly patch?: AttemptPatch;
  readonly now?: number;
}

/**
 * Compare-and-set state change. Returns the updated attempt, or null when the attempt was
 * no longer in one of the `from` states (someone else moved it first). An edge that is not in
 * the state machine throws; that is a bug, not a race.
 */
export function transitionAttempt(db: Database.Database, input: TransitionInput): AttemptRecord | null {
  const from = Array.isArray(input.from) ? input.from as readonly AttemptState[] : [input.from as AttemptState];
  for (const state of from) {
    if (!canTransition(state, input.to)) throw new LedgerConflictError("TRANSITION_REFUSED", `attempt cannot move ${state} -> ${input.to}`);
  }
  const now = input.now ?? Date.now();
  const { sql, values } = patchAssignments(input.patch ?? {});
  return db.transaction(() => {
    const marks = from.map(() => "?").join(", ");
    const stamps = stampColumns(input.to);
    const result = db.prepare(`UPDATE attempts SET status = ?, updated_at = ?${stamps}${sql}
      WHERE id = ? AND status IN (${marks})`)
      .run(input.to, now, ...stampValues(input.to, now), ...values, input.attemptId, ...from);
    if (result.changes === 0) return null;
    const attempt = getAttempt(db, input.attemptId)!;
    syncAggregates(db, attempt, now);
    return attempt;
  })();
}

function stampColumns(to: AttemptState): string {
  if (to === "submitting") return ", submitted_at = ?";
  if (to === "accepted") return ", accepted_at = ?";
  return isTerminalAttemptState(to) ? ", finished_at = ?" : "";
}

function stampValues(to: AttemptState, now: number): number[] {
  return to === "submitting" || to === "accepted" || isTerminalAttemptState(to) ? [now] : [];
}

/** Updates the attempt's columns without changing its state (stage, task id, commit intent, owner). */
export function patchAttempt(
  db: Database.Database, attemptId: string, states: readonly AttemptState[], patch: AttemptPatch, now = Date.now(),
): boolean {
  const { sql, values } = patchAssignments(patch);
  if (!sql) return false;
  const marks = states.map(() => "?").join(", ");
  return db.transaction(() => {
    const changed = db.prepare(`UPDATE attempts SET updated_at = ?${sql} WHERE id = ? AND status IN (${marks})`)
      .run(now, ...values, attemptId, ...states).changes === 1;
    // A parked attempt (resume-pending, commit-failed) gets its code without a transition, so the step must follow here.
    if (changed && ("reasonCode" in patch || "reason" in patch)) {
      db.prepare("UPDATE run_steps SET reason_code = ?, reason = ?, updated_at = ? WHERE latest_attempt_id = ?")
        .run(patch.reasonCode ?? null, patch.reason ?? null, now, attemptId);
    }
    return changed;
  })();
}

function syncAggregates(db: Database.Database, attempt: AttemptRecord, now: number): void {
  // The step shows its latest attempt's verdict, so a failure's code and reason reach the run view whatever lane raised them.
  db.prepare("UPDATE run_steps SET status = ?, latest_attempt_id = ?, reason_code = ?, reason = ?, updated_at = ? WHERE id = ?")
    .run(attempt.status, attempt.id, attempt.reasonCode, attempt.reason, now, attempt.stepId);
  syncRunState(db, attempt.runId, now);
}

/** Recomputes the run's state from its steps. A run that skipped steps because of something in doubt is `blocked_unknown`. */
function syncRunState(db: Database.Database, runId: string, now: number): void {
  const steps = listSteps(db, runId);
  const blocked = steps.some((step) => step.status === "skipped" && step.reasonCode !== null && UNKNOWN_BLOCK_REASONS.has(step.reasonCode));
  // An attempt parked for a lookup (or holding a received result it could not store) is not moving; in a run that
  // stopped submitting because of it, it counts as the doubt it is, so the run does not look like it is still running.
  const parked = blocked ? parkedStepIds(db, runId) : new Set<string>();
  const runState = runStateFromSteps(steps.map((step) => (parked.has(step.id) ? "unknown" : step.status)), blocked);
  db.prepare("UPDATE runs SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?")
    .run(runState, now, isTerminalRunState(runState) ? now : null, runId);
}

function parkedStepIds(db: Database.Database, runId: string): Set<string> {
  const rows = db.prepare(`SELECT s.id AS id FROM run_steps s JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE s.run_id = ? AND a.status IN ('submitting', 'accepted') AND a.stage IN ('resume-pending', 'commit-failed')`).all(runId) as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}

const clipReason = (text: string) => (text.length > 500 ? `${text.slice(0, 500)}...` : text);

/**
 * A step that will not be submitted because of what happened to a step it needs (or to the run).
 * Its planned attempt ends `canceled` with the reason and the step becomes `skipped`; nothing was
 * sent, so nothing can have been billed. False when the step is no longer waiting to be submitted.
 */
export function skipStep(db: Database.Database, stepId: string, reasonCode: SkipReason, reason: string, now = Date.now()): boolean {
  return db.transaction(() => {
    const row = db.prepare("SELECT latest_attempt_id AS attemptId, status, run_id AS runId FROM run_steps WHERE id = ?")
      .get(stepId) as { attemptId: string | null; status: string; runId: string } | undefined;
    if (row?.status !== "planned" || !row.attemptId) return false;
    const moved = transitionAttempt(db, { attemptId: row.attemptId, from: "planned", to: "canceled",
      patch: { reasonCode, reason: clipReason(reason), stage: "skipped" }, now });
    if (!moved) return false;
    db.prepare("UPDATE run_steps SET status = 'skipped', reason_code = ?, reason = ?, updated_at = ? WHERE id = ?")
      .run(reasonCode, clipReason(reason), now, stepId);
    syncRunState(db, row.runId, now);
    return true;
  })();
}

/**
 * The user stopped the run: every attempt of it that has not been submitted (planned) or is only
 * waiting for the user ends `canceled`. Attempts that were already sent are not touched here; their
 * jobs are aborted by the caller and settle through the normal cancel contract (a result that has
 * arrived is kept). Returns the attempts that were canceled.
 */
export function cancelUnsubmitted(db: Database.Database, runId: string, reason: string, now = Date.now()): AttemptRecord[] {
  return db.transaction(() => {
    const canceled: AttemptRecord[] = [];
    for (const attempt of listAttempts(db, { runId })) {
      if (attempt.status !== "planned" && attempt.status !== "awaiting_user") continue;
      const moved = transitionAttempt(db, { attemptId: attempt.id, from: attempt.status, to: "canceled",
        patch: { reasonCode: "RUN_CANCELED", reason: clipReason(reason), stage: "canceled" }, now });
      if (moved) canceled.push(moved);
    }
    return canceled;
  })();
}

/**
 * Replaces the provisional hashes of a step whose input was made by an earlier step of the run with
 * the real ones, computed from the bytes that exist now. Only while the attempt has not been submitted:
 * after that the row is evidence and does not change.
 */
export function finalizePlannedHashes(
  db: Database.Database, attemptId: string,
  hashes: { inputHash: string; requestHash: string; requestSnapshot: Record<string, unknown>; intentHash?: string }, now = Date.now(),
): boolean {
  return db.transaction(() => {
    const result = db.prepare(`UPDATE attempts SET input_hash = ?, request_hash = ?, request_snapshot = ?, intent_hash = COALESCE(?, intent_hash), updated_at = ?
      WHERE id = ? AND status = 'planned'`)
      .run(hashes.inputHash, hashes.requestHash, JSON.stringify(hashes.requestSnapshot), hashes.intentHash ?? null, now, attemptId);
    if (result.changes !== 1) return false;
    db.prepare("UPDATE run_steps SET input_hash = ?, request_hash = ?, updated_at = ? WHERE latest_attempt_id = ?")
      .run(hashes.inputHash, hashes.requestHash, now, attemptId);
    return true;
  })();
}

export interface LastSuccess {
  readonly stepId: string;
  readonly runId: string;
  readonly inputHash: string;
  readonly attemptId: string;
  readonly resultNodeId: string;
  readonly resultFilename: string;
  readonly resultSha256: string;
}

/**
 * What this node of this session last produced, whether by an attempt of its own or by taking an
 * earlier result (a reused step): the input hash of that step and the result it ended with.
 */
export function lastSuccessOfNode(db: Database.Database, sessionId: string, nodeId: string): LastSuccess | null {
  const row = db.prepare(`SELECT s.id AS stepId, s.run_id AS runId, s.input_hash AS inputHash, a.id AS attemptId,
      a.output_node_id AS resultNodeId, a.result_filename AS resultFilename, a.result_sha256 AS resultSha256
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = COALESCE(s.reused_from_attempt_id, s.latest_attempt_id)
    WHERE r.session_id = ? AND s.node_id = ? AND s.status = 'succeeded' AND a.status = 'succeeded' AND a.result_sha256 IS NOT NULL
    ORDER BY s.updated_at DESC, s.created_at DESC, s.id DESC LIMIT 1`).get(sessionId, nodeId) as LastSuccess | undefined;
  return row ?? null;
}

/** Stages in which the result was received and is being (or failed to be) stored. */
export const COMMIT_STAGES: readonly string[] = ["received", "committing", "commit-failed"];

/** The attempt of a node that stops another provider call: still working, or in doubt. */
export interface NodeHold {
  readonly runId: string;
  readonly requestId: string;
  readonly attemptId: string;
  readonly state: AttemptState;
  readonly stage: string | null;
  /**
   * in-progress: something is working on it right now; nothing may start beside it.
   * uncertain: nobody is working on it but it may have been paid for (unknown, an accepted task
   *   that is only waiting to be looked up again, a result received but not yet stored). Only an
   *   explicit decision of the user ("generate anew, the earlier work may be billed") starts another.
   */
  readonly kind: "in-progress" | "uncertain";
  /** A GET-only look at the provider's task or at the staged files may still settle it. */
  readonly reconcilable: boolean;
}

interface HoldRow { runId: string; requestId: string; attemptId: string; state: AttemptState; stage: string | null; reconcile: number; commitIntent: string | null; received: string | null; taskId: string | null; dismissed?: number }

const UNCERTAIN_STAGES: readonly string[] = ["resume-pending", "commit-failed"];

/** Whether an open attempt is in doubt (nobody is working on it but it may have been billed) or being worked on. */
export function holdKindOfAttempt(state: AttemptState, stage: string | null): NodeHold["kind"] {
  return state === "unknown" || (stage !== null && UNCERTAIN_STAGES.includes(stage)) ? "uncertain" : "in-progress";
}

function holdKind(row: HoldRow): NodeHold["kind"] {
  return holdKindOfAttempt(row.state, row.stage);
}

/**
 * `reconcilable` is what "look again" can actually do (lib/engine/recovery.ts reconcileAttempt), and the run view's `isReconcilable` says the same:
 * a task id lets an attempt that is still waiting be looked up, but an attempt that already ended `unknown` is only settled by files
 * (a commit intent or received bytes) - asking the provider again is not something recovery does for it.
 */
function toHold(row: HoldRow): NodeHold {
  return { runId: row.runId, requestId: row.requestId, attemptId: row.attemptId, state: row.state, stage: row.stage,
    kind: holdKind(row), reconcilable: row.commitIntent !== null || row.received !== null || (row.state !== "unknown" && row.reconcile === 1 && row.taskId !== null) };
}

/**
 * True when some attempt that follows this one through `supersedes` (the attempt that replaced it, the one that
 * replaced that, ...) produced the stored result.
 */
export function replacedBySuccess(db: Database.Database, attemptId: string): boolean {
  const seen = new Set<string>([attemptId]);
  let frontier = [attemptId];
  while (frontier.length > 0) {
    const marks = frontier.map(() => "?").join(", ");
    const next = db.prepare(`SELECT id, status FROM attempts WHERE supersedes_attempt_id IN (${marks})`).all(...frontier) as Array<{ id: string; status: string }>;
    if (next.some((row) => row.status === "succeeded")) return true;
    frontier = next.map((row) => row.id).filter((id) => !seen.has(id));
    for (const id of frontier) seen.add(id);
  }
  return false;
}

/**
 * Attempts of a node that nobody has replaced: the latest attempt of each step that is still
 * planned, submitting or accepted, or unknown, unless a later attempt in its supersede chain succeeded.
 *
 * Superseding is the user's explicit "generate anew": it accepts exactly one more provider call
 * beside work that may have been billed. It does not make the earlier attempt any less in doubt, so the earlier
 * attempt stops holding the node only once the node has its result - a superseder that succeeded. A superseder
 * that never left (its step was skipped, the run was canceled, the job was refused admission, the app restarted
 * first) spent nothing; one that was sent and then definitely failed spent the accepted call and produced nothing.
 * In both cases the earlier attempt holds the node again and the user has to confirm again. While the superseder is
 * itself working or in doubt it is the newer hold and is the one reported. The earlier attempt stays in the ledger
 * either way (and an accepted one can still be completed by a later lookup, the result going to that attempt).
 */
function holdsOfNode(db: Database.Database, sessionId: string, nodeId: string, states: readonly AttemptState[]): NodeHold[] {
  const marks = states.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT r.id AS runId, COALESCE(s.job_request_id, r.request_id) AS requestId, a.id AS attemptId, a.status AS state, a.stage AS stage,
    a.supports_reconcile AS reconcile, a.commit_intent AS commitIntent, a.received AS received, a.provider_task_id AS taskId,
    ${activeDismissalSql("a")} AS dismissed
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE COALESCE(r.session_id, '') = ? AND s.node_id = ? AND a.status IN (${marks})
    ORDER BY a.created_at DESC, a.rowid DESC`).all(sessionId, nodeId, ...states) as HoldRow[];
  // A dismissal takes an attempt out of the doubts only: work that is going on right now still locks the node, dismissed or not (an
  // attempt parked for a lookup that the next start picked up again is in progress until that lookup ends).
  return rows.filter((row) => !(row.dismissed === 1 && holdKind(row) === "uncertain") && !replacedBySuccess(db, row.attemptId)).map(toHold);
}

/**
 * The attempts in doubt that asked for this wish in this scope: every attempt, of any surface, whose intent hash is this one and
 * whose outcome is not known (unknown, a task waiting to be looked up, a result received and not yet stored). The scope is a saved
 * session, or the sessionless one the form, the classic screen and the CLI share: a graph node and the classic screen of the same
 * session, or the form and the CLI, that ask for the same thing are held by the same attempt. (Another session's
 * identical default prompt is not the same wish.) Work in progress holds nothing here (a
 * node's own hold covers a node being worked on); only a hash that is final names an intent.
 *
 * An attempt in doubt stops holding the wish once the wish has been fulfilled after it: a later attempt of the same intent
 * succeeded (or one in its supersede chain did). The image the user wanted exists; a further one is a variation they ask for.
 * It also stops holding it once the user dismissed it (lib/engine/holdDismissals.ts): a decision that the doubt no longer needs answering.
 * The same rule as `holdsOfNode`: a dismissal removes only an attempt in doubt. A dismissed attempt that a lookup picked up again is in
 * progress; this list never returns work in progress (a node's own hold covers the node, `findIntentInProgress` a form's wish), and a
 * dismissal changes neither of those.
 */
export function findIntentHolds(db: Database.Database, scope: string, intentHash: string): NodeHold[] {
  const rows = db.prepare(`SELECT r.id AS runId, COALESCE(s.job_request_id, r.request_id) AS requestId, a.id AS attemptId, a.status AS state, a.stage AS stage,
    a.supports_reconcile AS reconcile, a.commit_intent AS commitIntent, a.received AS received, a.provider_task_id AS taskId
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE COALESCE(r.session_id, '') = ? AND a.intent_hash = ? AND a.status IN ('submitting', 'accepted', 'unknown')
      AND NOT ${activeDismissalSql("a")}
      AND NOT EXISTS (SELECT 1 FROM attempts later JOIN runs lr ON lr.id = later.run_id WHERE COALESCE(lr.session_id, '') = ? AND later.intent_hash = a.intent_hash
        AND later.status = 'succeeded' AND later.created_at > a.created_at)
    ORDER BY a.created_at DESC, a.rowid DESC`).all(scope, intentHash, scope) as HoldRow[];
  return rows.filter((row) => !replacedBySuccess(db, row.attemptId)).map(toHold).filter((hold) => hold.kind === "uncertain");
}

/**
 * An attempt of this wish in this scope that is working right now (planned, submitting or accepted). A node is locked by its own
 * attempt; a form has no node, so this is what keeps the same values, pressed twice, from paying twice.
 */
export function findIntentInProgress(db: Database.Database, scope: string, intentHash: string): NodeHold | null {
  const rows = db.prepare(`SELECT r.id AS runId, COALESCE(s.job_request_id, r.request_id) AS requestId, a.id AS attemptId, a.status AS state, a.stage AS stage,
    a.supports_reconcile AS reconcile, a.commit_intent AS commitIntent, a.received AS received, a.provider_task_id AS taskId
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE COALESCE(r.session_id, '') = ? AND a.intent_hash = ? AND a.status IN ('planned', 'submitting', 'accepted')
    ORDER BY a.created_at DESC, a.rowid DESC`).all(scope, intentHash) as HoldRow[];
  return rows.map(toHold).find((hold) => hold.kind === "in-progress") ?? null;
}

/**
 * The attempts in doubt a decision has to be made over. An attempt that a later one in the list was a "generate anew" over
 * is covered by it: the chain's newest attempt is the one that is checked or named ("check P2, or name P2").
 */
export function chainTips(db: Database.Database, holds: readonly NodeHold[]): NodeHold[] {
  const covered = new Set<string>();
  for (const hold of holds) {
    const earlier = getAttempt(db, hold.attemptId)?.supersedes;
    if (earlier) covered.add(earlier);
  }
  return holds.filter((hold) => !covered.has(hold.attemptId));
}

/**
 * What stops a new provider call for this node, or null when the node is free. A working
 * attempt is reported before one that is merely in doubt.
 */
export function findNodeHold(db: Database.Database, sessionId: string, nodeId: string): NodeHold | null {
  const holds = holdsOfNode(db, sessionId, nodeId, ["planned", "submitting", "accepted", "unknown"]);
  return holds.find((hold) => hold.kind === "in-progress") ?? holds[0] ?? null;
}

/**
 * Every attempt of a node that may have been billed and whose outcome is not known (unknown, a task waiting to be
 * looked up, a result received and not yet stored), unless a later attempt of its supersede chain produced the result.
 * Work that is merely in progress is not listed: the classic routes, which have no node to lock on, let identical
 * requests run side by side and only hold a new one back for what may already have been paid.
 */
export function findUncertainHolds(db: Database.Database, sessionId: string, nodeId: string): NodeHold[] {
  return holdsOfNode(db, sessionId, nodeId, ["submitting", "accepted", "unknown"]).filter((hold) => hold.kind === "uncertain");
}

/**
 * The attempts that are working right now on somebody's "generate anew" over these attempts in doubt. The classic routes let
 * identical requests run side by side, but a decision over a specific attempt accepts exactly one more call: while that call
 * is running, naming the same attempt again would be a second one.
 */
export function findOpenSupersedersOf(db: Database.Database, sessionId: string, nodeId: string, attemptIds: readonly string[]): NodeHold[] {
  if (attemptIds.length === 0) return [];
  const marks = attemptIds.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT r.id AS runId, COALESCE(s.job_request_id, r.request_id) AS requestId, a.id AS attemptId, a.status AS state, a.stage AS stage,
    a.supports_reconcile AS reconcile, a.commit_intent AS commitIntent, a.received AS received, a.provider_task_id AS taskId
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE COALESCE(r.session_id, '') = ? AND s.node_id = ? AND a.status IN ('planned', 'submitting', 'accepted')
      AND a.supersedes_attempt_id IN (${marks}) ORDER BY a.created_at DESC, a.rowid DESC`).all(sessionId, nodeId, ...attemptIds) as HoldRow[];
  return rows.map(toHold).filter((hold) => hold.kind === "in-progress");
}

/** True when a later attempt of the same wish (same scope, same intent hash) succeeded after this one was made. False for a row with no intent hash. */
export function wishFulfilledAfter(db: Database.Database, attemptId: string): boolean {
  const row = db.prepare(`SELECT 1 AS yes FROM attempts a JOIN runs r ON r.id = a.run_id WHERE a.id = ? AND a.intent_hash IS NOT NULL AND EXISTS (
    SELECT 1 FROM attempts later JOIN runs lr ON lr.id = later.run_id WHERE COALESCE(lr.session_id, '') = COALESCE(r.session_id, '')
      AND later.intent_hash = a.intent_hash AND later.status = 'succeeded' AND later.created_at > a.created_at)`).get(attemptId);
  return row !== undefined;
}

/**
 * The attempts that are working right now on somebody's "generate anew" over these attempts in doubt, wherever they are
 * (any node, any surface). A decision accepts exactly one more call; while that call is running, naming the same attempt
 * again would be a second one.
 */
export function findOpenSupersedersOfAttempts(db: Database.Database, attemptIds: readonly string[]): NodeHold[] {
  if (attemptIds.length === 0) return [];
  const marks = attemptIds.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT r.id AS runId, COALESCE(s.job_request_id, r.request_id) AS requestId, a.id AS attemptId, a.status AS state, a.stage AS stage,
    a.supports_reconcile AS reconcile, a.commit_intent AS commitIntent, a.received AS received, a.provider_task_id AS taskId
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE a.status IN ('planned', 'submitting', 'accepted') AND a.supersedes_attempt_id IN (${marks})
    ORDER BY a.created_at DESC, a.rowid DESC`).all(...attemptIds) as HoldRow[];
  return rows.map(toHold).filter((hold) => hold.kind === "in-progress");
}

/** A node of a session that already has an attempt in flight (planned, submitting or accepted - parked ones included). */
export function findOpenStepForNode(db: Database.Database, sessionId: string, nodeId: string): { runId: string; requestId: string } | null {
  const hold = holdsOfNode(db, sessionId, nodeId, ["planned", "submitting", "accepted"])[0];
  return hold ? { runId: hold.runId, requestId: hold.requestId } : null;
}

/** The most recent attempt of any run for this node of this session, or null. */
export function latestAttemptForNode(db: Database.Database, sessionId: string, nodeId: string): AttemptRecord | null {
  const row = db.prepare(`SELECT a.* FROM attempts a JOIN run_steps s ON s.id = a.step_id JOIN runs r ON r.id = s.run_id
    WHERE COALESCE(r.session_id, '') = ? AND s.node_id = ? ORDER BY a.created_at DESC, a.number DESC LIMIT 1`)
    .get(sessionId, nodeId) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

/** A stored result file found by its content hash: the succeeded attempt that published it, and the file's name. */
export interface ResultFileMatch {
  readonly attempt: AttemptRecord;
  readonly filename: string;
}

/**
 * The stored result file with this sha256 (the newest attempt that published it), or null: how a stored result is named as a
 * reference. An attempt can publish several files (the other images of a multimode or form-template run, `extraResults`); each of
 * them is found by its own hash, and `filename` is the file that hash names, not always the attempt's primary one.
 */
export function findResultBySha256(db: Database.Database, sha256: string): ResultFileMatch | null {
  const row = db.prepare(`SELECT a.* FROM attempts a WHERE a.status = 'succeeded' AND a.result_filename IS NOT NULL
    AND (a.result_sha256 = ? OR (json_valid(a.extra_results) AND EXISTS (
      SELECT 1 FROM json_each(a.extra_results) e WHERE json_extract(e.value, '$.sha256') = ?)))
    ORDER BY a.finished_at DESC, a.created_at DESC LIMIT 1`).get(sha256, sha256) as AttemptRow | undefined;
  if (!row) return null;
  const attempt = toAttempt(row);
  if (attempt.resultSha256 === sha256 && attempt.resultFilename) return { attempt, filename: attempt.resultFilename };
  const extra = attempt.extraResults.find((candidate) => candidate.sha256 === sha256);
  return extra ? { attempt, filename: extra.filename } : null;
}

/** The succeeded attempt that published this result file (the newest), or null. */
export function findResultByFilename(db: Database.Database, filename: string): AttemptRecord | null {
  const row = db.prepare(`SELECT a.* FROM attempts a WHERE a.result_filename = ? AND a.status = 'succeeded'
    ORDER BY a.finished_at DESC, a.created_at DESC LIMIT 1`).get(filename) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

/** The newest succeeded prompt attempt (`mpw.enhance`) that produced a text from this exact input, or null. */
export function findSucceededTextByInputHash(db: Database.Database, inputHash: string): AttemptRecord | null {
  const row = db.prepare(`SELECT a.* FROM attempts a WHERE a.input_hash = ? AND a.status = 'succeeded'
    AND a.result_text IS NOT NULL ORDER BY a.finished_at DESC, a.created_at DESC LIMIT 1`)
    .get(inputHash) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

/** Every succeeded prompt attempt that produced a text from this exact input, newest first. */
export function listSucceededTextsByInputHash(db: Database.Database, inputHash: string): AttemptRecord[] {
  return (db.prepare(`SELECT a.* FROM attempts a WHERE a.input_hash = ? AND a.status = 'succeeded' AND a.result_text IS NOT NULL
    ORDER BY a.finished_at DESC, a.created_at DESC`).all(inputHash) as AttemptRow[]).map(toAttempt);
}

/**
 * The text a prompt step ended with: its own succeeded attempt's, or the earlier attempt it took (a reused step). Null
 * while the step has not produced one.
 */
export function textOfStep(db: Database.Database, stepId: string): string | null {
  const row = db.prepare(`SELECT a.result_text AS text FROM run_steps s JOIN attempts a ON a.id = COALESCE(s.reused_from_attempt_id, s.latest_attempt_id)
    WHERE s.id = ? AND s.status = 'succeeded' AND a.status = 'succeeded'`).get(stepId) as { text: string | null } | undefined;
  return row?.text ?? null;
}

/** The newest succeeded attempt that produced a result from this exact input, or null. */
export function findSucceededByInputHash(db: Database.Database, inputHash: string, resultNodeId?: string): AttemptRecord | null {
  const row = db.prepare(`SELECT a.* FROM attempts a WHERE a.input_hash = ? AND (? IS NULL OR a.output_node_id = ?) AND a.status = 'succeeded'
    AND a.result_sha256 IS NOT NULL ORDER BY a.finished_at DESC, a.created_at DESC LIMIT 1`)
    .get(inputHash, resultNodeId ?? null, resultNodeId ?? null) as AttemptRow | undefined;
  return row ? toAttempt(row) : null;
}

export function listAttemptsInStates(db: Database.Database, states: readonly AttemptState[]): AttemptRecord[] {
  const marks = states.map(() => "?").join(", ");
  return (db.prepare(`SELECT * FROM attempts WHERE status IN (${marks}) ORDER BY created_at`).all(...states) as AttemptRow[]).map(toAttempt);
}

/** Planned, submitting or accepted attempts of one node of a session. */
export function listOpenAttemptsOfNode(db: Database.Database, sessionId: string, nodeId: string): AttemptRecord[] {
  return (db.prepare(`SELECT a.* FROM attempts a JOIN run_steps s ON s.id = a.step_id JOIN runs r ON r.id = a.run_id
    WHERE COALESCE(r.session_id, '') = ? AND s.node_id = ? AND a.status IN ('planned', 'submitting', 'accepted') ORDER BY a.created_at`)
    .all(sessionId, nodeId) as AttemptRow[]).map(toAttempt);
}

export interface RunFilter {
  readonly sessionId?: string;
  readonly requestId?: string;
  readonly states?: readonly RunState[];
  readonly limit?: number;
}

export function listRuns(db: Database.Database, filter: RunFilter = {}): RunRecord[] {
  const where: string[] = [];
  const values: unknown[] = [];
  if (filter.sessionId) { where.push("session_id = ?"); values.push(filter.sessionId); }
  if (filter.requestId) {
    // A run's own request id, or the job id of one of its steps (a node of an upstream run is followed by its step's id).
    where.push("(request_id = ? OR id IN (SELECT run_id FROM run_steps WHERE job_request_id = ?))");
    values.push(filter.requestId, filter.requestId);
  }
  if (filter.states?.length) { where.push(`status IN (${filter.states.map(() => "?").join(", ")})`); values.push(...filter.states); }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 100), 1), 500);
  return (db.prepare(`SELECT * FROM runs${clause} ORDER BY created_at DESC, id DESC LIMIT ${limit}`).all(...values) as RunRow[]).map(toRun);
}

export { OPEN_STATES };
