import type Database from "better-sqlite3";
import { findUncertainHolds, getAttempt, getRun, jobRequestIdOfAttempt, wishFulfilledAfter } from "../ledger.js";

/**
 * The classic requests whose outcome is in doubt, for the screens that have no node to show it on. A hold is an attempt
 * that may have been billed and is not known to have ended (unknown, an accepted task only waiting to be looked up, a
 * result received and not yet stored), unless a later attempt of its supersede chain produced the result. The ledger is
 * the only source: the in-flight registry forgets a job after its retention, the ledger never forgets an attempt.
 */

export interface ClassicHoldView {
  readonly runId: string;
  /** The id "look again" is asked with: the job id of the step this attempt belongs to. */
  readonly requestId: string;
  readonly attemptId: string;
  readonly state: string;
  readonly stage: string | null;
  readonly reconcilable: boolean;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly surface: string | null;
  readonly intentKey: string;
  readonly sessionId: string | null;
  /** What the user asked for, as the request recorded it (short; for the notice, never replayed). */
  readonly prompt: string | null;
  readonly provider: string;
  readonly model: string;
  /** What the attempt is paid with ("subscription", "credits", "dev"): what a request that is ignored may have cost. */
  readonly billing: string;
  readonly createdAt: number;
  /** The attempt this one was a "generate anew" over, if any: a chain's newest hold is the one to decide over. */
  readonly supersedes: string | null;
}

interface Candidate {
  readonly session: string;
  readonly node: string;
}

function candidates(db: Database.Database, sessionId: string | undefined): Candidate[] {
  const where = sessionId === undefined ? "" : " AND COALESCE(r.session_id, '') = ?";
  const rows = db.prepare(`SELECT DISTINCT COALESCE(r.session_id, '') AS session, s.node_id AS node
    FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN attempts a ON a.id = s.latest_attempt_id
    WHERE json_extract(r.plan, '$.surface') IS NOT NULL AND a.status IN ('submitting', 'accepted', 'unknown')${where}`)
    .all(...(sessionId === undefined ? [] : [sessionId])) as Candidate[];
  return rows;
}

/** What the user asked for, as a request recorded it (the first 500 characters), for the lists that show a request in doubt. */
export const promptOfSnapshot = (snapshot: Record<string, unknown>): string | null => {
  const client = snapshot.client;
  const prompt = client && typeof client === "object" ? (client as Record<string, unknown>).prompt : undefined;
  return typeof prompt === "string" ? prompt.slice(0, 500) : null;
};

/** Every classic hold, newest first. `sessionId` narrows to one session ("" is the sessionless scope). */
export function listClassicHolds(db: Database.Database, filter: { sessionId?: string } = {}): ClassicHoldView[] {
  const views: ClassicHoldView[] = [];
  for (const candidate of candidates(db, filter.sessionId)) {
    for (const hold of findUncertainHolds(db, candidate.session, candidate.node)) {
      // A wish that was fulfilled after the attempt in doubt (by any surface of the scope) no longer needs a decision.
      if (wishFulfilledAfter(db, hold.attemptId)) continue;
      const attempt = getAttempt(db, hold.attemptId);
      const run = getRun(db, hold.runId);
      if (!attempt || !run) continue;
      views.push({
        runId: hold.runId, requestId: jobRequestIdOfAttempt(db, hold.attemptId) ?? hold.requestId, attemptId: hold.attemptId, state: hold.state,
        stage: hold.stage, reconcilable: hold.reconcilable, reasonCode: attempt.reasonCode, reason: attempt.reason, surface: run.plan.surface ?? null,
        intentKey: candidate.node, sessionId: run.sessionId, prompt: promptOfSnapshot(attempt.requestSnapshot), provider: attempt.provider, model: attempt.model, billing: attempt.billing,
        createdAt: attempt.createdAt, supersedes: attempt.supersedes,
      });
    }
  }
  return views.sort((a, b) => b.createdAt - a.createdAt);
}
