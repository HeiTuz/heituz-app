import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * Invariant I1 and a user's cancel: once the provider may have received the request (the attempt has a
 * submitted_at), "canceled" would claim that nothing was billed, and the node would be free for a second paid
 * call. A cancel after that point therefore ends the attempt unknown (CANCELED_AFTER_SUBMIT). Only a cancel
 * before the request was sent is a plain cancel. A result that had already arrived is still kept (P4a).
 */

let h: Harness;
before(async () => { h = await startHarness("cancel-after-submit"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

const received = async (calls: number) => { for (let i = 0; i < 300 && h.state.renderCalls < calls; i++) await new Promise((r) => setTimeout(r, 10)); };

describe("a cancel after the request was sent", () => {
  it("ends the attempt unknown, holds the node, and a plain retry is refused (no second paid call)", async () => {
    const sess = h.graph({ nodes: ["n"] });
    h.script("hold");
    const res = await h.post(h.submission(sess, "node", "n", "cs-1", ["n"], { n: { prompt: "cancel after submit one" } }));
    assert.equal(res.status, 202);
    await received(1);
    assert.equal(h.state.renderCalls, 1, "the provider has the request");
    assert.equal((await h.postTo("/api/runs/cs-1/cancel", {})).status, 200);
    h.release(); // the provider finishes the job it was handed, and bills it
    const view = await h.settled("cs-1");
    assert.equal(view.state, "unknown");
    const attempt = h.ledger.listAttempts(h.core().db, { runId: view.runId })[0]!;
    assert.deepEqual([attempt.status, attempt.reasonCode], ["unknown", "CANCELED_AFTER_SUBMIT"]);
    assert.ok(attempt.submittedAt !== null);
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "n")?.kind, "uncertain");

    const again = await h.post(h.submission(sess, "node", "n", "cs-2", ["n"], { n: { prompt: "cancel after submit two" } }));
    const body = await again.json();
    assert.equal(again.status, 409);
    assert.equal(body.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(body.error.details.attemptId, attempt.id);
    assert.equal(h.state.renderCalls, 1, "no second call reached the provider");

    // Only the user's explicit decision naming that attempt goes past it, once.
    const anew = await h.post(h.submission(sess, "node", "n", "cs-3", ["n"], { n: { prompt: "cancel after submit three" } }, { supersedesAttemptId: attempt.id }));
    assert.equal(anew.status, 202);
    assert.equal((await h.settled("cs-3")).state, "succeeded");
    assert.equal(h.state.renderCalls, 2);
  });

  it("in an upstream run: the step in flight is unknown, what was not sent is canceled, the run is unknown", async () => {
    const sess = h.graph({ nodes: ["a", "b", "c"], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] });
    h.script("hold");
    const res = await h.post(h.submission(sess, "upstream", "c", "cs-up", ["a", "b", "c"],
      { a: { prompt: "cancel up A" }, b: { prompt: "cancel up B" }, c: { prompt: "cancel up C" } }));
    assert.equal(res.status, 202);
    await received(1);
    assert.equal((await h.postTo("/api/runs/cs-up/cancel", {})).status, 200);
    h.release();
    const view = await h.settled("cs-up");
    assert.deepEqual(view.steps.map((step: any) => step.state), ["unknown", "canceled", "canceled"]);
    assert.equal(view.state, "unknown", "the unknown step outranks the canceled ones");
    assert.equal(view.steps[0].attempts[0].reasonCode, "CANCELED_AFTER_SUBMIT");
    assert.ok(view.steps.slice(1).every((step: any) => step.attempts.every((attempt: any) => attempt.submittedAt === null)), "nothing else was sent");
    assert.equal(h.state.renderCalls, 1);
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "a")?.kind, "uncertain", "the node that was in flight is held");
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "b"), null);
  });

  it("a cancel before anything was sent is still a plain cancel and frees the node", async () => {
    const sess = h.graph({ nodes: ["a", "b"], edges: [{ from: "a", to: "b" }] });
    h.script("hold");
    await h.post(h.submission(sess, "upstream", "b", "cs-pre", ["a", "b"], { a: { prompt: "cancel pre A" }, b: { prompt: "cancel pre B" } }));
    await received(1);
    await h.postTo("/api/runs/cs-pre/cancel", {});
    h.release();
    const view = await h.settled("cs-pre");
    const b = view.steps.find((step: any) => step.nodeId === "b");
    assert.equal(b.state, "canceled");
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "b"), null, "b was never sent, so nothing about it is in doubt");
  });
});
