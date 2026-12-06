import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  ATTEMPT_TRANSITIONS, canTransition, isTerminalRunState, runStateFromSteps, RUN_PLAN_SCHEMA_ID, RUN_STATES, SKIP_REASONS, canvasGraphToWorkflow,
  type RunPlan,
} from "../shared/index.ts";
import {
  cancelUnsubmitted, createRun, finalizePlannedHashes, getAttempt, getRun, getRunByJobRequestId, isStepJobRequestId, lastSuccessOfNode,
  listAttempts, listRuns, listSteps, skipStep, transitionAttempt,
} from "../lib/engine/ledger.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";
import { buildRunView } from "../lib/engine/runView.ts";
import { dependencyOrder, imageAncestors, imageParents } from "../lib/engine/runGraph.ts";
import { checkSpendCap, estimateStep, summarizeEstimates } from "../lib/engine/estimate.ts";

function openDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  return db;
}

const reuse = { policy: "never" as const, candidate: null, applied: false };
const plan = (sessionId = "s1"): RunPlan => ({ schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId, graphVersion: 1, mode: "upstream", targets: ["c"], spendCap: null,
  upstreamReuse: "if-same-input", unchanged: [], summary: { run: 3, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] });

/** A run of three chained steps a, b, c; each with one planned attempt. */
function chain(db: Database.Database, suffix = "1", sessionId = "s1") {
  const ids = ["a", "b", "c"].map((node) => ({ node, stepId: `stp_${suffix}_${node}`, attemptId: `att_${suffix}_${node}` }));
  createRun(db, { runId: `run_${suffix}`, requestId: `req_${suffix}`, plan: plan(sessionId), fingerprint: `fp_${suffix}`,
    steps: ids.map(({ node, stepId }, ordinal) => ({ id: stepId, ordinal, nodeId: node, nodeType: "image.generate", typeVersion: 1, inputHash: `ih_${suffix}_${node}`,
      requestHash: `rh_${suffix}_${node}`, reuse, jobRequestId: node === "c" ? `req_${suffix}` : `req_${suffix}.${ordinal}` })),
    attempts: ids.map(({ node, stepId, attemptId }) => ({ id: attemptId, stepId, number: 1, supersedes: null, provider: "oauth", model: "m", renderer: null, billing: "subscription",
      supportsReconcile: false, requestHash: `rh_${suffix}_${node}`, inputHash: `ih_${suffix}_${node}`, requestSnapshot: { inputs: [] }, outputNodeId: `n_out_${suffix}_${node}`,
      ownerPid: process.pid, ownerInstance: "inst" })) });
  return { runId: `run_${suffix}`, ids, attempt: (node: string) => ids.find((entry) => entry.node === node)!.attemptId, step: (node: string) => ids.find((entry) => entry.node === node)!.stepId };
}

const succeed = (db: Database.Database, attemptId: string, sha = `sha_${attemptId}`) => {
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  return transitionAttempt(db, { attemptId, from: "submitting", to: "succeeded", patch: { resultFilename: `${attemptId}.png`, resultSha256: sha, resultBytes: 3 } })!;
};

test("run states: skipped and awaiting steps, and a run blocked by something in doubt", () => {
  assert.ok((RUN_STATES as readonly string[]).includes("blocked_unknown") && (RUN_STATES as readonly string[]).includes("awaiting_user"));
  assert.equal(runStateFromSteps(["succeeded", "planned"]), "running", "between two steps");
  assert.equal(runStateFromSteps(["succeeded", "awaiting_user", "planned"]), "awaiting_user", "nothing in flight, one waiting for the user");
  assert.equal(runStateFromSteps(["submitting", "awaiting_user"]), "running", "something in flight wins");
  assert.equal(runStateFromSteps(["succeeded", "failed", "skipped"]), "failed");
  assert.equal(runStateFromSteps(["succeeded", "unknown", "skipped"]), "unknown");
  assert.equal(runStateFromSteps(["succeeded", "unknown", "skipped"], true), "blocked_unknown");
  assert.equal(runStateFromSteps(["succeeded", "succeeded", "skipped"]), "canceled", "a plan left unfinished is not a success");
  assert.equal(runStateFromSteps(["canceled", "canceled"]), "canceled");
  assert.equal(isTerminalRunState("awaiting_user"), false);
  assert.equal(isTerminalRunState("blocked_unknown"), true);
});

test("awaiting_user is entered from planned and left only to a decision; it is not terminal", () => {
  assert.equal(canTransition("planned", "awaiting_user"), true);
  assert.deepEqual(ATTEMPT_TRANSITIONS.awaiting_user, ["succeeded", "failed", "canceled"]);
  assert.equal(canTransition("awaiting_user", "submitting"), false, "a waiting step is never sent");
  assert.equal(canTransition("submitting", "awaiting_user"), false);
  const db = openDb();
  const run = chain(db);
  transitionAttempt(db, { attemptId: run.attempt("a"), from: "planned", to: "awaiting_user" });
  assert.equal(getAttempt(db, run.attempt("a"))!.finishedAt, null);
  assert.equal(getRun(db, run.runId)!.status, "awaiting_user");
  assert.equal(buildRunView(db, run.runId)!.steps[0]!.attempts[0]!.reconcilable, false);
});

test("skipStep cancels a planned attempt that was never sent and records why; the run's state follows", () => {
  const db = openDb();
  const run = chain(db);
  succeed(db, run.attempt("a"));
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "submitting", to: "failed", patch: { reasonCode: "X" } });
  assert.equal(skipStep(db, run.step("c"), SKIP_REASONS.upstreamFailed, "b failed"), true);
  const c = listSteps(db, run.runId).find((step) => step.nodeId === "c")!;
  assert.equal(c.status, "skipped");
  assert.equal(c.reasonCode, "UPSTREAM_FAILED");
  const attempt = getAttempt(db, run.attempt("c"))!;
  assert.equal(attempt.status, "canceled");
  assert.equal(attempt.submittedAt, null);
  assert.ok(attempt.finishedAt);
  assert.equal(getRun(db, run.runId)!.status, "failed");
  assert.equal(skipStep(db, run.step("c"), SKIP_REASONS.upstreamFailed, "again"), false, "once");
  assert.equal(skipStep(db, run.step("a"), SKIP_REASONS.upstreamFailed, "a is done"), false, "a step that was sent cannot be skipped");
  assert.equal(getAttempt(db, run.attempt("a"))!.status, "succeeded");
});

test("a run that skipped steps because of something in doubt is blocked_unknown, and stays so", () => {
  const db = openDb();
  const run = chain(db);
  succeed(db, run.attempt("a"));
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "submitting", to: "unknown", patch: { reasonCode: "NETWORK_FAILED" } });
  assert.equal(getRun(db, run.runId)!.status, "running", "c is still waiting");
  skipStep(db, run.step("c"), SKIP_REASONS.upstreamUnknown, "b is in doubt");
  assert.equal(getRun(db, run.runId)!.status, "blocked_unknown");
  assert.ok(getRun(db, run.runId)!.finishedAt);
  // The paid result turns up late: b becomes succeeded, but the run did not go on.
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "unknown", to: "succeeded", patch: { resultFilename: "late.png", resultSha256: "late", resultBytes: 1 } });
  assert.equal(getRun(db, run.runId)!.status, "blocked_unknown");
  assert.equal(listSteps(db, run.runId).find((step) => step.nodeId === "b")!.status, "succeeded");
});

test("cancelUnsubmitted cancels planned and waiting attempts and leaves the ones that were sent", () => {
  const db = openDb();
  const run = chain(db);
  transitionAttempt(db, { attemptId: run.attempt("a"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "planned", to: "awaiting_user" });
  const canceled = cancelUnsubmitted(db, run.runId, "stop");
  assert.deepEqual(canceled.map((attempt) => attempt.id).sort(), [run.attempt("b"), run.attempt("c")].sort());
  assert.ok(canceled.every((attempt) => attempt.reasonCode === "RUN_CANCELED" && attempt.submittedAt === null && attempt.finishedAt !== null));
  assert.equal(getAttempt(db, run.attempt("a"))!.status, "submitting", "what was sent is not touched here");
  assert.deepEqual(cancelUnsubmitted(db, run.runId, "stop"), [], "idempotent");
  assert.equal(getRun(db, run.runId)!.status, "running");
});

test("final hashes replace the provisional ones only while the attempt has not been sent", () => {
  const db = openDb();
  const run = chain(db);
  const snapshot = { inputsFinal: true, inputs: [{ port: "source", sha256: "real" }] };
  assert.equal(finalizePlannedHashes(db, run.attempt("b"), { inputHash: "final_in", requestHash: "final_rq", requestSnapshot: snapshot }), true);
  assert.equal(getAttempt(db, run.attempt("b"))!.inputHash, "final_in");
  assert.equal(getAttempt(db, run.attempt("b"))!.requestHash, "final_rq");
  assert.deepEqual(getAttempt(db, run.attempt("b"))!.requestSnapshot, snapshot);
  const step = listSteps(db, run.runId).find((entry) => entry.nodeId === "b")!;
  assert.equal(step.inputHash, "final_in");
  assert.equal(step.requestHash, "final_rq");
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "planned", to: "submitting" });
  assert.equal(finalizePlannedHashes(db, run.attempt("b"), { inputHash: "late", requestHash: "late", requestSnapshot: {} }), false, "after sending the row is evidence");
  assert.equal(getAttempt(db, run.attempt("b"))!.inputHash, "final_in");
});

test("a node's last success: the newest succeeded step of the session, whether it ran or took an earlier result", () => {
  const db = openDb();
  const first = chain(db, "1");
  succeed(db, first.attempt("a"), "sha_first_a");
  transitionAttempt(db, { attemptId: first.attempt("b"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: first.attempt("b"), from: "submitting", to: "failed", patch: { reasonCode: "X" } });
  assert.equal(lastSuccessOfNode(db, "s1", "a")!.resultSha256, "sha_first_a");
  assert.equal(lastSuccessOfNode(db, "s1", "a")!.inputHash, "ih_1_a");
  assert.equal(lastSuccessOfNode(db, "s1", "b"), null, "a failed step is no success");
  assert.equal(lastSuccessOfNode(db, "s2", "a"), null, "another session");
  assert.equal(lastSuccessOfNode(db, "s1", "zz"), null);

  // A later run takes that result for node a instead of running it.
  createRun(db, { runId: "run_2", requestId: "req_2", plan: plan(), fingerprint: "fp_2",
    steps: [{ id: "stp_2_a", ordinal: 0, nodeId: "a", nodeType: "image.generate", typeVersion: 1, inputHash: "ih_other", requestHash: "rh", reuse: { policy: "if-same-input", candidate: null, applied: true },
      reusedFromAttemptId: first.attempt("a"), jobRequestId: "req_2" }], attempts: [] });
  const last = lastSuccessOfNode(db, "s1", "a")!;
  assert.equal(last.inputHash, "ih_other", "the input hash of the step that took it");
  assert.equal(last.resultSha256, "sha_first_a");
  assert.equal(last.resultNodeId, "n_out_1_a");
  assert.equal(last.attemptId, first.attempt("a"));
});

test("a step's job id finds its run, is refused as another run's request id, and filters the run list", () => {
  const db = openDb();
  const run = chain(db);
  assert.equal(getRunByJobRequestId(db, "req_1")!.id, run.runId, "the run's own id");
  assert.equal(getRunByJobRequestId(db, "req_1.0")!.id, run.runId);
  assert.equal(getRunByJobRequestId(db, "req_1.1")!.id, run.runId);
  assert.equal(getRunByJobRequestId(db, "nope"), null);
  assert.equal(isStepJobRequestId(db, "req_1.0"), true);
  assert.equal(isStepJobRequestId(db, "req_9"), false);
  assert.deepEqual(listRuns(db, { requestId: "req_1.1" }).map((entry) => entry.id), [run.runId]);
  chain(db, "2");
  assert.deepEqual(listRuns(db, { requestId: "req_2" }).map((entry) => entry.id), ["run_2"]);
});

test("the view of a multi-step run carries the plan hash, per-step ids, reasons and the dependency record", () => {
  const db = openDb();
  const run = chain(db);
  succeed(db, run.attempt("a"));
  skipStep(db, run.step("c"), SKIP_REASONS.upstreamFailed, "nope");
  const view = buildRunView(db, run.runId)!;
  assert.equal(view.planHash, "fp_1");
  assert.deepEqual(view.steps.map((step) => step.ordinal), [0, 1, 2]);
  assert.deepEqual(view.steps.map((step) => step.requestId), ["req_1.0", "req_1.1", "req_1"]);
  assert.deepEqual(view.steps.map((step) => step.state), ["succeeded", "planned", "skipped"]);
  assert.equal(view.steps[2]!.reasonCode, "UPSTREAM_FAILED");
  assert.equal(view.spendCap, null);
});

test("a ledger of schema 2 gains the step columns without losing a row", () => {
  const db = openDb();
  const run = chain(db);
  succeed(db, run.attempt("a"));
  // Back to schema 2: no job id, reason columns or their index.
  db.exec("DROP INDEX idx_run_steps_job; ALTER TABLE run_steps DROP COLUMN job_request_id; ALTER TABLE run_steps DROP COLUMN reason_code; ALTER TABLE run_steps DROP COLUMN reason");
  db.prepare("UPDATE _meta SET value = '2' WHERE key = 'run_ledger_schema'").run();
  migrateRunLedger(db);
  const columns = (db.prepare("PRAGMA table_info(run_steps)").all() as Array<{ name: string }>).map((column) => column.name);
  assert.ok(["job_request_id", "reason_code", "reason"].every((name) => columns.includes(name)));
  assert.equal(db.prepare("SELECT value FROM _meta WHERE key = 'run_ledger_schema'").pluck().get(), "8");
  assert.equal(listSteps(db, run.runId).length, 3);
  assert.equal(listSteps(db, run.runId)[0]!.jobRequestId, null, "rows from before have no job id");
  assert.equal(getAttempt(db, run.attempt("a"))!.status, "succeeded");
  assert.equal(listAttempts(db, { runId: run.runId }).length, 3);
});

const workflowOf = (nodes: string[], edges: Array<[string, string, ("source" | "refs")?, number?]>) => canvasGraphToWorkflow({
  nodes: nodes.map((id, index) => ({ id, x: index, y: 0, data: { prompt: id } })),
  edges: edges.map(([source, target, port = "source", index = 0], i) => ({ id: `e${i}`, source, target, data: { toPort: port, toIndex: index } })),
});

test("dependencies: ancestors over image edges and a stable dependency order", () => {
  const diamond = workflowOf(["t", "y", "x", "r", "other"], [["r", "x"], ["r", "y"], ["x", "t", "source"], ["y", "t", "refs", 0]]);
  assert.deepEqual(imageParents(diamond, "t"), ["x", "y"]);
  assert.deepEqual(imageAncestors(diamond, "t"), ["r", "x", "y"], "sorted, the target not in it, unrelated nodes not in it");
  assert.deepEqual(imageAncestors(diamond, "r"), []);
  assert.deepEqual(dependencyOrder(diamond, new Set(["t", "y", "x", "r"])), ["r", "x", "y", "t"]);
  assert.deepEqual(dependencyOrder(diamond, new Set(["t", "r"])), ["r", "t"], "nodes left out do not hold anything back");
  // However the nodes are listed, the order is the same.
  const shuffled = workflowOf(["other", "r", "t", "x", "y"], [["y", "t", "refs", 0], ["x", "t", "source"], ["r", "y"], ["r", "x"]]);
  assert.deepEqual(dependencyOrder(shuffled, new Set(["y", "t", "r", "x"])), ["r", "x", "y", "t"]);
  // Text, MPW and element nodes are inputs, not steps.
  const withText = canvasGraphToWorkflow({
    nodes: [{ id: "txt", x: 0, y: 0, data: { nodeType: "text-input", prompt: "hi" } }, { id: "g", x: 1, y: 0, data: { prompt: "p" } }],
    edges: [{ id: "e", source: "txt", target: "g", data: { toPort: "prompt", toIndex: 0 } }] });
  assert.deepEqual(imageParents(withText, "g"), []);
});

test("estimates: images for a subscription lane, a price for a credits lane, and a missing number is never zero", () => {
  const ctx = { config: { storage: { configDir: "/nonexistent-imggen2-config" } } } as never;
  assert.deepEqual(estimateStep(ctx, { billing: "subscription" }, { model: "gpt-6-luna", size: "1024x1024" }), { unit: "images", amount: 1, source: "subscription-image-count" });
  const kie = estimateStep(ctx, { billing: "credits" }, { model: "gpt-image-2-text-to-image", size: "kie:1:1:2K" });
  assert.equal(kie.unit, "credits");
  assert.ok(kie.amount! > estimateStep(ctx, { billing: "credits" }, { model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" }).amount!, "a larger resolution costs more");
  const unpriced = estimateStep(ctx, { billing: "dev" }, { model: "m", size: "1024x1024" });
  assert.deepEqual([unpriced.unit, unpriced.amount], [null, null]);
  assert.equal(estimateStep(ctx, { billing: "credits" }, { model: "no-such-model", size: "kie:1:1:1K" }).amount, null);
  assert.equal(estimateStep(ctx, { billing: "credits" }, { model: "gpt-image-2-text-to-image", size: "banana" }).amount, null);

  const summary = summarizeEstimates([{ unit: "images", amount: 2, source: "s" }, { unit: "credits", amount: 30, source: "c" }, unpriced]);
  assert.deepEqual(summary, { byUnit: { images: 2, credits: 30 }, spend: 32, unavailableSteps: 1 });
  assert.equal(checkSpendCap(null, summary), null, "no cap, no check");
  assert.equal(checkSpendCap(100, summary)!.code, "SPEND_ESTIMATE_UNAVAILABLE", "a step without a number cannot be checked against a cap");
  const priced = summarizeEstimates([{ unit: "images", amount: 2, source: "s" }]);
  assert.equal(checkSpendCap(2, priced), null, "exactly the cap fits");
  assert.equal(checkSpendCap(1, priced)!.code, "SPEND_CAP_EXCEEDED");
  assert.equal(checkSpendCap(0, summarizeEstimates([])), null, "nothing to send fits any cap");
});

test("a run planned by P4a (schema /1: no summary, no per-step fields) still reads", () => {
  const db = openDb();
  const oldPlan = { schema: "imggen2.run-plan/1", source: "graph", sessionId: "s1", graphVersion: 1, mode: "node", targets: ["n1"], spendCap: null,
    steps: [{ stepId: "stp_old", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "ih", requestHash: "rh", inputs: [],
      lane: { provider: "oauth", model: "m", renderer: null, billing: "subscription", supportsReconcile: false, supportsCancel: false },
      reuse: { policy: "never", candidate: null, applied: false } }] } as unknown as RunPlan;
  createRun(db, { runId: "run_old", requestId: "req_old", plan: oldPlan, fingerprint: "fp_old",
    steps: [{ id: "stp_old", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "ih", requestHash: "rh", reuse }],
    attempts: [{ id: "att_old", stepId: "stp_old", number: 1, supersedes: null, provider: "oauth", model: "m", renderer: null, billing: "subscription", supportsReconcile: false,
      requestHash: "rh", inputHash: "ih", requestSnapshot: {}, outputNodeId: "n_out_old", ownerPid: process.pid, ownerInstance: "inst" }] });
  const view = buildRunView(db, "run_old")!;
  assert.equal(view.summary, null);
  assert.deepEqual(view.unchanged, []);
  assert.deepEqual([view.steps[0]!.disposition, view.steps[0]!.dependsOn, view.steps[0]!.estimate, view.steps[0]!.requestId], ["run", [], null, null]);
  assert.equal(getRunByJobRequestId(db, "req_old")!.id, "run_old", "a row without a job id is still found by the run's own id");
});

test("a run that stopped submitting because of a parked attempt is blocked, not still running; with nothing skipped it stays as P4a had it", () => {
  const db = openDb();
  const run = chain(db);
  succeed(db, run.attempt("a"));
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: run.attempt("b"), from: "submitting", to: "accepted", patch: { providerTaskId: "task-1", stage: "resume-pending" } });
  skipStep(db, run.step("c"), SKIP_REASONS.upstreamUnknown, "b is waiting to be looked up");
  assert.equal(getRun(db, run.runId)!.status, "blocked_unknown", "b is not moving: it waits for a lookup that only the user starts");
  assert.ok(getRun(db, run.runId)!.finishedAt);
  // Without the skipped step the same parked attempt leaves the run as P4a had it: still running (nothing decided it).
  const single = chain(db, "2");
  transitionAttempt(db, { attemptId: single.attempt("a"), from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId: single.attempt("a"), from: "submitting", to: "accepted", patch: { providerTaskId: "task-2", stage: "resume-pending" } });
  assert.equal(getRun(db, single.runId)!.status, "running");
});
