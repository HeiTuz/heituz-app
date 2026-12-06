import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import * as holds from "../lib/engine/holds.ts";

/**
 * Invariant I1 for a form: a form has no node to lock on, so what holds it is the wish: the same panel values asking for
 * the same thing (the prompt before any prompt writer touched it, the options, the references). While an earlier attempt
 * of that wish may have been billed and is not known to have ended, the same wish is not sent again unless the user names
 * that attempt. The hold lives in its scope (the session of a graph, the form's own scope for forms) and ends when the wish
 * was fulfilled later in that scope.
 */

let h: Harness;
before(async () => { h = await startHarness("intent-hold"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

let counter = 0;
const fresh = (label: string) => `${label} ${++counter} ${Date.now()}`;
const bindings = (prompt: string) => ({ prompt, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low" });
const form = (requestId: string, prompt: string, over: Record<string, unknown> = {}) => ({ template: { id: "basic-image", bindings: bindings(prompt) }, requestId, ...over });

async function unknownForm(requestId: string, prompt: string): Promise<string> {
  h.script("drop");
  const res = await h.post(form(requestId, prompt));
  assert.equal(res.status, 202);
  const view = await h.settled(requestId);
  assert.equal(view.state, "unknown");
  return h.ledger.listAttempts(h.core().db, { runId: view.runId })[0]!.id;
}

describe("a form is held by its wish", () => {
  it("the same wish is refused while an earlier attempt may have been billed, and no provider call leaves", async () => {
    const prompt = fresh("held");
    const held = await unknownForm("ih-1", prompt);
    const calls = h.state.renderCalls;
    const again = await h.post(form("ih-2", prompt));
    const body = await again.json() as any;
    assert.equal(again.status, 409);
    assert.equal(body.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(body.error.details.attemptId, held);
    assert.equal(h.state.renderCalls, calls);
    const dry = await h.post(form("ih-3", prompt, { dryRun: true }));
    assert.equal(dry.status, 409, "the plan shows the hold too");
  });

  it("another wish is not held", async () => {
    await unknownForm("ih-4", fresh("one wish"));
    const other = await h.post(form("ih-5", fresh("another wish")));
    assert.equal(other.status, 202);
    assert.equal((await h.settled("ih-5")).state, "succeeded");
  });

  it("naming the attempt is the user's decision to generate again; its success releases the wish", async () => {
    const prompt = fresh("superseded");
    const held = await unknownForm("ih-6", prompt);
    const sup = await h.post(form("ih-7", prompt, { supersedesAttemptId: held }));
    assert.equal(sup.status, 202);
    assert.equal((await h.settled("ih-7")).state, "succeeded");
    const later = await h.post(form("ih-8", prompt));
    assert.equal(later.status, 202, "the wish was fulfilled; a further image is a variation the user asks for");
    assert.equal((await h.settled("ih-8")).state, "succeeded");
  });

  it("a superseder that failed leaves the wish held", async () => {
    const prompt = fresh("failed superseder");
    const held = await unknownForm("ih-9", prompt);
    h.script("reject");
    const sup = await h.post(form("ih-10", prompt, { supersedesAttemptId: held }));
    assert.equal(sup.status, 202);
    assert.equal((await h.settled("ih-10")).state, "failed");
    const next = await h.post(form("ih-11", prompt));
    assert.equal(next.status, 409);
    assert.equal(((await next.json()) as any).error.details.attemptId, held);
  });

  it("the hold stays inside its scope: a saved session with the same prompt is not blocked by a form", async () => {
    const prompt = fresh("scoped");
    await unknownForm("ih-12", prompt);
    const sess = h.graph({ nodes: ["n"] });
    const res = await h.post(h.submission(sess, "node", "n", "ih-13", ["n"], { n: { prompt } }));
    assert.equal(res.status, 202);
    assert.equal((await h.settled("ih-13")).state, "succeeded");
  });

  it("only the newest attempt of a chain of decisions can be named: an older one was already decided over", async () => {
    const prompt = fresh("chain");
    const first = await unknownForm("ih-c1", prompt);
    h.script("drop");
    assert.equal((await h.post(form("ih-c2", prompt, { supersedesAttemptId: first }))).status, 202);
    const second = await h.settled("ih-c2");
    assert.equal(second.state, "unknown");
    const newest = h.ledger.listAttempts(h.core().db, { runId: second.runId })[0]!.id;
    const calls = h.state.renderCalls;
    const stale = await h.post(form("ih-c3", prompt, { supersedesAttemptId: first }));
    const refusal = await stale.json() as any;
    assert.equal(stale.status, 409, "naming the attempt that was already replaced is not a decision about the doubt that is open now");
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.attemptId, newest, "and the refusal names the one to look at or name");
    assert.equal(h.state.renderCalls, calls, "no third paid call");
    const current = await h.post(form("ih-c4", prompt, { supersedesAttemptId: newest }));
    assert.equal(current.status, 202);
    assert.equal((await h.settled("ih-c4")).state, "succeeded");
  });

  it("the same values pressed twice while the first is working wait; no second call leaves", async () => {
    const prompt = fresh("double press");
    h.script("hold");
    assert.equal((await h.post(form("ih-d1", prompt))).status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await h.post(form("ih-d2", prompt));
    assert.equal(second.status, 409);
    const body = await second.json() as any;
    assert.match(body.error.code, /BUSY|IN_PROGRESS|RUNNING/i);
    assert.equal(h.state.renderCalls, 1);
    h.release();
    assert.equal((await h.settled("ih-d1")).state, "succeeded");
    assert.equal((await h.post(form("ih-d3", prompt))).status, 202, "once the first has finished the same values may be asked again");
    await h.settled("ih-d3");
  });
});

describe("a wish that becomes final only when the run reaches the step", () => {
  // The step reads an image an earlier step of its run makes, so its wish is known only when that image exists and is checked again
  // just before the call. (A fixture provider cannot give the same image twice - the file carries its own metadata - so the rule is
  // exercised on the ledger rows real attempts leave, which is all it reads.)
  const { holdsOfFinalIntent } = holds;
  const intentOf = (attemptId: string) => h.ledger.getAttempt(h.core().db, attemptId)!.intentHash!;

  it("lets the step go when nothing is in doubt", () => {
    assert.deepEqual(holdsOfFinalIntent(h.core().db, h.ledger.DIRECT_SCOPE, "0".repeat(64), null), []);
  });

  it("closes it while a doubt of the same wish stands and nothing was named", async () => {
    const doubt = await unknownForm("ih-f1", fresh("final"));
    const found = holdsOfFinalIntent(h.core().db, h.ledger.DIRECT_SCOPE, intentOf(doubt), null);
    assert.deepEqual(found.map((hold) => hold.attemptId), [doubt]);
  });

  it("lets it go only when the run was submitted over exactly that doubt", async () => {
    const doubt = await unknownForm("ih-f2", fresh("final named"));
    const db = h.core().db;
    assert.deepEqual(holdsOfFinalIntent(db, h.ledger.DIRECT_SCOPE, intentOf(doubt), doubt), []);
    const other = await unknownForm("ih-f3", fresh("final other"));
    assert.deepEqual(holdsOfFinalIntent(db, h.ledger.DIRECT_SCOPE, intentOf(doubt), other).map((hold) => hold.attemptId), [doubt], "a decision about another doubt is no decision about this wish");
    assert.deepEqual(holdsOfFinalIntent(db, h.ledger.DIRECT_SCOPE, intentOf(doubt), "att_nobody").map((hold) => hold.attemptId), [doubt]);
  });

  it("in a chain of decisions the newest attempt is the one that counts", async () => {
    const prompt = fresh("final chain");
    const first = await unknownForm("ih-f4", prompt);
    h.script("drop");
    await h.post(form("ih-f5", prompt, { supersedesAttemptId: first }));
    const second = await h.settled("ih-f5");
    const newest = h.ledger.listAttempts(h.core().db, { runId: second.runId })[0]!.id;
    const db = h.core().db;
    assert.deepEqual(holdsOfFinalIntent(db, h.ledger.DIRECT_SCOPE, intentOf(first), first).map((hold) => hold.attemptId), [newest]);
    assert.deepEqual(holdsOfFinalIntent(db, h.ledger.DIRECT_SCOPE, intentOf(first), newest), []);
  });

  it("another scope is not held by it", async () => {
    const doubt = await unknownForm("ih-f6", fresh("final scope"));
    assert.deepEqual(holdsOfFinalIntent(h.core().db, "some-other-session", intentOf(doubt), null), []);
  });
});
