import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { RUN_PLAN_SCHEMA_ID, type RunPlan } from "../shared/run/index.ts";
import {
  createRun, findIntentHolds, findNodeHold, findUncertainHolds, getAttempt, patchAttempt, transitionAttempt,
} from "../lib/engine/ledger.ts";
import { isReconcilable } from "../lib/engine/runView.ts";
import { holdsOfFinalIntent, judgeStepHolds } from "../lib/engine/holds.ts";
import { activeDismissalsOf, dismissalResolver } from "../lib/engine/holdDismissals.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";
import { newDismissalDecisionId, newDismissalId } from "../lib/engine/records.ts";

function openDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  return db;
}

const plan: RunPlan = { schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId: "s1", graphVersion: 1, mode: "node", targets: ["n1"],
  spendCap: null, upstreamReuse: null, unchanged: [], summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] };
const reuse = { policy: "never" as const, candidate: null, applied: false };

function seed(db: Database.Database, suffix: string, options: { intent?: string; supersedes?: string } = {}) {
  const attemptId = `att_${suffix}`;
  createRun(db, {
    runId: `run_${suffix}`, requestId: `req_${suffix}`, plan, fingerprint: `fp_${suffix}`,
    steps: [{ id: `stp_${suffix}`, ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: `ih_${suffix}`, requestHash: `rh_${suffix}`, reuse }],
    attempts: [{ id: attemptId, stepId: `stp_${suffix}`, number: 1, supersedes: options.supersedes ?? null, provider: "kie", model: "m", renderer: null, billing: "credits",
      supportsReconcile: true, requestHash: `rh_${suffix}`, inputHash: `ih_${suffix}`, intentHash: options.intent ?? "intent-1", requestSnapshot: { prompt: "p" },
      outputNodeId: `out_${suffix}`, ownerPid: process.pid, ownerInstance: "inst" }],
  });
  return attemptId;
}

function makeUnknown(db: Database.Database, attemptId: string): void {
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "GROK_UPSTREAM_ERROR" } });
}

function dismiss(db: Database.Database, attemptId: string): string {
  const id = newDismissalId();
  db.prepare(`INSERT INTO hold_dismissals (id, decision_id, attempt_id, role, attempt_state, attempt_stage, reconcilable, origin, created_at)
    VALUES (?, ?, ?, 'named', 'unknown', NULL, 0, 'api', 1)`).run(id, newDismissalDecisionId(), attemptId);
  return id;
}

const attemptsRow = (db: Database.Database, attemptId: string) => db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId);

test("a dismissed attempt in doubt stops locking its node and its wish, and the attempt row is not touched", () => {
  const db = openDb();
  const id = seed(db, "1");
  makeUnknown(db, id);
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "uncertain");
  assert.equal(findIntentHolds(db, "s1", "intent-1").length, 1);
  assert.equal(judgeStepHolds(db, { node: { scope: "s1", nodeId: "n1" }, intent: { scope: "s1", hash: "intent-1" }, supersedesAttemptId: undefined }).kind, "uncertain");

  const before = attemptsRow(db, id);
  const runBefore = db.prepare("SELECT * FROM runs").all();
  const stepBefore = db.prepare("SELECT * FROM run_steps").all();
  dismiss(db, id);
  assert.deepEqual(attemptsRow(db, id), before, "the attempt is evidence: a dismissal does not change a byte of it");
  assert.deepEqual(db.prepare("SELECT * FROM runs").all(), runBefore);
  assert.deepEqual(db.prepare("SELECT * FROM run_steps").all(), stepBefore);

  assert.equal(findNodeHold(db, "s1", "n1"), null);
  assert.deepEqual(findUncertainHolds(db, "s1", "n1"), []);
  assert.deepEqual(findIntentHolds(db, "s1", "intent-1"), []);
  assert.deepEqual(judgeStepHolds(db, { node: { scope: "s1", nodeId: "n1" }, intent: { scope: "s1", hash: "intent-1" }, supersedesAttemptId: undefined }), { kind: "free", supersedes: null },
    "the next request is not held, and it is not a replacement of the dismissed attempt");
  assert.deepEqual(holdsOfFinalIntent(db, "s1", "intent-1", null), [], "a wish that becomes final while a run is working is not held by it either");
});

test("the attempt stays final: a dismissal is no way around the state trigger, and the attempt cannot be deleted", () => {
  const db = openDb();
  const id = seed(db, "1");
  makeUnknown(db, id);
  dismiss(db, id);
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'failed' WHERE id = ?").run(id), /attempt state is final/);
  assert.throws(() => db.prepare("DELETE FROM attempts WHERE id = ?").run(id), /never deleted/);
  assert.equal(getAttempt(db, id)!.status, "unknown");
});

test("a parked attempt that a lookup picked up again is working, so it locks the node until the lookup ends; failing again frees it", () => {
  const db = openDb();
  const id = seed(db, "1");
  transitionAttempt(db, { attemptId: id, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: id, from: "submitting", to: "accepted", patch: { providerTaskId: "t", stage: "resume-pending" } });
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "uncertain");
  dismiss(db, id);
  assert.equal(findNodeHold(db, "s1", "n1"), null, "parked and dismissed: the node is free");
  patchAttempt(db, id, ["accepted"], { stage: "resumed" });
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "in-progress", "the lookup is work in progress; a dismissal never hides that");
  assert.equal(judgeStepHolds(db, { node: { scope: "s1", nodeId: "n1" }, intent: null, supersedesAttemptId: undefined }).kind, "busy");
  assert.deepEqual(findIntentHolds(db, "s1", "intent-1"), [], "the wish's doubts do not list it: it is working, not in doubt");
  const wish = { scope: "s1", hash: "intent-1" };
  assert.equal(judgeStepHolds(db, { node: null, intent: wish, supersedesAttemptId: undefined, serializeWish: true }).kind, "busy", "a form's wish waits for the lookup, as it would for any work in progress");
  assert.equal(judgeStepHolds(db, { node: { scope: "s2", nodeId: "other" }, intent: wish, supersedesAttemptId: undefined }).kind, "free",
    "and a request that does not serialize its wish goes, exactly as it would beside work in progress that was never dismissed");
  transitionAttempt(db, { attemptId: id, from: "accepted", to: "unknown", patch: { reasonCode: "FAL_LOOKUP_FAILED" } });
  assert.equal(findNodeHold(db, "s1", "n1"), null, "it ended in doubt again and the user's decision still stands");
});

test("an undone dismissal holds again; a dismissal of one attempt leaves the other holds of the wish alone", () => {
  const db = openDb();
  const first = seed(db, "1");
  const second = seed(db, "2");
  makeUnknown(db, first);
  makeUnknown(db, second);
  const dismissal = dismiss(db, first);
  assert.deepEqual(findIntentHolds(db, "s1", "intent-1").map((hold) => hold.attemptId), [second], "the other attempt in doubt still holds the wish");
  db.prepare("UPDATE hold_dismissals SET revoked_at = 2 WHERE id = ?").run(dismissal);
  assert.equal(findIntentHolds(db, "s1", "intent-1").length, 2);
  assert.equal(activeDismissalsOf(db, [first, second]).size, 0);
});

test("a late success of a dismissed attempt is the attempt's own; the dismissal stays on record and is reported", () => {
  const db = openDb();
  const id = seed(db, "1");
  makeUnknown(db, id);
  dismiss(db, id);
  transitionAttempt(db, { attemptId: id, from: "unknown", to: "succeeded", patch: { resultFilename: "late.png", resultSha256: "ab", resultBytes: 1 } });
  assert.equal(getAttempt(db, id)!.status, "succeeded");
  assert.equal(db.prepare("SELECT count(*) FROM hold_dismissals WHERE attempt_id = ? AND revoked_at IS NULL").pluck().get(id), 1, "nothing revoked the record");
  assert.equal(dismissalResolver(db, [{ id }])(id), 1);
  assert.equal(dismissalResolver(db, [{ id }])("att_none"), null);
});

test("a hold says it can be looked at again exactly when look-again can do something, like the run view does", () => {
  const db = openDb();
  const parked = seed(db, "1");
  transitionAttempt(db, { attemptId: parked, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: parked, from: "submitting", to: "accepted", patch: { providerTaskId: "t", stage: "resume-pending" } });
  const ended = seed(db, "2", { intent: "intent-2" });
  transitionAttempt(db, { attemptId: ended, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: ended, from: "submitting", to: "accepted", patch: { providerTaskId: "t2", stage: "resume-pending" } });
  transitionAttempt(db, { attemptId: ended, from: "accepted", to: "unknown", patch: { reasonCode: "FAL_LOOKUP_FAILED" } });
  assert.deepEqual([findIntentHolds(db, "s1", "intent-1")[0]!.reconcilable, isReconcilable(getAttempt(db, parked)!)], [true, true], "a task waiting to be looked up can be looked up");
  assert.deepEqual([findIntentHolds(db, "s1", "intent-2")[0]!.reconcilable, isReconcilable(getAttempt(db, ended)!)], [false, false],
    "an attempt that ended unknown with only a task id has nothing for look-again to settle it with");
});
