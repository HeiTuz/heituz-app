import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";
import { createRun, transitionAttempt } from "../lib/engine/ledger.ts";
import { RUN_PLAN_SCHEMA_ID, type RunPlan } from "../shared/run/index.ts";

/**
 * "Remove from the list of things to check": the dismissal of requests whose outcome is not known. It is a record of the user's decision
 * in the ledger (schema 8); the attempts are not touched, the gates stop holding what was dismissed, a dismissed request that is sent
 * again is a new, billed call, and the decision can be undone as long as nothing newer exists about the same thing.
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("hold-dismiss"); app = await startClassicApp(h); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

let counter = 0;
const rid = (tag: string) => `hd-${tag}-${++counter}`;
const db = () => h.core().db;
const dismissalRows = () => db().prepare("SELECT * FROM hold_dismissals").all() as Array<{ attempt_id: string; decision_id: string; role: string; revoked_at: number | null; origin: string }>;
const attemptRows = () => db().prepare("SELECT * FROM attempts ORDER BY id").all();
const post = async (path: string, body: Record<string, unknown>) => {
  const response = await app.post(path, body);
  return { status: response.status, body: await response.json() as any };
};
const dismiss = (body: Record<string, unknown>) => post("/api/runs/holds/dismiss", body);
const holdsOf = async (prompt: string) => (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === prompt);

/** One classic request that ended in doubt (the provider's answer was lost). */
async function doubt(prompt: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = rid("doubt");
  h.script("drop");
  assert.equal((await app.generate({ prompt, requestId: id, ...extra })).status, 202);
  await h.waitFor(id, "error");
  await h.settled(id);
  return id;
}

function batchHolds(photos: number): string[] {
  const requestId = rid("closure-limit");
  const targets = Array.from({ length: 200 }, (_, index) => `node-${index}`);
  const plan: RunPlan = {
    schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId: requestId, graphVersion: 1, mode: "upstream",
    targets, spendCap: null, upstreamReuse: null, unchanged: [], steps: [],
    summary: { run: photos, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } },
  };
  const steps = Array.from({ length: photos }, (_, ordinal) => ({
    id: `stp_${requestId}_${ordinal}`, ordinal, nodeId: targets[ordinal % 200]!, nodeType: "image.generate",
    typeVersion: 1, inputHash: "", requestHash: "", reuse: { policy: "never" as const, candidate: null, applied: false },
  }));
  const attempts = steps.map((step) => ({
    id: `att_${requestId}_${step.ordinal}`, stepId: step.id, number: 1, supersedes: null, provider: "grok",
    model: "grok-imagine", billing: "subscription", renderer: null, supportsReconcile: false,
    inputHash: "", requestHash: "", requestSnapshot: {}, outputNodeId: `out_${requestId}_${step.ordinal}`, ownerPid: process.pid, ownerInstance: "fixture",
  }));
  const ledger = db();
  ledger.transaction(() => {
    createRun(ledger, { runId: `run_${requestId}`, requestId, fingerprint: requestId, plan, steps, attempts });
    for (const { id } of attempts) {
      transitionAttempt(ledger, { attemptId: id, from: "planned", to: "submitting" });
      transitionAttempt(ledger, { attemptId: id, from: "submitting", to: "unknown" });
    }
  })();
  return attempts.slice(0, targets.length).map(({ id }) => id);
}

describe("dismissing a request in doubt", () => {
  it("shows what would be covered first, writes nothing for a dry run, and then opens the gate without touching the attempt", async () => {
    const prompt = "dismiss single prompt";
    await doubt(prompt);
    const [hold] = await holdsOf(prompt);
    assert.equal(hold.billing, "subscription", "the list says how the request is paid, so the dialog can say what it may have cost");
    const before = attemptRows();
    const rowsBefore = dismissalRows().length;

    const preview = await dismiss({ attemptIds: [hold.attemptId], dryRun: true });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.closure.map((member: any) => [member.attemptId, member.role]), [[hold.attemptId, "named"]]);
    assert.equal(preview.body.closure[0].billing, "subscription");
    assert.equal(preview.body.closure[0].reconcilable, false);
    assert.equal(preview.body.otherHoldsOfIntent, 0);
    assert.equal(dismissalRows().length, rowsBefore, "a dry run writes nothing");
    assert.equal((await app.generate({ prompt, requestId: rid("blocked") })).status, 409, "and the wish is still held");

    const written = await dismiss({ attemptIds: [hold.attemptId], expectedAttemptIds: [hold.attemptId], origin: "center" });
    assert.equal(written.status, 200);
    assert.match(written.body.decisionId, /^hdd_/);
    assert.deepEqual(written.body.dismissed, [hold.attemptId]);
    assert.deepEqual(attemptRows(), before, "the attempt is evidence: not a byte of it changed");
    assert.deepEqual(dismissalRows().map((row) => [row.attempt_id, row.role, row.origin, row.revoked_at]), [[hold.attemptId, "named", "center", null]]);
    assert.deepEqual(await holdsOf(prompt), [], "the list no longer shows it");

    h.script("success");
    const againId = rid("again");
    const again = await app.generate({ prompt, requestId: againId });
    assert.equal(again.status, 202, "the same request is not held any more: it goes out as a new call");
    await h.waitFor(againId, "done");
    await h.settled(againId);
    assert.equal(h.state.renderCalls, 2, "and that call was sent to the provider - the dialog warned that it can cost again");
    assert.equal(db().prepare("SELECT a.supersedes_attempt_id FROM attempts a JOIN runs r ON r.id = a.run_id WHERE r.request_id = ?").pluck().get(againId), null, "it does not claim to replace the dismissed attempt");
  });

  it("asking twice is harmless: the second answer says it was already dismissed and nothing is written", async () => {
    const prompt = "dismiss twice prompt";
    await doubt(prompt);
    const [hold] = await holdsOf(prompt);
    const first = await dismiss({ attemptIds: [hold.attemptId] });
    assert.equal(first.status, 200);
    const second = await dismiss({ attemptIds: [hold.attemptId] });
    assert.equal(second.status, 200);
    assert.equal(second.body.decisionId, null);
    assert.deepEqual(second.body.alreadyDismissed, [hold.attemptId]);
    assert.equal(dismissalRows().filter((row) => row.attempt_id === hold.attemptId && row.revoked_at === null).length, 1);
  });

  it("covers the other images of one request, and refuses to dismiss more than the user was shown", async () => {
    const prompt = "dismiss batch prompt";
    h.script("drop", "drop");
    const id = rid("batch");
    assert.equal((await app.generate({ prompt, requestId: id, n: 2 })).status, 202);
    await h.waitFor(id, "error");
    await h.settled(id);
    const holds = await holdsOf(prompt);
    const rowsBefore = dismissalRows().length;
    assert.equal(holds.length, 2, "two images, each its own attempt in doubt");
    const [first, second] = holds;

    const preview = await dismiss({ attemptIds: [first.attemptId], dryRun: true });
    assert.deepEqual(new Set(preview.body.closure.map((member: any) => member.attemptId)), new Set([first.attemptId, second.attemptId]));
    assert.deepEqual(preview.body.closure.map((member: any) => member.role).sort(), ["named", "sibling"]);

    const refused = await dismiss({ attemptIds: [first.attemptId], expectedAttemptIds: [first.attemptId] });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "HOLD_CHANGED");
    assert.equal(dismissalRows().length, rowsBefore, "nothing is written when the set is larger than the one shown");

    const done = await dismiss({ attemptIds: [first.attemptId], expectedAttemptIds: [first.attemptId, second.attemptId] });
    assert.equal(done.status, 200);
    assert.equal(done.body.dismissed.length, 2);
    assert.equal(new Set(dismissalRows().slice(rowsBefore).map((row) => row.decision_id)).size, 1, "one press of the user is one decision");
    assert.deepEqual(await holdsOf(prompt), []);
  });

  it("takes the earlier attempts of a chain of 'generate anew' with the newest, so the earlier one cannot come back as the hold", async () => {
    const prompt = "dismiss chain prompt";
    await doubt(prompt);
    const [earlier] = await holdsOf(prompt);
    const second = rid("chain");
    h.script("drop");
    assert.equal((await app.generate({ prompt, requestId: second, supersedesAttemptIds: [earlier.attemptId] })).status, 202);
    await h.waitFor(second, "error");
    await h.settled(second);
    const newest = (await holdsOf(prompt)).find((hold: any) => hold.supersedes === earlier.attemptId);
    assert.ok(newest, "the replacement is in doubt too");

    const rowsBefore = dismissalRows().length;
    const preview = await dismiss({ attemptIds: [newest.attemptId], dryRun: true });
    assert.deepEqual(preview.body.closure.map((member: any) => [member.attemptId, member.role]), [[newest.attemptId, "named"], [earlier.attemptId, "earlier"]]);
    const refused = await dismiss({ attemptIds: [newest.attemptId], expectedAttemptIds: [newest.attemptId] });
    assert.equal(refused.body.error.code, "HOLD_CHANGED");
    assert.equal(dismissalRows().length, rowsBefore);
    const done = await dismiss({ attemptIds: [newest.attemptId], expectedAttemptIds: preview.body.closure.map((member: any) => member.attemptId) });
    assert.equal(done.body.dismissed.length, 2);
    assert.deepEqual(await holdsOf(prompt), []);
    h.script("success");
    assert.equal((await app.generate({ prompt, requestId: rid("free") })).status, 202, "the wish is free: the earlier attempt did not take the newest one's place");
  });

  it("refuses an attempt that is being worked on, and one that does not exist, and says there is nothing to dismiss for a finished one", async () => {
    const prompt = "dismiss refusals prompt";
    const rowsBefore = dismissalRows().length;
    h.script("hold");
    const working = rid("working");
    await app.generate({ prompt, requestId: working });
    await h.rendered(1);
    const open = db().prepare("SELECT id FROM attempts WHERE status IN ('submitting', 'accepted') ORDER BY created_at DESC").pluck().get() as string;
    const busy = await dismiss({ attemptIds: [open] });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error.code, "HOLD_NOT_UNCERTAIN");
    assert.equal(busy.body.error.details.attempts[0].reason, "in-progress");
    h.release();
    await h.waitFor(working, "done");
    await h.settled(working);

    const done = db().prepare("SELECT id FROM attempts WHERE status = 'succeeded' ORDER BY created_at DESC").pluck().get() as string;
    const finished = await dismiss({ attemptIds: [done] });
    assert.equal(finished.status, 200);
    assert.deepEqual([finished.body.decisionId, finished.body.settled], [null, [done]]);

    const missing = await dismiss({ attemptIds: [done, "att_does_not_exist"] });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "ATTEMPT_NOT_FOUND");
    assert.equal(dismissalRows().length, rowsBefore);

    const invalid = await dismiss({ attemptIds: [] });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, "HOLD_DISMISS_INVALID");
    assert.equal((await dismiss({ attemptIds: [done], extra: 1 })).status, 400, "an unknown field is refused");
  });

});

describe("undoing a dismissal", () => {
  it("brings the hold back, marks the record revoked instead of deleting it, and a second undo is a no-op", async () => {
    const prompt = "restore prompt";
    await doubt(prompt);
    const [hold] = await holdsOf(prompt);
    const { body } = await dismiss({ attemptIds: [hold.attemptId] });
    assert.deepEqual(await holdsOf(prompt), []);
    const restored = await post("/api/runs/holds/restore", { decisionId: body.decisionId });
    assert.equal(restored.status, 200);
    assert.deepEqual([restored.body.restored, restored.body.holds, restored.body.alreadyRestored], [[hold.attemptId], [hold.attemptId], false]);
    assert.equal((await holdsOf(prompt)).length, 1, "it is on the list again");
    assert.equal((await app.generate({ prompt, requestId: rid("held") })).status, 409, "and holds its wish again");
    const rows = dismissalRows().filter((row) => row.attempt_id === hold.attemptId);
    assert.equal(rows.length, 1, "the record is still there");
    assert.notEqual(rows[0]!.revoked_at, null);
    const again = await post("/api/runs/holds/restore", { decisionId: body.decisionId });
    assert.equal(again.status, 200);
    assert.equal(again.body.alreadyRestored, true);
    const second = await dismiss({ attemptIds: [hold.attemptId] });
    assert.equal(second.status, 200, "it can be dismissed again after an undo");
    assert.equal(dismissalRows().filter((row) => row.attempt_id === hold.attemptId).length, 2);
  });

  it("is refused once newer work about the same request exists, and an unknown decision is a 404", async () => {
    const prompt = "restore superseded prompt";
    await doubt(prompt);
    const [hold] = await holdsOf(prompt);
    const { body } = await dismiss({ attemptIds: [hold.attemptId] });
    h.script("success");
    const next = rid("next");
    assert.equal((await app.generate({ prompt, requestId: next })).status, 202);
    await h.waitFor(next, "done");
    await h.settled(next);
    const refused = await post("/api/runs/holds/restore", { decisionId: body.decisionId });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "HOLD_RESTORE_SUPERSEDED");
    assert.equal(dismissalRows().filter((row) => row.attempt_id === hold.attemptId && row.revoked_at === null).length, 1, "the dismissal stands");
    assert.equal((await post("/api/runs/holds/restore", { decisionId: "hdd_unknown" })).status, 404);
    assert.equal((await post("/api/runs/holds/restore", { decisionId: "nope" })).status, 400);
  });
});

describe("a graph node in doubt", () => {
  it("is locked until the user dismisses it, then runs again as a new call", async () => {
    const sess = h.graph({ nodes: ["n1"] });
    const run = async (requestId: string, over: Record<string, unknown> = {}) => h.post(h.submission(sess, "node", "n1", requestId, ["n1"], {}, over));
    h.script("drop");
    const first = rid("node");
    assert.equal((await run(first)).status, 202);
    await h.waitFor(first, "error");
    await h.settled(first);
    const locked = await run(rid("node"));
    assert.equal(locked.status, 409);
    const refusal = await locked.json() as any;
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    const attemptId = refusal.error.details.attemptId as string;

    const done = await dismiss({ attemptIds: [attemptId], origin: "node" });
    assert.equal(done.status, 200);
    h.script("success");
    const next = rid("node");
    const accepted = await run(next);
    assert.equal(accepted.status, 202, "the node is free");
    await h.waitFor(next, "done");
    await h.settled(next);
    const view = await h.get(`/api/runs/${first}`);
    assert.equal(view.steps[0].attempts[0].state, "unknown", "the old run still says what happened: its outcome was never known");
    assert.equal(typeof view.steps[0].attempts[0].dismissedAt, "number", "and that the user dismissed it");
  });
});

describe("the maximum expanded dismissal", () => {
  it("rejects an expanded set of 401 in both preview and write, with no dismissal recorded", async () => {
    const attemptIds = batchHolds(401);
    const before = dismissalRows().length;
    for (const dryRun of [true, false]) {
      const answer = await dismiss({ attemptIds, dryRun });
      assert.equal(answer.status, 409);
      assert.equal(answer.body.error.code, "HOLD_DISMISS_CLOSURE_TOO_LARGE");
      assert.equal(dismissalRows().length, before);
    }
  });

  it("accepts the full 400-attempt preview in one write decision", async () => {
    const attemptIds = batchHolds(400);
    const preview = await dismiss({ attemptIds, dryRun: true });
    assert.equal(preview.status, 200);
    const expectedAttemptIds = preview.body.closure.map((member: { attemptId: string }) => member.attemptId);
    assert.equal(new Set(expectedAttemptIds).size, 400);
    const answer = await dismiss({ attemptIds, expectedAttemptIds });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.dismissed, expectedAttemptIds);
    assert.equal(dismissalRows().filter((row) => row.decision_id === answer.body.decisionId).length, 400);
  });
});
