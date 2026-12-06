import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * Two things the classic screens read from the ledger (P4c): the list of requests that need checking, which a reload
 * restores from (the in-flight registry forgets a job, the ledger does not), and what a cancel came to - the answer to
 * DELETE /api/inflight/:id says "unknown" the moment something was submitted, so the screen can show "결과 확인 필요"
 * at once instead of "canceled".
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("classic-holds"); app = await startClassicApp(h); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

let counter = 0;
const rid = (tag: string) => `ch-${tag}-${++counter}`;

describe("GET /api/runs/holds", () => {
  it("lists nothing when nothing is in doubt, and a request in doubt with what a notice needs", async () => {
    const before = (await app.get("/api/runs/holds")).holds.length;
    assert.equal(before, 0);
    h.script("drop");
    const id = rid("hold");
    await app.generate({ prompt: "holds listing prompt", requestId: id });
    const error = (await h.waitFor(id, "error")).data as any;
    await h.settled(id);
    const { holds } = await app.get("/api/runs/holds");
    assert.equal(holds.length, 1);
    assert.equal(holds[0].attemptId, error.attemptId);
    assert.equal(holds[0].requestId, id);
    assert.equal(holds[0].surface, "generate");
    assert.equal(holds[0].state, "unknown");
    assert.match(holds[0].intentKey, /^gi-[0-9a-f]{32}$/);
    assert.equal(holds[0].prompt, "holds listing prompt");
    assert.equal(error.intentKey, holds[0].intentKey, "the failure names the same intent the list does");
  });

  it("drops the hold when a later attempt of its chain produced the result", async () => {
    h.script("drop");
    const first = rid("chain");
    await app.generate({ prompt: "holds chain prompt", requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    await h.settled(first);
    const mine = async () => (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === "holds chain prompt");
    assert.equal((await mine()).length, 1);
    const second = rid("chain");
    await app.generate({ prompt: "holds chain prompt", requestId: second, supersedesAttemptIds: [error.attemptId] });
    await h.waitFor(second, "done");
    await h.settled(second);
    assert.deepEqual(await mine(), []);
  });
});

describe("DELETE /api/inflight/:id after the request was submitted", () => {
  it("answers with the outcome the cancel came to: unknown, with the attempt to check", async () => {
    // The request is still received after the cancel (S11); here the answer never comes, so the attempt stays in doubt.
    h.script("hold-drop");
    const id = rid("cancel");
    await app.generate({ prompt: "cancel after submit prompt", requestId: id });
    await h.rendered(1);
    assert.equal(h.state.renderCalls, 1, "the provider has the request");
    const answer = await app.del(`/api/inflight/${id}`);
    assert.equal(answer.cancel.outcome, "unknown");
    assert.equal(answer.cancel.holds.length, 1);
    assert.match(answer.cancel.holds[0].attemptId, /^att_/);
    h.release();
    const view = await h.settled(id);
    assert.equal(view.state, "unknown");
    const holds = (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === "cancel after submit prompt");
    assert.equal(holds.length, 1, "the canceled request is on the list of requests to check");
    // And the wish cannot be sent again without naming that attempt.
    const retry = await app.generate({ prompt: "cancel after submit prompt", requestId: rid("cancel") });
    assert.equal(retry.status, 409);
    assert.equal(h.state.renderCalls, 1);
  });

  it("a request still being received when the cancel came is stored when it arrives: the run succeeded, nothing is left to check", async () => {
    h.script("hold");
    const id = rid("late");
    await app.generate({ prompt: "cancel then arrive prompt", requestId: id });
    await h.rendered(1);
    assert.equal(h.state.renderCalls, 1, "the provider has the request");
    const answer = await app.del(`/api/inflight/${id}`);
    assert.equal(answer.cancel.outcome, "unknown", "at the moment of the cancel the result is not known");
    h.release();
    const view = await h.settled(id);
    assert.equal(view.state, "succeeded");
    const holds = (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === "cancel then arrive prompt");
    assert.deepEqual(holds, [], "the result arrived, so there is nothing to check");
    assert.equal(h.state.renderCalls, 1, "the request was sent once");
  });

  it("a job the ledger does not know answers with no cancel outcome", async () => {
    const answer = await app.del(`/api/inflight/${rid("nothing")}`);
    assert.equal(answer.cancel ?? null, null);
  });
});
