import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { RUN_PLAN_SCHEMA_ID, type RunPlan } from "../shared/run/index.ts";
import { createRun } from "../lib/engine/ledger.ts";
import { migrateRunLedger, RUN_LEDGER_SCHEMA_KEY, RUN_LEDGER_SCHEMA_VERSION } from "../lib/engine/schema.ts";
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

function seedAttempt(db: Database.Database, suffix: string): string {
  const attemptId = `att_${suffix}`;
  createRun(db, {
    runId: `run_${suffix}`, requestId: `req_${suffix}`, plan, fingerprint: `fp_${suffix}`,
    steps: [{ id: `stp_${suffix}`, ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: `ih_${suffix}`, requestHash: `rh_${suffix}`, reuse }],
    attempts: [{ id: attemptId, stepId: `stp_${suffix}`, number: 1, supersedes: null, provider: "grok", model: "m", renderer: null, billing: "subscription",
      supportsReconcile: false, requestHash: `rh_${suffix}`, inputHash: `ih_${suffix}`, requestSnapshot: { prompt: "p" },
      outputNodeId: `out_${suffix}`, ownerPid: process.pid, ownerInstance: "inst" }],
  });
  return attemptId;
}

function dismiss(db: Database.Database, attemptId: string, decisionId = newDismissalDecisionId()): string {
  const id = newDismissalId();
  db.prepare(`INSERT INTO hold_dismissals (id, decision_id, attempt_id, role, attempt_state, attempt_stage, reconcilable, origin, created_at)
    VALUES (?, ?, ?, 'named', 'unknown', NULL, 0, 'api', 1)`).run(id, decisionId, attemptId);
  return id;
}

const objects = (db: Database.Database, type: "table" | "index" | "trigger") =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = ?").all(type) as Array<{ name: string }>).map((row) => row.name);

test("a new database has the dismissal table, its indexes and triggers, and the evidence triggers are still there", () => {
  const db = openDb();
  assert.equal(db.prepare("SELECT value FROM _meta WHERE key = ?").pluck().get(RUN_LEDGER_SCHEMA_KEY), RUN_LEDGER_SCHEMA_VERSION);
  assert.equal(RUN_LEDGER_SCHEMA_VERSION, "8");
  assert.ok(objects(db, "table").includes("hold_dismissals"));
  assert.ok(["idx_hold_dismissals_decision", "idx_hold_dismissals_active"].every((name) => objects(db, "index").includes(name)));
  assert.ok(["hold_dismissals_are_records", "hold_dismissals_revoke_once", "attempts_are_evidence", "attempts_terminal_is_final"].every((name) => objects(db, "trigger").includes(name)));
});

test("a schema 7 database is raised without inventing a dismissal, and migrating twice changes nothing", () => {
  const db = openDb();
  const attemptId = seedAttempt(db, "a");
  db.exec("DROP TRIGGER hold_dismissals_are_records; DROP TRIGGER hold_dismissals_revoke_once; DROP TABLE hold_dismissals");
  db.prepare("UPDATE _meta SET value = '7' WHERE key = ?").run(RUN_LEDGER_SCHEMA_KEY);
  migrateRunLedger(db);
  assert.equal(db.prepare("SELECT value FROM _meta WHERE key = ?").pluck().get(RUN_LEDGER_SCHEMA_KEY), "8");
  assert.equal(db.prepare("SELECT count(*) FROM hold_dismissals").pluck().get(), 0);
  assert.equal(db.prepare("SELECT count(*) FROM attempts WHERE id = ?").pluck().get(attemptId), 1);
  migrateRunLedger(db);
  assert.equal(db.prepare("SELECT count(*) FROM hold_dismissals").pluck().get(), 0);
});

test("a build that rewrites the marker to 7 leaves the dismissals, and raising it again keeps them", () => {
  const db = openDb();
  const attemptId = seedAttempt(db, "b");
  const id = dismiss(db, attemptId);
  db.prepare("UPDATE _meta SET value = '7' WHERE key = ?").run(RUN_LEDGER_SCHEMA_KEY);
  migrateRunLedger(db);
  assert.equal(db.prepare("SELECT value FROM _meta WHERE key = ?").pluck().get(RUN_LEDGER_SCHEMA_KEY), "8");
  assert.equal(db.prepare("SELECT attempt_id FROM hold_dismissals WHERE id = ?").pluck().get(id), attemptId);
});

test("a dismissal is never deleted and no column of it changes except revoked_at, once", () => {
  const db = openDb();
  const attemptId = seedAttempt(db, "c");
  const id = dismiss(db, attemptId);
  assert.throws(() => db.prepare("DELETE FROM hold_dismissals WHERE id = ?").run(id), /never deleted/);
  for (const column of ["decision_id", "attempt_id", "role", "attempt_state", "origin"]) {
    assert.throws(() => db.prepare(`UPDATE hold_dismissals SET ${column} = 'x' WHERE id = ?`).run(id), /only revoked, once/, column);
  }
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET created_at = 2 WHERE id = ?").run(id), /only revoked, once/);
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET reconcilable = 1 WHERE id = ?").run(id), /only revoked, once/);
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET attempt_stage = 'resume-pending' WHERE id = ?").run(id), /only revoked, once/);
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET revoked_at = NULL WHERE id = ?").run(id), /only revoked, once/);
  db.prepare("UPDATE hold_dismissals SET revoked_at = 5 WHERE id = ?").run(id);
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET revoked_at = 6 WHERE id = ?").run(id), /only revoked, once/);
  assert.throws(() => db.prepare("UPDATE hold_dismissals SET revoked_at = NULL WHERE id = ?").run(id), /only revoked, once/);
  assert.equal(db.prepare("SELECT revoked_at FROM hold_dismissals WHERE id = ?").pluck().get(id), 5);
});

test("one attempt has at most one active dismissal, and may be dismissed again after an undo", () => {
  const db = openDb();
  const attemptId = seedAttempt(db, "d");
  const first = dismiss(db, attemptId);
  assert.throws(() => dismiss(db, attemptId), /UNIQUE/);
  db.prepare("UPDATE hold_dismissals SET revoked_at = 9 WHERE id = ?").run(first);
  dismiss(db, attemptId);
  assert.equal(db.prepare("SELECT count(*) FROM hold_dismissals WHERE attempt_id = ?").pluck().get(attemptId), 2);
  assert.equal(db.prepare("SELECT count(*) FROM hold_dismissals WHERE attempt_id = ? AND revoked_at IS NULL").pluck().get(attemptId), 1);
});

test("a dismissal needs a real attempt and does not let the attempt be deleted", () => {
  const db = openDb();
  assert.throws(() => dismiss(db, "att_missing"), /FOREIGN KEY/);
  const attemptId = seedAttempt(db, "e");
  dismiss(db, attemptId);
  assert.throws(() => db.prepare("DELETE FROM attempts WHERE id = ?").run(attemptId), /never deleted/);
});
