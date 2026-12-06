import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * Invariant I1: while an earlier attempt of a node may have been billed and its outcome is unknown, no new
 * provider call leaves for that node except the one the user accepts by naming that attempt (supersede).
 * An earlier attempt in doubt stays in doubt however many calls follow it, so only a superseder that SUCCEEDS (the
 * node has its result) releases it. A superseder that ends without a result - skipped, canceled, refused admission,
 * or sent and definitely failed - leaves the earlier attempt holding, and the user has to confirm again.
 */

let h: Harness;
before(async () => { h = await startHarness("supersede-hold"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

const prompt = (text: string) => ({ n: { prompt: `supersede ${text}` } });

/** n reads x, so x has to show an image first: the engine does not run n without the image it is connected to. */
async function withParent(sess: { sessionId: string; graphVersion: number }) {
  const id = `sh-seed-${sess.sessionId}`;
  assert.equal((await h.post(h.submission(sess, "node", "x", id, ["x"], { x: { prompt: `supersede seed ${sess.sessionId}` } }))).status, 202);
  return h.commitResults(sess, await h.settled(id));
}

async function unknownAttemptOf(sess: { sessionId: string; graphVersion: number }, requestId: string, text: string): Promise<string> {
  h.script("drop");
  const res = await h.post(h.submission(sess, "node", "n", requestId, ["n"], prompt(text)));
  assert.equal(res.status, 202);
  const first = await h.settled(requestId);
  assert.equal(first.state, "unknown");
  return h.ledger.listAttempts(h.core().db, { runId: first.runId })[0]!.id;
}

describe("a superseded attempt is released only by a superseder that succeeded", () => {
  it("stays held when the superseding run's step was skipped before it was sent", async () => {
    const sess = await withParent(h.graph({ nodes: ["x", "n"], edges: [{ from: "x", to: "n" }] }));
    const held = await unknownAttemptOf(sess, "sh-u1", "one");
    const plain = await h.post(h.submission(sess, "node", "n", "sh-u2", ["n"], prompt("two")));
    assert.equal(plain.status, 409, "a plain retry is refused while the earlier attempt is unknown");

    // "Generate anew" of n inside an upstream run whose first step x is refused by the provider: n is skipped, never sent.
    h.script("reject");
    const calls = h.state.renderCalls;
    const up = await h.post(h.submission(sess, "upstream", "n", "sh-up", ["x", "n"], { x: { prompt: "supersede x" }, n: { prompt: "supersede three" } }, { supersedesAttemptId: held }));
    assert.equal(up.status, 202);
    const view = await h.settled("sh-up");
    assert.deepEqual(view.steps.map((step: any) => step.state), ["failed", "skipped"]);
    assert.equal(h.state.renderCalls, calls + 1, "only x reached the provider");

    const again = await h.post(h.submission(sess, "node", "n", "sh-u3", ["n"], prompt("four")));
    const body = await again.json();
    assert.equal(again.status, 409, "the node is still held: the accepted risk was not spent");
    assert.equal(body.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(body.error.details.attemptId, held, "and it names the same attempt, so the user has to confirm again");
    assert.equal(h.state.renderCalls, calls + 1);
    assert.equal(h.ledger.getAttempt(h.core().db, held)!.status, "unknown");
  });

  it("stays held when the superseding run was canceled before its step was sent", async () => {
    const sess = await withParent(h.graph({ nodes: ["x", "n"], edges: [{ from: "x", to: "n" }] }));
    const held = await unknownAttemptOf(sess, "sh-c1", "five");
    h.script("hold");
    const calls = h.state.renderCalls;
    const up = await h.post(h.submission(sess, "upstream", "n", "sh-cup", ["x", "n"], { x: { prompt: "supersede cx" }, n: { prompt: "supersede six" } }, { supersedesAttemptId: held }));
    assert.equal(up.status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < calls + 1; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal((await h.postTo("/api/runs/sh-cup/cancel", {})).status, 200);
    h.release();
    await h.settled("sh-cup");
    const n = h.ledger.listAttempts(h.core().db, { runId: (await h.get("/api/runs/sh-cup")).runId }).find((attempt) => attempt.outputNodeId && attempt.supersedes === held)!;
    assert.equal(n.submittedAt, null, "n was never sent");
    const again = await h.post(h.submission(sess, "node", "n", "sh-c2", ["n"], prompt("seven")));
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error.details.attemptId, held);
  });

  it("stays held when the superseder was sent and definitely failed: the accepted call produced nothing, a further one needs a new confirmation", async () => {
    const sess = h.graph({ nodes: ["n"] });
    const held = await unknownAttemptOf(sess, "sh-r1", "eight");
    h.script("reject");
    const calls = h.state.renderCalls;
    const sup = await h.post(h.submission(sess, "node", "n", "sh-r2", ["n"], prompt("nine"), { supersedesAttemptId: held }));
    assert.equal(sup.status, 202);
    assert.equal((await h.settled("sh-r2")).state, "failed");
    assert.equal(h.state.renderCalls, calls + 1, "the accepted call went out");
    const next = await h.post(h.submission(sess, "node", "n", "sh-r3", ["n"], prompt("ten")));
    const refusal = await next.json();
    assert.equal(next.status, 409, "the earlier attempt is still in doubt");
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.attemptId, held);
    assert.equal(h.state.renderCalls, calls + 1, "no third call without consent");
    // Naming the attempt again is the new confirmation.
    const again = await h.post(h.submission(sess, "node", "n", "sh-r4", ["n"], prompt("ten b"), { supersedesAttemptId: held }));
    assert.equal(again.status, 202);
    assert.equal((await h.settled("sh-r4")).state, "succeeded");
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "n"), null);
  });

  it("a success further down the chain releases every attempt before it", async () => {
    const sess = h.graph({ nodes: ["n"] });
    const first = await unknownAttemptOf(sess, "sh-ch1", "chain one");
    h.script("drop");
    const second = await h.post(h.submission(sess, "node", "n", "sh-ch2", ["n"], prompt("chain two"), { supersedesAttemptId: first }));
    assert.equal(second.status, 202);
    const secondView = await h.settled("sh-ch2");
    assert.equal(secondView.state, "unknown");
    const secondAttempt = secondView.steps[0].attempts[0].attemptId;
    const third = await h.post(h.submission(sess, "node", "n", "sh-ch3", ["n"], prompt("chain three"), { supersedesAttemptId: secondAttempt }));
    assert.equal(third.status, 202);
    assert.equal((await h.settled("sh-ch3")).state, "succeeded");
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "n"), null, "the node has its result: the first attempt no longer holds it");
  });

  it("is released when the superseder succeeded", async () => {
    const sess = h.graph({ nodes: ["n"] });
    const held = await unknownAttemptOf(sess, "sh-s1", "eleven");
    const sup = await h.post(h.submission(sess, "node", "n", "sh-s2", ["n"], prompt("twelve"), { supersedesAttemptId: held }));
    assert.equal(sup.status, 202);
    assert.equal((await h.settled("sh-s2")).state, "succeeded");
    assert.equal(h.ledger.findNodeHold(h.core().db, sess.sessionId, "n"), null);
  });
});
