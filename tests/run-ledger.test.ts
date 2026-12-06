import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  ATTEMPT_STATES, ATTEMPT_TRANSITIONS, canTransition, runStateFromSteps, RUN_PLAN_SCHEMA_ID, type RunPlan,
} from "../shared/run/index.ts";
import {
  createRun, findNodeHold, findOpenStepForNode, findSucceededByInputHash, getAttempt, getRun, getRunByRequestId, latestAttemptForNode,
  listAttempts, listAttemptsInStates, listRuns, listSteps, LedgerConflictError, patchAttempt, skipStep, transitionAttempt,
} from "../lib/engine/ledger.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";
import { buildRunView } from "../lib/engine/runView.ts";

function openDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  return db;
}

function plan(overrides: Partial<RunPlan> = {}): RunPlan {
  return { schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId: "s1", graphVersion: 3, mode: "node", targets: ["n1"],
    spendCap: null, upstreamReuse: null, unchanged: [], summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } },
    steps: [], ...overrides };
}

const reuse = { policy: "never" as const, candidate: null, applied: false };

function seed(db: Database.Database, suffix = "1", overrides: { sessionId?: string | null } = {}) {
  const runId = `run_${suffix}`, stepId = `stp_${suffix}`, attemptId = `att_${suffix}`;
  const run = createRun(db, {
    runId, requestId: `req_${suffix}`, plan: plan({ sessionId: overrides.sessionId === undefined ? "s1" : overrides.sessionId }),
    fingerprint: `fp_${suffix}`,
    steps: [{ id: stepId, ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: `ih_${suffix}`, requestHash: `rh_${suffix}`, reuse }],
    attempts: [{ id: attemptId, stepId, number: 1, supersedes: null, provider: "oauth", model: "m", renderer: null, billing: "subscription",
      supportsReconcile: false, requestHash: `rh_${suffix}`, inputHash: `ih_${suffix}`, requestSnapshot: { prompt: "p" },
      outputNodeId: `n_out_${suffix}`, ownerPid: process.pid, ownerInstance: "inst" }],
  });
  return { run, runId, stepId, attemptId };
}

test("the state machine allows only forward moves; unknown is final except for a late, verified success", () => {
  assert.deepEqual([...ATTEMPT_STATES], ["planned", "submitting", "accepted", "awaiting_user", "succeeded", "failed", "unknown", "canceled"]);
  assert.equal(canTransition("planned", "submitting"), true);
  assert.equal(canTransition("planned", "succeeded"), false, "nothing is a success without having been submitted");
  assert.equal(canTransition("submitting", "accepted"), true);
  assert.equal(canTransition("accepted", "submitting"), false);
  for (const final of ["succeeded", "failed", "canceled"] as const) {
    assert.deepEqual(ATTEMPT_TRANSITIONS[final], [], `${final} is final`);
  }
  assert.deepEqual(ATTEMPT_TRANSITIONS.unknown, ["succeeded"], "a paid result that turns up late is attributed, nothing else leaves unknown");
  assert.equal(canTransition("unknown", "submitting"), false, "unknown is never resubmitted");
  assert.equal(canTransition("unknown", "failed"), false);
  assert.equal(canTransition("unknown", "canceled"), false);
});

test("a run's state follows its steps and the worst settled outcome wins", () => {
  assert.equal(runStateFromSteps([]), "planned");
  assert.equal(runStateFromSteps(["planned"]), "planned");
  assert.equal(runStateFromSteps(["submitting"]), "running");
  assert.equal(runStateFromSteps(["succeeded", "accepted"]), "running");
  assert.equal(runStateFromSteps(["succeeded", "planned"]), "running");
  assert.equal(runStateFromSteps(["succeeded", "unknown", "failed"]), "unknown");
  assert.equal(runStateFromSteps(["succeeded", "failed"]), "failed");
  assert.equal(runStateFromSteps(["succeeded", "canceled"]), "canceled");
  assert.equal(runStateFromSteps(["succeeded", "succeeded"]), "succeeded");
});

test("migration is idempotent and records the schema version", () => {
  const db = openDb();
  migrateRunLedger(db);
  migrateRunLedger(db);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
  assert.ok(["attempts", "run_steps", "runs"].every((name) => tables.includes(name)));
  assert.equal((db.prepare("SELECT value FROM _meta WHERE key = 'run_ledger_schema'").get() as { value: string }).value, "8");
});

test("createRun commits run, step and attempt together; the attempt starts planned", () => {
  const db = openDb();
  const { run, attemptId } = seed(db);
  assert.equal(run.status, "planned");
  assert.equal(getRunByRequestId(db, "req_1")?.id, "run_1");
  const attempt = getAttempt(db, attemptId)!;
  assert.equal(attempt.status, "planned");
  assert.equal(attempt.submittedAt, null);
  assert.deepEqual(attempt.requestSnapshot, { prompt: "p" });
  assert.equal(listSteps(db, "run_1")[0]!.latestAttemptId, attemptId);
});

test("a request id can only be used by one run", () => {
  const db = openDb();
  seed(db);
  assert.throws(() => createRun(db, { runId: "run_other", requestId: "req_1", plan: plan(), fingerprint: "fp",
    steps: [{ id: "stp_other", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "i", requestHash: "r", reuse }],
    attempts: [] }), /UNIQUE constraint failed: runs.request_id/);
  assert.equal(listRuns(db).length, 1, "the failed insert left nothing behind");
  assert.equal(db.prepare("SELECT count(*) AS n FROM run_steps").pluck().get(), 1);
});

test("transitions are compare-and-set and aggregate into step and run", () => {
  const db = openDb();
  const { attemptId, stepId } = seed(db);
  const submitting = transitionAttempt(db, { attemptId, from: "planned", to: "submitting" })!;
  assert.equal(submitting.status, "submitting");
  assert.ok(submitting.submittedAt);
  assert.equal(getRun(db, "run_1")!.status, "running");
  assert.equal(transitionAttempt(db, { attemptId, from: "planned", to: "submitting" }), null, "second writer loses");
  const accepted = transitionAttempt(db, { attemptId, from: "submitting", to: "accepted", patch: { providerTaskId: "task-1", stage: "polling" } })!;
  assert.equal(accepted.providerTaskId, "task-1");
  assert.ok(accepted.acceptedAt);
  const done = transitionAttempt(db, { attemptId, from: ["submitting", "accepted"], to: "succeeded",
    patch: { resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 3 } })!;
  assert.equal(done.resultFilename, "n_out_1.png");
  assert.ok(done.finishedAt);
  assert.equal(listSteps(db, "run_1").find((step) => step.id === stepId)!.status, "succeeded");
  const run = getRun(db, "run_1")!;
  assert.equal(run.status, "succeeded");
  assert.ok(run.finishedAt);
});

test("an edge outside the state machine is refused before touching the row", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  assert.throws(() => transitionAttempt(db, { attemptId, from: "planned", to: "succeeded" }), LedgerConflictError);
  assert.equal(getAttempt(db, attemptId)!.status, "planned");
});

test("the database refuses to change or delete a final attempt even from raw SQL", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "X", reason: "lost" } });
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'submitting' WHERE id = ?").run(attemptId), /final/);
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'succeeded' WHERE id = ?").run(attemptId), /final/);
  assert.throws(() => db.prepare("DELETE FROM attempts WHERE id = ?").run(attemptId), /never deleted/);
  assert.throws(() => db.prepare("DELETE FROM run_steps WHERE run_id = 'run_1'").run(), /FOREIGN KEY/);
  assert.throws(() => db.prepare("DELETE FROM runs WHERE id = 'run_1'").run(), /FOREIGN KEY/);
  assert.equal(getAttempt(db, attemptId)!.status, "unknown");
  // Non-state columns of a final attempt may still be annotated (the evidence stays readable).
  db.prepare("UPDATE attempts SET reason = ? WHERE id = ?").run("annotated", attemptId);
  assert.equal(getAttempt(db, attemptId)!.reason, "annotated");
});

test("a new attempt after unknown is a new row that points at the old one; the old evidence stays", () => {
  const db = openDb();
  const first = seed(db, "1");
  transitionAttempt(db, { attemptId: first.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: first.attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "RECEIPT_LOST" } });
  const second = seed(db, "2");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(first.attemptId, second.attemptId);
  assert.equal(getAttempt(db, first.attemptId)!.status, "unknown");
  assert.equal(getAttempt(db, first.attemptId)!.reasonCode, "RECEIPT_LOST");
  assert.equal(getAttempt(db, second.attemptId)!.supersedes, first.attemptId);
  assert.equal(latestAttemptForNode(db, "s1", "n1")!.id, second.attemptId);
});

test("patchAttempt only touches attempts in the allowed states", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  assert.equal(patchAttempt(db, attemptId, ["submitting"], { stage: "x" }), false, "still planned");
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  assert.equal(patchAttempt(db, attemptId, ["submitting", "accepted"], { stage: "committing",
    commitIntent: { image: { staging: "s", final: "f", sha256: "h", bytes: 1 }, sidecar: { staging: "s2", final: "f2", sha256: "h2", bytes: 2 } } }), true);
  const attempt = getAttempt(db, attemptId)!;
  assert.equal(attempt.stage, "committing");
  assert.equal(attempt.commitIntent?.image.final, "f");
  assert.equal(attempt.status, "submitting");
});

test("the open-node check and the input-hash lookup see exactly the right rows", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  assert.deepEqual(findOpenStepForNode(db, "s1", "n1"), { runId: "run_1", requestId: "req_1" });
  assert.equal(findOpenStepForNode(db, "s2", "n1"), null, "another session");
  assert.equal(findOpenStepForNode(db, "s1", "n2"), null, "another node");
  assert.equal(findSucceededByInputHash(db, "ih_1"), null);
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 1 } });
  assert.equal(findOpenStepForNode(db, "s1", "n1"), null, "a finished step no longer blocks the node");
  assert.equal(findSucceededByInputHash(db, "ih_1")!.id, attemptId);
  assert.equal(findSucceededByInputHash(db, "other"), null);
});

test("a direct run has no session and is listed by request id", () => {
  const db = openDb();
  seed(db, "9", { sessionId: null });
  assert.equal(getRunByRequestId(db, "req_9")!.sessionId, null);
  assert.equal(findOpenStepForNode(db, "s1", "n1"), null);
  assert.deepEqual(listRuns(db, { requestId: "req_9" }).map((run) => run.id), ["run_9"]);
  assert.deepEqual(listRuns(db, { sessionId: "s1" }), []);
});

test("listAttemptsInStates returns only attempts in those states", () => {
  const db = openDb();
  const a = seed(db, "1"), b = seed(db, "2");
  transitionAttempt(db, { attemptId: b.attemptId, from: "planned", to: "submitting" });
  assert.deepEqual(listAttemptsInStates(db, ["planned"]).map((attempt) => attempt.id), [a.attemptId]);
  assert.deepEqual(listAttemptsInStates(db, ["submitting", "accepted"]).map((attempt) => attempt.id), [b.attemptId]);
});

test("the run view exposes attempts and the verified result, not request snapshots", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 7 } });
  const view = buildRunView(db, "run_1")!;
  assert.equal(view.state, "succeeded");
  assert.equal(view.steps[0]!.attempts[0]!.result?.nodeId, "n_out_1");
  assert.equal(view.steps[0]!.attempts[0]!.result?.bytes, 7);
  assert.equal(JSON.stringify(view).includes("requestSnapshot"), false);
  assert.equal(listAttempts(db, { stepId: "stp_1" }).length, 1);
});

test("a reused step completes the run without an attempt", () => {
  const db = openDb();
  const run = createRun(db, {
    runId: "run_r", requestId: "req_r", plan: plan(), fingerprint: "fp",
    steps: [{ id: "stp_r", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "ih", requestHash: "rh",
      reuse: { policy: "if-same-input", candidate: { attemptId: "att_old", resultNodeId: "n_old", resultFilename: "n_old.png", resultSha256: "ab" }, applied: true },
      reusedFromAttemptId: "att_old" }],
    attempts: [],
  });
  assert.equal(run.status, "succeeded");
  assert.ok(run.finishedAt);
  const view = buildRunView(db, "run_r")!;
  assert.equal(view.steps[0]!.reusedFromAttemptId, "att_old");
  assert.deepEqual(view.steps[0]!.attempts, []);
});

test("the database lets an unknown attempt become succeeded only together with the verified result, and nothing else leave unknown", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "RECOVERY_FAILED" } });
  for (const to of ["submitting", "accepted", "failed", "canceled", "planned"]) {
    assert.throws(() => db.prepare("UPDATE attempts SET status = ? WHERE id = ?").run(to, attemptId), /final/, `unknown -> ${to}`);
  }
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'succeeded' WHERE id = ?").run(attemptId), /final/, "no result file recorded");
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'succeeded', result_sha256 = 'ab' WHERE id = ?").run(attemptId), /final/, "no result file name");
  assert.throws(() => transitionAttempt(db, { attemptId, from: "unknown", to: "succeeded", patch: { stage: "recovered" } }), /final/);
  const done = transitionAttempt(db, { attemptId, from: "unknown", to: "succeeded",
    patch: { stage: "recovered", resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 3 } })!;
  assert.equal(done.status, "succeeded");
  assert.equal(getRun(db, "run_1")!.status, "succeeded");
  assert.throws(() => db.prepare("UPDATE attempts SET status = 'unknown' WHERE id = ?").run(attemptId), /final/, "a succeeded attempt is final");
});

test("the database accepts unknown -> succeeded only when the file name and hash are NEW in that statement, not repeated from the row", () => {
  const db = openDb();
  const { attemptId } = seed(db);
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "RECOVERY_FAILED" } });
  // An earlier write left a file name and hash on the unknown row (only the result columns, state unchanged).
  db.prepare("UPDATE attempts SET result_filename = 'n_out_1.png', result_sha256 = 'ab', result_bytes = 3 WHERE id = ?").run(attemptId);
  assert.equal(getAttempt(db, attemptId)!.status, "unknown");
  const flip = (sql: string) => () => db.prepare(sql).run(attemptId);
  assert.throws(flip("UPDATE attempts SET status = 'succeeded' WHERE id = ?"), /final/, "columns already present: nothing new was recorded");
  assert.throws(flip("UPDATE attempts SET status = 'succeeded', result_filename = 'n_out_1.png', result_sha256 = 'ab' WHERE id = ?"), /final/, "the same values written again are not new");
  assert.throws(flip("UPDATE attempts SET status = 'succeeded', result_sha256 = 'cd' WHERE id = ?"), /final/, "only the hash changed: the file name is not new");
  assert.throws(flip("UPDATE attempts SET status = 'succeeded', result_filename = 'other.png' WHERE id = ?"), /final/, "only the file name changed: the hash is not new");
  assert.equal(getAttempt(db, attemptId)!.status, "unknown");
  const done = transitionAttempt(db, { attemptId, from: "unknown", to: "succeeded",
    patch: { resultFilename: "n_out_1_late.png", resultSha256: "cd", resultBytes: 3 } });
  assert.equal(done?.status, "succeeded", "a statement that newly records both is the allowed one");
});

test("schema 4 clears result columns that an older engine wrote at the commit intent, keeps the intent and every succeeded result", () => {
  const db = openDb();
  const unknown = seed(db, "1");
  transitionAttempt(db, { attemptId: unknown.attemptId, from: "planned", to: "submitting" });
  const intent = { image: { staging: "/g/.s1", final: "/g/n_out_1.png", sha256: "ab", bytes: 3 }, sidecar: { staging: "/g/.s2", final: "/g/n_out_1.png.json", sha256: "cd", bytes: 2 } };
  patchAttempt(db, unknown.attemptId, ["submitting"], { stage: "committing", commitIntent: intent, resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 3 });
  transitionAttempt(db, { attemptId: unknown.attemptId, from: "submitting", to: "unknown", patch: { reasonCode: "RECOVERY_FAILED" } });
  const ok = seed(db, "2");
  transitionAttempt(db, { attemptId: ok.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: ok.attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: "n_out_2.png", resultSha256: "ef", resultBytes: 5 } });
  // Back to what schema 3 left behind.
  db.prepare("UPDATE _meta SET value = '3' WHERE key = 'run_ledger_schema'").run();
  migrateRunLedger(db);
  const migrated = getAttempt(db, unknown.attemptId)!;
  assert.deepEqual([migrated.resultFilename, migrated.resultSha256, migrated.resultBytes], [null, null, null]);
  assert.deepEqual(migrated.commitIntent, intent, "the intent still holds the facts");
  assert.equal(getAttempt(db, ok.attemptId)!.resultSha256, "ef");
  // And the late success the commit recovery performs is a NEW recording of the result, which the trigger lets through.
  const late = transitionAttempt(db, { attemptId: unknown.attemptId, from: "unknown", to: "succeeded",
    patch: { stage: "recovered", resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 3 } });
  assert.equal(late?.status, "succeeded");
  // A second migration run changes nothing.
  migrateRunLedger(db);
  assert.equal(getAttempt(db, unknown.attemptId)!.resultSha256, "ab");
});

test("a database created by schema 1 is migrated in place: the owner start time column and the new final-state rule", () => {
  const db = openDb();
  seed(db);
  db.exec(`ALTER TABLE attempts DROP COLUMN owner_started_at; DROP TRIGGER attempts_terminal_is_final;
    CREATE TRIGGER attempts_terminal_is_final BEFORE UPDATE OF status ON attempts
    WHEN OLD.status IN ('succeeded', 'failed', 'unknown', 'canceled') AND NEW.status <> OLD.status
    BEGIN SELECT RAISE(ABORT, 'attempt state is final'); END;`);
  db.prepare("INSERT OR REPLACE INTO _meta (key, value) VALUES ('run_ledger_schema', '1')").run();
  migrateRunLedger(db);
  assert.ok((db.prepare("PRAGMA table_info(attempts)").all() as Array<{ name: string }>).some((column) => column.name === "owner_started_at"));
  assert.equal(getAttempt(db, "att_1")!.ownerStartedAt, null, "an old row has no recorded start time");
  assert.equal(getAttempt(db, "att_1")!.status, "planned", "rows survive");
  transitionAttempt(db, { attemptId: "att_1", from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: "att_1", from: "submitting", to: "unknown" });
  const late = transitionAttempt(db, { attemptId: "att_1", from: "unknown", to: "succeeded",
    patch: { resultFilename: "n_out_1.png", resultSha256: "ab", resultBytes: 1 } });
  assert.equal(late?.status, "succeeded", "the replaced trigger allows the late success");
});

test("what holds a node: working attempts and attempts in doubt, until a later attempt supersedes them", () => {
  const db = openDb();
  const first = seed(db, "1");
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "in-progress", "planned");
  assert.equal(findNodeHold(db, "s2", "n1"), null, "another session");
  transitionAttempt(db, { attemptId: first.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: first.attemptId, from: "submitting", to: "accepted", patch: { providerTaskId: "t", stage: "provider-accepted" } });
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "in-progress", "accepted and being polled");
  patchAttempt(db, first.attemptId, ["accepted"], { stage: "resume-pending" });
  const parked = findNodeHold(db, "s1", "n1")!;
  assert.deepEqual([parked.kind, parked.state, parked.attemptId], ["uncertain", "accepted", first.attemptId], "parked for a lookup: it holds the node, in doubt");
  assert.deepEqual(findOpenStepForNode(db, "s1", "n1"), { runId: "run_1", requestId: "req_1" }, "and it is still an open step");

  const second = seed(db, "2");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(first.attemptId, second.attemptId);
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, second.attemptId, "the planned superseder is what is working on the node");
  transitionAttempt(db, { attemptId: second.attemptId, from: "planned", to: "failed" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, first.attemptId, "a superseder that failed before it was sent spent nothing: the earlier attempt holds again");
  assert.equal(getAttempt(db, first.attemptId)!.status, "accepted", "the superseded attempt itself is untouched");

  const third = seed(db, "3");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(first.attemptId, third.attemptId);
  transitionAttempt(db, { attemptId: third.attemptId, from: "planned", to: "submitting" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, third.attemptId, "once the superseder was sent it is the one that holds the node");
  transitionAttempt(db, { attemptId: third.attemptId, from: "submitting", to: "failed" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, first.attemptId,
    "a sent superseder that definitely failed produced nothing: the earlier attempt is still in doubt, and a further call needs a new confirmation");
  const fourth = seed(db, "4");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(first.attemptId, fourth.attemptId);
  transitionAttempt(db, { attemptId: fourth.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: fourth.attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: "n_out_4.png", resultSha256: "ab", resultBytes: 1 } });
  assert.equal(findNodeHold(db, "s1", "n1"), null, "the node has its result now");
});

test("a superseder releases the earlier attempt only by succeeding, and a success further down the chain counts", () => {
  const db = openDb();
  const earlier = seed(db, "1");
  transitionAttempt(db, { attemptId: earlier.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: earlier.attemptId, from: "submitting", to: "unknown" });
  const ends: Array<[string, (seeded: { attemptId: string; stepId: string }) => void]> = [
    ["canceled", ({ attemptId }) => { transitionAttempt(db, { attemptId, from: "planned", to: "canceled" }); }],
    ["failed before submit", ({ attemptId }) => { transitionAttempt(db, { attemptId, from: "planned", to: "failed", patch: { stage: "not-sent" } }); }],
    ["skipped", ({ stepId }) => { assert.ok(skipStep(db, stepId, "UPSTREAM_FAILED", "x")); }],
  ];
  ends.forEach(([label, end], index) => {
    const superseder = seed(db, String(index + 2));
    db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(earlier.attemptId, superseder.attemptId);
    end(superseder);
    assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, earlier.attemptId, label);
  });
  // Sent, but the outcome is unknown too: it is the newer hold and is the one reported; the earlier one is still in doubt.
  const second = seed(db, "8");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(earlier.attemptId, second.attemptId);
  transitionAttempt(db, { attemptId: second.attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: second.attemptId, from: "submitting", to: "unknown" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, second.attemptId);
  // The user accepts the newer one in doubt as well; its superseder succeeds. The node has its result, so neither holds it.
  const third = seed(db, "9");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(second.attemptId, third.attemptId);
  transitionAttempt(db, { attemptId: third.attemptId, from: "planned", to: "submitting" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, third.attemptId, "working");
  transitionAttempt(db, { attemptId: third.attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: "n_out_9.png", resultSha256: "ab", resultBytes: 1 } });
  assert.equal(findNodeHold(db, "s1", "n1"), null, "a success anywhere down the supersede chain releases every attempt before it");
});

test("an unknown attempt and a received-but-unsaved result hold the node as in doubt; failed and canceled do not", () => {
  const db = openDb();
  const a = seed(db, "1");
  transitionAttempt(db, { attemptId: a.attemptId, from: "planned", to: "submitting" });
  patchAttempt(db, a.attemptId, ["submitting"], { stage: "commit-failed" });
  assert.equal(findNodeHold(db, "s1", "n1")?.kind, "uncertain", "commit-failed: the paid result is staged, not stored");
  transitionAttempt(db, { attemptId: a.attemptId, from: "submitting", to: "unknown" });
  assert.equal(findNodeHold(db, "s1", "n1")?.state, "unknown");
  const b = seed(db, "2");
  db.prepare("UPDATE attempts SET supersedes_attempt_id = ? WHERE id = ?").run(a.attemptId, b.attemptId);
  transitionAttempt(db, { attemptId: b.attemptId, from: "planned", to: "canceled" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, a.attemptId, "a superseder canceled before it was sent does not release the unknown attempt");
  const c = seed(db, "3");
  transitionAttempt(db, { attemptId: c.attemptId, from: "planned", to: "failed" });
  assert.equal(findNodeHold(db, "s1", "n1")?.attemptId, a.attemptId, "failed and canceled attempts of the node hold nothing themselves");
});
