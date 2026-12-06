import type Database from "better-sqlite3";
import type { AttemptState, DismissRole, HoldDismissErrorCode, HoldDismissMember, HoldDismissOrigin, HoldDismissPreview, HoldDismissResult, HoldRestoreResult } from "../../shared/run/index.js";
import { HOLD_DISMISS_MAX_CLOSURE } from "../../shared/run/holdDismissLimits.js";
import { promptOfSnapshot } from "./classic/holds.js";
import { activeDismissalsOf } from "./holdDismissals.js";
import { findIntentHolds, getAttempt, getRun, holdKindOfAttempt, jobRequestIdOfAttempt, replacedBySuccess } from "./ledger.js";
import { newDismissalDecisionId, newDismissalId, type AttemptRecord } from "./records.js";
import { isReconcilable } from "./runView.js";

/**
 * Writing and undoing a hold dismissal (schema 8, `hold_dismissals`). The attempts are never touched: a dismissal is a row of its own, so
 * "the attempt is evidence" stays something the database enforces and not something this code promises.
 *
 * What is dismissed is the question, not only the row the user pressed. The list shows one row for a request that may be several attempts
 * (the n images of a call, a chain of "generate anew"s of which only the newest is shown), and a node card shows one hold for all of them.
 * Dismissing just the shown attempt would leave an earlier one of the chain to come back as the hold ("I removed it and it is still there"),
 * so the server works out the whole set (`computeClosure`) and the app shows it before anything is written.
 */

export class HoldDismissError extends Error {
  constructor(readonly status: number, readonly code: HoldDismissErrorCode, message: string, readonly details?: unknown) { super(message); }
}

/** What an attempt is, for the question "does it need an answer from the user": the verdict the gates give it, plus the states that are not in doubt at all. */
type Verdict = "uncertain" | "in-progress" | "awaiting-user" | "settled";

const SETTLED_STATES: readonly AttemptState[] = ["succeeded", "failed", "canceled"];

function verdictOf(db: Database.Database, attempt: AttemptRecord): Verdict {
  if (SETTLED_STATES.includes(attempt.status)) return "settled";
  // A hold is the latest attempt of its step; an attempt that a later one of the same step replaced decides nothing any more.
  const latest = db.prepare("SELECT latest_attempt_id FROM run_steps WHERE id = ?").pluck().get(attempt.stepId) as string | null | undefined;
  if (latest !== attempt.id) return "settled";
  if (attempt.status === "awaiting_user") return "awaiting-user";
  if (attempt.status === "planned") return "in-progress";
  if (holdKindOfAttempt(attempt.status, attempt.stage) === "in-progress") return "in-progress";
  return replacedBySuccess(db, attempt.id) ? "settled" : "uncertain";
}

interface Closure {
  readonly members: readonly HoldDismissMember[];
  readonly busy: HoldDismissPreview["busy"];
  readonly settled: readonly string[];
  readonly alreadyDismissed: readonly string[];
  readonly missing: readonly string[];
  readonly notUncertain: ReadonlyArray<{ readonly attemptId: string; readonly state: string; readonly stage: string | null; readonly reason: "in-progress" | "awaiting-user" }>;
  readonly otherHoldsOfIntent: number;
}

function memberOf(db: Database.Database, attempt: AttemptRecord, role: DismissRole): HoldDismissMember | null {
  const run = getRun(db, attempt.runId);
  if (!run) return null;
  return {
    attemptId: attempt.id, role, runId: run.id, requestId: jobRequestIdOfAttempt(db, attempt.id) ?? run.requestId, state: attempt.status, stage: attempt.stage,
    reconcilable: isReconcilable(attempt), reasonCode: attempt.reasonCode, provider: attempt.provider, model: attempt.model, billing: attempt.billing,
    createdAt: attempt.createdAt, source: run.source, surface: run.plan.surface ?? null, prompt: promptOfSnapshot(attempt.requestSnapshot),
  };
}

/** The latest attempts of the other steps of the same node in the same run: the other images of one request (a batch, `n` of a classic call). */
function siblingsOf(db: Database.Database, attempt: AttemptRecord): string[] {
  const step = db.prepare("SELECT run_id AS runId, node_id AS nodeId FROM run_steps WHERE id = ?").get(attempt.stepId) as { runId: string; nodeId: string } | undefined;
  if (!step) return [];
  return db.prepare("SELECT latest_attempt_id FROM run_steps WHERE run_id = ? AND node_id = ? AND id <> ? AND latest_attempt_id IS NOT NULL ORDER BY ordinal")
    .pluck().all(step.runId, step.nodeId, attempt.stepId) as string[];
}

/**
 * The set a dismissal of `named` covers, and everything the caller needs to say about it. Reads only.
 *   named     the attempts asked for; one that is working, or waits for a review answer, is refused (there is no doubt to dismiss)
 *   sibling   the other images of the same request that are in doubt too
 *   earlier   an attempt this one was a "generate anew" over (and so on back), as long as it is in doubt: the chain's earlier doubts would
 *             otherwise take the place of the newest when it goes
 * Attempts that are already settled or already dismissed are left out silently; one that is working is not covered but reported (`busy`).
 */
export function computeClosure(db: Database.Database, named: readonly string[]): Closure {
  const members: HoldDismissMember[] = [];
  const busy: Array<{ attemptId: string; state: string; stage: string | null }> = [];
  const settled: string[] = [];
  const alreadyDismissed: string[] = [];
  const missing: string[] = [];
  const notUncertain: Array<{ attemptId: string; state: string; stage: string | null; reason: "in-progress" | "awaiting-user" }> = [];
  const seen = new Set<string>();
  const queue: Array<{ id: string; role: DismissRole }> = named.map((id) => ({ id, role: "named" }));
  while (queue.length > 0) {
    const { id, role } = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const attempt = getAttempt(db, id);
    if (!attempt) { if (role === "named") missing.push(id); continue; }
    const verdict = verdictOf(db, attempt);
    const asked = role === "named";
    if (verdict === "settled") { if (asked) settled.push(id); continue; }
    if (verdict === "awaiting-user") { if (asked) notUncertain.push({ attemptId: id, state: attempt.status, stage: attempt.stage, reason: "awaiting-user" }); continue; }
    if (verdict === "in-progress") {
      if (asked) notUncertain.push({ attemptId: id, state: attempt.status, stage: attempt.stage, reason: "in-progress" });
      else busy.push({ attemptId: id, state: attempt.status, stage: attempt.stage });
      continue;
    }
    if (activeDismissalsOf(db, [id]).has(id)) { if (asked) alreadyDismissed.push(id); continue; }
    const member = memberOf(db, attempt, role);
    if (!member) continue;
    if (members.length === HOLD_DISMISS_MAX_CLOSURE) {
      throw new HoldDismissError(409, "HOLD_DISMISS_CLOSURE_TOO_LARGE", "Too many related attempts to dismiss in one decision", { limit: HOLD_DISMISS_MAX_CLOSURE });
    }
    members.push(member);
    for (const sibling of siblingsOf(db, attempt)) queue.push({ id: sibling, role: "sibling" });
    if (attempt.supersedes) queue.push({ id: attempt.supersedes, role: "earlier" });
  }
  return { members, busy, settled, alreadyDismissed, missing, notUncertain, otherHoldsOfIntent: otherHoldsOf(db, members) };
}

/** Requests for the same thing (same scope, same intent) that are in doubt and not part of this dismissal: they stay, and they keep holding the wish. */
function otherHoldsOf(db: Database.Database, members: readonly HoldDismissMember[]): number {
  const covered = new Set(members.map((member) => member.attemptId));
  const keys = new Map<string, { scope: string; hash: string }>();
  for (const member of members) {
    const attempt = getAttempt(db, member.attemptId);
    const run = getRun(db, member.runId);
    if (!attempt?.intentHash || !run) continue;
    const scope = run.sessionId ?? "";
    keys.set(`${scope}\u0000${attempt.intentHash}`, { scope, hash: attempt.intentHash });
  }
  const others = new Set<string>();
  for (const key of keys.values()) {
    for (const hold of findIntentHolds(db, key.scope, key.hash)) if (!covered.has(hold.attemptId)) others.add(hold.attemptId);
  }
  return others.size;
}

function refuseInvalid(closure: Closure): void {
  if (closure.missing.length > 0) throw new HoldDismissError(404, "ATTEMPT_NOT_FOUND", "An attempt that was asked to be dismissed does not exist", { attemptIds: closure.missing });
  if (closure.notUncertain.length > 0) {
    throw new HoldDismissError(409, "HOLD_NOT_UNCERTAIN", "An attempt that is still being worked on, or waits for an answer, is not in doubt and cannot be dismissed", { attempts: closure.notUncertain });
  }
}

const idsOf = (members: readonly HoldDismissMember[]) => members.map((member) => member.attemptId);

/** What a dismissal of these attempts would cover. Writes nothing. */
export function previewDismissal(db: Database.Database, attemptIds: readonly string[]): HoldDismissPreview {
  const closure = computeClosure(db, attemptIds);
  refuseInvalid(closure);
  return { dryRun: true, closure: closure.members, busy: closure.busy, settled: closure.settled, alreadyDismissed: closure.alreadyDismissed, otherHoldsOfIntent: closure.otherHoldsOfIntent };
}

export interface DismissInput {
  readonly attemptIds: readonly string[];
  /** The set the user was shown. The write is refused when the set computed now is not inside it. Without it, the named attempts are the set. */
  readonly expectedAttemptIds?: readonly string[] | undefined;
  readonly origin: HoldDismissOrigin;
  readonly now?: number;
}

/**
 * Records the user's decision. All or nothing: the set is worked out again inside the write transaction (the same lock the gates take),
 * and an attempt that was not shown is never dismissed - the answer is 409 HOLD_CHANGED and nothing is written.
 */
export function dismissHolds(db: Database.Database, input: DismissInput): HoldDismissResult {
  return db.transaction((): HoldDismissResult => {
    const closure = computeClosure(db, input.attemptIds);
    refuseInvalid(closure);
    const shown = new Set(input.expectedAttemptIds ?? input.attemptIds);
    const members = closure.members;
    if (members.some((member) => !shown.has(member.attemptId))) {
      throw new HoldDismissError(409, "HOLD_CHANGED", "More would be dismissed than was shown; nothing was written", {
        closure: idsOf(members), expectedAttemptIds: [...shown],
      });
    }
    if (members.length === 0) return { decisionId: null, dismissed: [], settled: closure.settled, alreadyDismissed: closure.alreadyDismissed };
    const decisionId = newDismissalDecisionId();
    const now = input.now ?? Date.now();
    const insert = db.prepare(`INSERT INTO hold_dismissals (id, decision_id, attempt_id, role, attempt_state, attempt_stage, reconcilable, origin, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const member of members) insert.run(newDismissalId(), decisionId, member.attemptId, member.role, member.state, member.stage, member.reconcilable ? 1 : 0, input.origin, now);
    return { decisionId, dismissed: idsOf(members), settled: closure.settled, alreadyDismissed: closure.alreadyDismissed };
  }).immediate();
}

interface ActiveRow { id: string; attemptId: string; createdAt: number }

/**
 * Newer attempts that were made after the dismissal and are about the same thing (same scope and the same wish, or the same node): the
 * dismissal opened the gate and somebody went through it. Bringing the old hold back now would lock a node that already has newer work.
 * A template run's node id is a constant shared by every form run, so for those only the wish counts.
 */
function madeAfter(db: Database.Database, row: ActiveRow, covered: ReadonlySet<string>): string[] {
  const attempt = getAttempt(db, row.attemptId);
  const run = attempt ? getRun(db, attempt.runId) : null;
  if (!attempt || !run) return [];
  const node = db.prepare("SELECT node_id FROM run_steps WHERE id = ?").pluck().get(attempt.stepId) as string | undefined;
  const byNode = run.source !== "template" && node !== undefined;
  const found = db.prepare(`SELECT later.id FROM attempts later JOIN run_steps ls ON ls.id = later.step_id JOIN runs lr ON lr.id = later.run_id
    WHERE later.created_at > ? AND COALESCE(lr.session_id, '') = ? AND ((? IS NOT NULL AND later.intent_hash = ?) OR (? = 1 AND ls.node_id = ?))`)
    .pluck().all(row.createdAt, run.sessionId ?? "", attempt.intentHash, attempt.intentHash, byNode ? 1 : 0, node ?? "") as string[];
  return found.filter((id) => !covered.has(id));
}

/**
 * Undoes one decision: every row it wrote gets its `revoked_at` (the only change the database allows, and only once). Refused with 409
 * HOLD_RESTORE_SUPERSEDED when newer work about the same thing exists. Asking again after it was undone answers `alreadyRestored`.
 */
export function restoreDismissal(db: Database.Database, decisionId: string, now = Date.now()): HoldRestoreResult {
  return db.transaction((): HoldRestoreResult => {
    const rows = db.prepare("SELECT id, attempt_id AS attemptId, created_at AS createdAt, revoked_at AS revokedAt FROM hold_dismissals WHERE decision_id = ? ORDER BY created_at, id")
      .all(decisionId) as Array<ActiveRow & { revokedAt: number | null }>;
    if (rows.length === 0) throw new HoldDismissError(404, "DISMISSAL_NOT_FOUND", "No such dismissal");
    const active = rows.filter((row) => row.revokedAt === null);
    if (active.length === 0) return { decisionId, restored: [], holds: [], alreadyRestored: true };
    const covered = new Set(rows.map((row) => row.attemptId));
    const later = [...new Set(active.flatMap((row) => madeAfter(db, row, covered)))];
    if (later.length > 0) {
      throw new HoldDismissError(409, "HOLD_RESTORE_SUPERSEDED", "Newer work about the same request exists; the dismissal stays", { attemptIds: later });
    }
    const revoke = db.prepare("UPDATE hold_dismissals SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL");
    for (const row of active) revoke.run(now, row.id);
    const restored = active.map((row) => row.attemptId);
    const holds = restored.filter((id) => {
      const attempt = getAttempt(db, id);
      return attempt !== null && verdictOf(db, attempt) === "uncertain";
    });
    return { decisionId, restored, holds, alreadyRestored: false };
  }).immediate();
}
