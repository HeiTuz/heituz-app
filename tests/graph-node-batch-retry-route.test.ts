import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * "Run the failed cells again" through the real run route: the same node of the same graph, asked for as many images as
 * cells that did not succeed. The graph keeps its own `n` (the node still holds eight images), the run makes exactly the
 * images asked for, and the request id is still the app's idempotency key: the same body is answered from the ledger and
 * sends nothing, a different count under the same id is a conflict.
 */

let h: Harness;
before(async () => { h = await startHarness("batch-retry"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

/** The harness's saved graph, with the node's own `n` written into it as the app saves it. */
function graphWithN(n: number) {
  const sess = h.graph({ nodes: ["grok"] });
  const session = h.sessions.getSession(sess.sessionId)!;
  const saved = h.sessions.saveGraph(sess.sessionId, { expectedVersion: session.graphVersion,
    nodes: session.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: { ...node.data, n } })),
    edges: session.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number };
  return { sessionId: sess.sessionId, graphVersion: saved.graphVersion };
}

const node = { grok: { prompt: "retry route harbour one", provider: "oauth", model: "gpt-6-luna", size: "1024x1024" } };

describe("run the failed cells again", () => {
  it("makes only the images asked for, and the graph's n is untouched", async () => {
    const sess = graphWithN(8);
    const body = h.submission(sess, "node", "grok", "retry-route-1", ["grok"], node, { count: 2 });
    const accepted = await h.post(body);
    assert.equal(accepted.status, 202);
    const view = await accepted.json();
    assert.equal(view.steps.length, 2, "two cells to make, two steps");
    assert.equal(view.summary.run, 2);
    assert.equal(view.summary.estimate.byUnit.images, 2);
    assert.deepEqual(view.steps.map((step: any) => step.ordinal), [0, 1]);
    assert.equal(view.steps[0].requestId, "retry-route-1");
    const settled = await h.settled("retry-route-1");
    assert.equal(settled.state, "succeeded");
    assert.equal(h.state.renderCalls, 2, "exactly two paid submissions");
    assert.equal(h.sessions.getSession(sess.sessionId)!.nodes[0]!.data.n, 8, "the node still holds its eight images");
  });

  it("answers the same request id and count from the ledger, and sends nothing", async () => {
    const sess = graphWithN(8);
    const body = h.submission(sess, "node", "grok", "retry-route-2", ["grok"], node, { count: 3 });
    assert.equal((await h.post(body)).status, 202);
    await h.settled("retry-route-2");
    assert.equal(h.state.renderCalls, 3);
    const repeated = await h.post(body);
    assert.equal(repeated.status, 200);
    const answer = await repeated.json();
    assert.equal(answer.deduplicated, true);
    assert.equal(h.state.renderCalls, 3, "a repeat sends nothing");
    assert.equal(h.ledger.listRuns(h.core().db, { requestId: "retry-route-2" }).length, 1);
  });

  it("refuses the same id with a different count, and never sends", async () => {
    const sess = graphWithN(8);
    assert.equal((await h.post(h.submission(sess, "node", "grok", "retry-route-3", ["grok"], node, { count: 2 }))).status, 202);
    await h.settled("retry-route-3");
    const before = h.state.renderCalls;
    const changed = await h.post(h.submission(sess, "node", "grok", "retry-route-3", ["grok"], node, { count: 3 }));
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).error.code, "REQUEST_ID_CONFLICT");
    assert.equal(h.state.renderCalls, before);
  });

  it("refuses more images than the node has, before anything is stored or sent", async () => {
    const sess = graphWithN(8);
    const refused = await h.post(h.submission(sess, "node", "grok", "retry-route-4", ["grok"], node, { count: 9 }));
    assert.equal(refused.status, 422);
    const body = await refused.json();
    assert.equal(body.error.code, "NODE_COUNT_INVALID");
    assert.equal(body.error.details.nodeId, "grok");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "retry-route-4"), null);
    assert.equal(h.state.renderCalls, 0);
  });

  it("plans the run without sending it when the plan is only previewed", async () => {
    const sess = graphWithN(8);
    const preview = await h.post(h.submission(sess, "node", "grok", "retry-route-5", ["grok"], node, { count: 2, dryRun: true }));
    assert.equal(preview.status, 200);
    const body = await preview.json();
    assert.equal(body.dryRun, true);
    assert.equal(body.steps.length, 2);
    assert.equal(body.summary.estimate.byUnit.images, 2);
    assert.equal(h.state.renderCalls, 0);
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "retry-route-5"), null);
  });
});
