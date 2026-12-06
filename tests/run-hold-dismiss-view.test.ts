import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { RUN_PLAN_SCHEMA_ID, type RunPlan } from "../shared/run/index.ts";
import { createRun, getAttempt, getRun, listAttempts, listSteps, transitionAttempt } from "../lib/engine/ledger.ts";
import { dismissalResolver } from "../lib/engine/holdDismissals.ts";
import { buildRunView, NO_TEXT, replayBody, toRunView } from "../lib/engine/runView.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";

function openDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  return db;
}

const plan: RunPlan = { schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId: "s1", graphVersion: 1, mode: "node", targets: ["n1"],
  spendCap: null, upstreamReuse: null, unchanged: [], summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] };

function seedUnknown(db: Database.Database): void {
  createRun(db, {
    runId: "run_1", requestId: "req_1", plan, fingerprint: "fp",
    steps: [{ id: "stp_1", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "ih", requestHash: "rh", reuse: { policy: "never", candidate: null, applied: false } }],
    attempts: [{ id: "att_1", stepId: "stp_1", number: 1, supersedes: null, provider: "grok", model: "grok-imagine-image-2.0", renderer: null, billing: "subscription",
      supportsReconcile: false, requestHash: "rh", inputHash: "ih", requestSnapshot: { prompt: "p" }, outputNodeId: "out_1", ownerPid: process.pid, ownerInstance: "inst" }],
  });
  transitionAttempt(db, { attemptId: "att_1", from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: "att_1", from: "submitting", to: "unknown", patch: { reasonCode: "GROK_UPSTREAM_ERROR" } });
}

test("a run view carries how the attempt is paid and, once dismissed, when; the run's own fields do not change", () => {
  const db = openDb();
  seedUnknown(db);
  const before = buildRunView(db, "run_1")!;
  assert.deepEqual([before.steps[0]!.attempts[0]!.billing, before.steps[0]!.attempts[0]!.dismissedAt], ["subscription", null]);
  db.prepare(`INSERT INTO hold_dismissals (id, decision_id, attempt_id, role, attempt_state, attempt_stage, reconcilable, origin, created_at)
    VALUES ('hdm_1', 'hdd_1', 'att_1', 'named', 'unknown', NULL, 0, 'api', 1234)`).run();
  const after = buildRunView(db, "run_1")!;
  assert.equal(after.steps[0]!.attempts[0]!.dismissedAt, 1234);
  assert.equal(after.steps[0]!.attempts[0]!.state, "unknown", "the view still says what the ledger says: it is not a failure");
  assert.equal(after.state, before.state);
  assert.deepEqual({ ...after.steps[0]!.attempts[0]!, dismissedAt: null }, before.steps[0]!.attempts[0]!);
});

test("every way to build a run view takes the dismissal lookup", () => {
  const db = openDb();
  seedUnknown(db);
  db.prepare(`INSERT INTO hold_dismissals (id, decision_id, attempt_id, role, attempt_state, attempt_stage, reconcilable, origin, created_at)
    VALUES ('hdm_1', 'hdd_1', 'att_1', 'named', 'unknown', NULL, 0, 'api', 77)`).run();
  const run = getRun(db, "run_1")!;
  const attempts = listAttempts(db, { runId: "run_1" });
  const direct = toRunView(run, listSteps(db, "run_1"), attempts, NO_TEXT, dismissalResolver(db, attempts));
  assert.equal(direct.steps[0]!.attempts[0]!.dismissedAt, 77);
  const replay = replayBody(db, run).run as typeof direct;
  assert.equal(replay.steps[0]!.attempts[0]!.dismissedAt, 77);
  assert.equal(getAttempt(db, "att_1")!.status, "unknown");
});

test("a view reads the dismissals of all its attempts with one query, not one per attempt", () => {
  const db = openDb();
  const ids = ["1", "2", "3"];
  createRun(db, {
    runId: "run_n", requestId: "req_n", plan, fingerprint: "fp-n",
    steps: ids.map((id, ordinal) => ({ id: `stp_${id}`, ordinal, nodeId: `n${id}`, nodeType: "image.generate", typeVersion: 1, inputHash: `ih${id}`, requestHash: `rh${id}`, reuse: { policy: "never" as const, candidate: null, applied: false } })),
    attempts: ids.map((id) => ({ id: `att_${id}`, stepId: `stp_${id}`, number: 1, supersedes: null, provider: "grok", model: "grok-imagine-image-2.0", renderer: null, billing: "subscription" as const,
      supportsReconcile: false, requestHash: `rh${id}`, inputHash: `ih${id}`, requestSnapshot: { prompt: "p" }, outputNodeId: `out_${id}`, ownerPid: process.pid, ownerInstance: "inst" })),
  });
  const run = getRun(db, "run_n")!;
  const attempts = listAttempts(db, { runId: "run_n" });
  assert.equal(attempts.length, 3);
  let reads = 0;
  const prepare = db.prepare.bind(db) as (sql: string) => unknown;
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => { if (/FROM hold_dismissals/.test(sql)) reads += 1; return prepare(sql); };
  toRunView(run, listSteps(db, "run_n"), attempts, NO_TEXT, dismissalResolver(db, attempts));
  assert.equal(reads, 1);
});
