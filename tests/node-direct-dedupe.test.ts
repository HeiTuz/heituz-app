import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startNodeApp } from "./_nodeApp.ts";
import { directRequestId, generationIntentKey, intentOfBody } from "../lib/engine/requestIdentity.ts";

/**
 * POST /api/node/generate for callers with no saved graph (the CLI, an MCP client). A request id that already
 * belongs to the same run answers with that run - its state and, once stored, its result - and sends nothing: the
 * same command run twice is the same request. A direct run that names a node of its own (the intent key) is locked
 * like any node, so a new request beside work in doubt is refused unless the user names the attempt.
 */

let h: Harness;
let node: Awaited<ReturnType<typeof startNodeApp>>;
before(async () => { h = await startHarness("direct-dedupe"); node = await startNodeApp(h); });
after(async () => { await node.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

const settle = async (requestId: string) => {
  for (let i = 0; i < 400; i++) {
    const view = await node.get(`/api/runs/${requestId}`);
    if (view.state && !["planned", "running"].includes(view.state)) return view;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`run ${requestId} did not settle`);
};

describe("a repeated direct request", () => {
  it("answers with the earlier run and its result, and the provider is called once", async () => {
    const first = await node.post({ prompt: "dedupe repeat one", requestId: "dd-a", clientNodeId: "dd-a-node" });
    assert.equal(first.status, 202);
    const view = await settle("dd-a");
    assert.equal(view.state, "succeeded");
    assert.equal(h.state.renderCalls, 1);
    const again = await node.post({ prompt: "dedupe repeat one", requestId: "dd-a", clientNodeId: "dd-a-node" });
    assert.equal(again.status, 200, "no longer a 409: the same request is the same run");
    const body = await again.json();
    assert.equal(body.deduplicated, true);
    assert.equal(body.ok, true);
    assert.equal(body.state, "succeeded");
    assert.equal(body.result.nodeId, view.steps[0].attempts[0].result.nodeId);
    assert.equal(body.result.url, `/generated/${view.steps[0].attempts[0].result.filename}`);
    assert.equal(body.run.runId, view.runId);
    assert.equal(h.state.renderCalls, 1, "asking again never reaches the provider");
  });

  it("while the first is still working: the same run, state running, still one provider call", async () => {
    h.script("hold");
    await node.post({ prompt: "dedupe repeat two", requestId: "dd-b", clientNodeId: "dd-b-node" });
    for (let i = 0; i < 300 && h.state.renderCalls < 1; i++) await new Promise((r) => setTimeout(r, 10));
    const again = await node.post({ prompt: "dedupe repeat two", requestId: "dd-b", clientNodeId: "dd-b-node" });
    assert.equal(again.status, 200);
    assert.equal((await again.json()).state, "running");
    h.release();
    assert.equal((await settle("dd-b")).state, "succeeded");
    assert.equal(h.state.renderCalls, 1);
  });

  it("a request id that belongs to a different request is refused as a conflict, not replayed", async () => {
    await node.post({ prompt: "dedupe repeat three", requestId: "dd-c", clientNodeId: "dd-c-node" });
    await settle("dd-c");
    const other = await node.post({ prompt: "dedupe repeat three, changed", requestId: "dd-c", clientNodeId: "dd-c-node" });
    assert.equal(other.status, 409);
    assert.equal((await other.json()).error.code, "REQUEST_ID_CONFLICT");
    assert.equal(h.state.renderCalls, 1);
  });

  it("an unknown outcome is replayed as unknown, with no new call", async () => {
    h.script("drop");
    await node.post({ prompt: "dedupe repeat four", requestId: "dd-d", clientNodeId: "dd-d-node" });
    assert.equal((await settle("dd-d")).state, "unknown");
    const again = await node.post({ prompt: "dedupe repeat four", requestId: "dd-d", clientNodeId: "dd-d-node" });
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.deepEqual([body.deduplicated, body.state, body.ok], [true, "unknown", false]);
    assert.equal(body.result, undefined);
    assert.equal(h.state.renderCalls, 1);
  });
});

const INTENT = generationIntentKey({ test: "direct dedupe lock" });

describe("a direct request that names an intent is one node to the lock, with or without a session", () => {
  it("a new request for an intent whose earlier attempt is unknown is refused naming that attempt; superseding it goes through once", async () => {
    h.script("drop");
    await node.post({ prompt: "dedupe intent one", requestId: "di-1", clientNodeId: INTENT });
    const first = await settle("di-1");
    assert.equal(first.state, "unknown");
    const attemptId = first.steps[0].attempts[0].attemptId;
    const calls = h.state.renderCalls;
    const plain = await node.post({ prompt: "dedupe intent one", requestId: "di-2", clientNodeId: INTENT });
    const refusal = await plain.json();
    assert.equal(plain.status, 409);
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.attemptId, attemptId);
    assert.equal(refusal.error.details.requestId, "di-1");
    assert.equal(h.state.renderCalls, calls);
    const anew = await node.post({ prompt: "dedupe intent one", requestId: "di-3", clientNodeId: INTENT, supersedesAttemptId: attemptId });
    assert.equal(anew.status, 202);
    assert.equal((await settle("di-3")).state, "succeeded");
    assert.equal(h.state.renderCalls, calls + 1);
    assert.equal(h.ledger.findNodeHold(h.core().db, "", INTENT), null);
  });

  it("a session-less client node id that is not an intent key is not locked (unrelated callers cannot collide on a common name)", async () => {
    h.script("hold");
    assert.equal((await node.post({ prompt: "dedupe common one", requestId: "dc-1", clientNodeId: "n1" })).status, 202);
    assert.equal((await node.post({ prompt: "dedupe common two", requestId: "dc-2", clientNodeId: "n1" })).status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < 2; i++) await new Promise((r) => setTimeout(r, 10));
    h.release();
    assert.equal(h.state.renderCalls, 2);
  });

  it("a direct request with no client node id has nothing to lock on, as before", async () => {
    h.script("hold");
    assert.equal((await node.post({ prompt: "dedupe free one", requestId: "df-1" })).status, 202);
    assert.equal((await node.post({ prompt: "dedupe free two", requestId: "df-2" })).status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < 2; i++) await new Promise((r) => setTimeout(r, 10));
    h.release();
    assert.equal(h.state.renderCalls, 2);
  });
});

describe("the request identity", () => {
  const body = (over: Record<string, unknown> = {}) => ({ prompt: "  a harbour  ", quality: "low", size: "1024x1024", n: 1, references: ["data:image/png;base64,AAAA"], moderation: "low", sessionId: undefined, ...over });
  it("is the same for the same intent however it is spelled, and different when anything that is asked for differs", () => {
    const key = (b: Record<string, unknown>) => generationIntentKey(intentOfBody(b));
    assert.equal(key(body()), key(body({ prompt: "a harbour", requestId: "x", clientNodeId: "y", supersedesAttemptId: "z", async: true })), "ids and delivery flags are not part of the intent; the prompt is trimmed");
    assert.equal(key(body()), key({ moderation: "low", n: 1, size: "1024x1024", quality: "low", prompt: "a harbour", references: ["data:image/png;base64,AAAA"] }), "key order does not matter");
    assert.notEqual(key(body()), key(body({ prompt: "a harbour!" })));
    assert.notEqual(key(body()), key(body({ quality: "high" })));
    assert.notEqual(key(body()), key(body({ sessionId: "s1" })));
    assert.notEqual(key(body()), key(body({ parentNodeId: "n_1" })));
    assert.notEqual(key(body()), key(body({ references: ["data:image/png;base64,BBBB"] })), "the image bytes decide");
    assert.equal(key(body()), key(body({ references: ["data:image/jpeg;base64,AAAA"] })), "the bytes, not the declared type");
    assert.match(key(body()), /^gi-[0-9a-f]{32}$/);
    assert.match(directRequestId(key(body()), "ab12cd34"), /^[A-Za-z0-9._:-]{1,128}$/);
    assert.notEqual(directRequestId(key(body())), directRequestId(key(body()), "ab12cd34"));
  });
});
