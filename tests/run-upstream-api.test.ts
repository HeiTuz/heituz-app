import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * Upstream and dirty runs end to end: a real Express app, the real engine and a scripted loopback provider.
 * The provider's `renderCalls` is the number of paid submissions. Prompts are unique to each test because
 * identical inputs are reused across sessions.
 */

let h: Harness;
before(async () => { h = await startHarness("upstream"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

const LINEAR = { nodes: ["a", "b", "c"], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] };
// r feeds x and y; x is the source image of t and y a reference of t.
const DIAMOND = { nodes: ["r", "x", "y", "t"], edges: [{ from: "r", to: "x" }, { from: "r", to: "y" }, { from: "x", to: "t", port: "source" as const }, { from: "y", to: "t", port: "refs" as const }] };

const stepOf = (view: any, nodeId: string) => view.steps.find((step: any) => step.nodeId === nodeId);

describe("upstream run", () => {
  it("runs a chain in dependency order, each step reading the result of the one before it", async () => {
    const sess = h.graph(LINEAR);
    const prompts = { a: "chain A one", b: "chain B one", c: "chain C one" };
    const body = h.submission(sess, "upstream", "c", "chain-1", ["a", "b", "c"], { a: { prompt: prompts.a }, b: { prompt: prompts.b }, c: { prompt: prompts.c } });
    const res = await h.post(body);
    assert.equal(res.status, 202);
    const accepted = await res.json();
    assert.deepEqual(accepted.steps.map((step: any) => step.nodeId), ["a", "b", "c"]);
    assert.deepEqual(accepted.steps.map((step: any) => step.disposition), ["run", "run", "run"]);
    assert.deepEqual(accepted.steps.map((step: any) => step.inputsFinal), [true, false, false], "only the first step's input exists when the plan is made");
    assert.equal(accepted.steps[2].requestId, "chain-1", "the target's job events are the run's own request id");
    assert.deepEqual(accepted.summary, { run: 3, reuse: 0, unchanged: 0, estimate: { byUnit: { images: 3 }, spend: 3, unavailableSteps: 0 } });
    assert.equal(accepted.steps[1].dependsOn[0], accepted.steps[0].stepId);

    const view = await h.settled("chain-1");
    assert.equal(view.state, "succeeded");
    assert.equal(h.state.renderCalls, 3);
    assert.deepEqual(view.steps.map((step: any) => step.state), ["succeeded", "succeeded", "succeeded"]);
    // The provisional hash was replaced by the one made from the real bytes of the step before.
    const [a, b, c] = ["a", "b", "c"].map((id) => stepOf(view, id));
    assert.notEqual(b.inputHash, accepted.steps[1].inputHash);
    assert.notEqual(c.inputHash, accepted.steps[2].inputHash);
    assert.equal(a.inputHash, accepted.steps[0].inputHash, "a step whose input existed keeps its plan hash");
    const attemptB = h.ledger.listAttempts(h.core().db, { stepId: b.stepId })[0]!;
    assert.equal(attemptB.inputHash, b.inputHash);
    const snapshot = attemptB.requestSnapshot as { inputsFinal: boolean; inputs: Array<{ port: string; sha256: string | null; fromNode: string | null }> };
    assert.equal(snapshot.inputsFinal, true);
    const source = snapshot.inputs.find((input) => input.port === "source")!;
    assert.equal(source.fromNode, "a");
    assert.equal(source.sha256, a.attempts[0].result.sha256, "the input hash carries the sha256 of the image it read");
    // And the target read b's result, not a's or anything on the canvas.
    const done = h.events.find((entry) => entry.jobId === "chain-1" && entry.event === "done")!;
    assert.equal(done.data.nodeId, c.attempts[0].result.nodeId);
  });
});

describe("the plan", () => {
  it("is deterministic, lists each step's inputs with where they come from, and a dry run writes nothing", async () => {
    const sess = h.graph(DIAMOND);
    const requests = { r: { prompt: "plan R one" }, x: { prompt: "plan X one" }, y: { prompt: "plan Y one" }, t: { prompt: "plan T one" } };
    const body = h.submission(sess, "upstream", "t", "plan-1", ["r", "x", "y", "t"], requests, { dryRun: true });
    const first = await (await h.post(body)).json();
    const second = await (await h.post({ ...body, requestId: "plan-2" })).json();
    assert.equal(first.dryRun, true);
    assert.equal(first.planHash, second.planHash, "the same request on the same graph is the same plan, whatever its ids");
    assert.deepEqual(first.steps.map((step: any) => step.nodeId), ["r", "x", "y", "t"], "dependency order, ties by node id");
    assert.deepEqual(first.steps.map((step: any) => step.ordinal), [0, 1, 2, 3]);
    assert.deepEqual(first.steps.map((step: any) => step.inputHash), second.steps.map((step: any) => step.inputHash));
    const t = first.steps[3];
    assert.deepEqual(t.dependsOn, [first.steps[1].stepId, first.steps[2].stepId]);
    const imageInputs = t.inputs.filter((input: any) => input.type === "image").map((input: any) => [input.port, input.index, input.fromNode]);
    assert.deepEqual(imageInputs, [["source", 0, "x"], ["refs", 0, "y"]]);
    assert.equal(t.inputs.find((input: any) => input.port === "prompt").type, "text");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "plan-1"), null, "a dry run leaves nothing in the ledger");
    assert.equal(h.state.renderCalls, 0);
    // Anything that changes the plan changes its hash.
    const other = await (await h.post(h.submission(sess, "upstream", "t", "plan-3", ["r", "x", "y", "t"], { ...requests, y: { prompt: "plan Y two" } }, { dryRun: true }))).json();
    assert.notEqual(other.planHash, first.planHash);
    // The hash is the plan's content: on a graph with nothing run yet a dirty plan has the same steps as an upstream one...
    const dirty = await (await h.post(h.submission(sess, "dirty", "t", "plan-4", ["r", "x", "y", "t"], requests, { dryRun: true }))).json();
    assert.equal(dirty.planHash, first.planHash, "what the plan does is what its hash says, not the name of the mode");
    // ...and once the graph has results, the same two requests are different plans.
    assert.equal((await h.post(h.submission(sess, "upstream", "t", "plan-5", ["r", "x", "y", "t"], requests))).status, 202);
    const current = h.commitResults(sess, await h.settled("plan-5"));
    const upstreamNow = await (await h.post(h.submission(current, "upstream", "t", "plan-6", ["r", "x", "y", "t"], requests, { dryRun: true }))).json();
    const dirtyNow = await (await h.post(h.submission(current, "dirty", "t", "plan-7", ["r", "x", "y", "t"], requests, { dryRun: true }))).json();
    assert.notEqual(dirtyNow.planHash, upstreamNow.planHash, "dirty leaves current ancestors out");
    // Now the images the target reads exist on the canvas, so the plan response carries the sha256 of their bytes.
    const existingImage = upstreamNow.steps[3].inputs.find((input: any) => input.type === "image")!;
    assert.match(String(existingImage.sha256), /^[0-9a-f]{64}$/, "an input that exists now carries its byte hash");
  });

  it("records a text node as the source of a step's prompt, and the prompt text is part of the step's hash", async () => {
    const sess = h.graph({ nodes: ["x", "y"], edges: [{ from: "x", to: "y" }], text: { txt: "source text" }, texts: [["txt", "x"]] });
    const nodes = ["x", "y", "txt"];
    // The prompt of x is what its text node says: that is what the app edits.
    const dry = (prompt: string, id: string) => h.post(h.submission(sess, "upstream", "y", id, nodes, { txt: { prompt }, y: { prompt: "text prov Y" } }, { dryRun: true })).then((res) => res.json());
    const first = await dry("text prov one", "text-1");
    const promptInput = first.steps[0].inputs.find((input: any) => input.port === "prompt");
    assert.deepEqual([promptInput.fromNode, promptInput.fromPort, promptInput.type], ["txt", "text", "text"], "the prompt came from the text node");
    assert.equal(first.steps[1].inputs.find((input: any) => input.port === "prompt").fromNode, null, "y has no text node behind it");
    const second = await dry("text prov two", "text-2");
    assert.notEqual(second.steps[0].inputHash, first.steps[0].inputHash, "the text the node produces is an input of the step");
    assert.notEqual(second.steps[1].inputHash, first.steps[1].inputHash, "and a change in it reaches the steps below");
    assert.equal(second.planHash === first.planHash, false);
  });

  it("refuses a run whose confirmed plan is no longer the plan", async () => {
    const sess = h.graph(LINEAR);
    const body = h.submission(sess, "upstream", "c", "confirm-1", ["a", "b", "c"], { a: { prompt: "confirm A" }, b: { prompt: "confirm B" }, c: { prompt: "confirm C" } });
    const shown = await (await h.post({ ...body, dryRun: true })).json();
    // Somebody changes a node's prompt after the plan was shown.
    const changed = h.submission(sess, "upstream", "c", "confirm-2", ["a", "b", "c"], { a: { prompt: "confirm A" }, b: { prompt: "confirm B changed" }, c: { prompt: "confirm C" } },
      { expectedPlanHash: shown.planHash });
    const refused = await h.post(changed);
    assert.equal(refused.status, 409);
    const refusal = await refused.json();
    assert.equal(refusal.error.code, "PLAN_CHANGED");
    assert.notEqual(refusal.error.details.planHash, shown.planHash);
    assert.equal(h.state.renderCalls, 0);
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "confirm-2"), null);
    // The prompt is put back: the plan is the one that was confirmed.
    const restored = h.submission(sess, "upstream", "c", "confirm-3", ["a", "b", "c"], { a: { prompt: "confirm A" }, b: { prompt: "confirm B" }, c: { prompt: "confirm C" } },
      { expectedPlanHash: shown.planHash });
    const ok = await h.post(restored);
    assert.equal(ok.status, 202);
    await h.settled("confirm-3");
  });

  it("takes a request id only in the form the rest of the app keeps, and a node named like an Object property is not mistaken for a requested one", async () => {
    const sess = h.graph({ nodes: ["constructor", "t"], edges: [{ from: "constructor", to: "t" }] });
    for (const bad of ["has space", "x/y", "a".repeat(121), ""]) {
      const res = await h.post(h.submission(sess, "upstream", "t", bad, ["t"], {}));
      assert.equal(res.status, 400, `request id ${JSON.stringify(bad.slice(0, 12))}`);
      assert.equal((await res.json()).error.code, "RUN_REQUEST_INVALID");
    }
    assert.equal((await h.post(h.submission(sess, "upstream", "t", "a".repeat(120), ["t"], {}, { dryRun: true }))).status, 200);
    // "constructor" is an ordinary node: a step like any other, whatever Object.prototype says. One with nothing to generate and an
    // image on display is an input instead.
    const plan = await (await h.post(h.submission(sess, "upstream", "t", "proto-1", ["constructor", "t"], { constructor: { prompt: "proto C" }, t: { prompt: "proto T" } }, { dryRun: true }))).json();
    assert.deepEqual(plan.steps.map((step: any) => step.nodeId), ["constructor", "t"]);
  });

  it("rejects inputs for a node the target does not run, a target with no prompt, and a step that cannot be sent", async () => {
    const sess = h.graph({ nodes: ["a", "b", "z"], edges: [{ from: "a", to: "b" }] });
    const stray = await h.post(h.submission(sess, "upstream", "b", "stray-1", ["a", "b"], {}, { nodeInputs: { z: { references: ["AAAA"] } } }));
    assert.equal(stray.status, 400);
    assert.deepEqual((await stray.json()).error.details.nodes, ["z"]);
    const noTarget = await h.post(h.submission(sess, "upstream", "b", "stray-2", ["a", "b"], { b: { prompt: "" } }));
    assert.equal(noTarget.status, 400);
    assert.equal((await noTarget.json()).error.code, "INVALID_PROMPT");
    // KIE does not accept input images, so a KIE node downstream of another cannot be planned; the answer names the node.
    const kie = await h.post(h.submission(sess, "upstream", "b", "stray-3", ["a", "b"], { b: { provider: "kie", model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" } }));
    assert.equal(kie.status, 422);
    const refusal = await kie.json();
    // The node says KIE; the graph that holds it breaks the workflow rules, and the check names the node before a request is built.
    assert.equal(refusal.error.code, "WORKFLOW_INVALID");
    assert.deepEqual(refusal.error.details.issues.map((issue: any) => [issue.code, issue.node]), [["CAPABILITY_LIMIT_EXCEEDED", "b"]]);
    assert.equal(h.state.renderCalls, 0);
  });
});

describe("reuse and dirty", () => {
  it("a second upstream run reuses the unchanged ancestors and runs the target again; upstreamReuse never runs everything", async () => {
    const sess = h.graph(DIAMOND);
    const requests = { r: { prompt: "reuse R one" }, x: { prompt: "reuse X one" }, y: { prompt: "reuse Y one" }, t: { prompt: "reuse T one" } };
    const nodes = ["r", "x", "y", "t"];
    await h.post(h.submission(sess, "upstream", "t", "reuse-1", nodes, requests));
    const first = await h.settled("reuse-1");
    assert.equal(first.state, "succeeded");
    assert.equal(h.state.renderCalls, 4);
    const next = h.commitResults(sess, first);

    const dry = await (await h.post(h.submission(next, "upstream", "t", "reuse-2", nodes, requests, { dryRun: true }))).json();
    assert.deepEqual(dry.steps.map((step: any) => [step.nodeId, step.disposition]), [["r", "reuse"], ["x", "reuse"], ["y", "reuse"], ["t", "run"]]);
    assert.deepEqual(dry.summary, { run: 1, reuse: 3, unchanged: 0, estimate: { byUnit: { images: 1 }, spend: 1, unavailableSteps: 0 } });
    assert.ok(dry.steps.slice(0, 3).every((step: any) => step.inputsFinal && step.reuse.applied && step.reuse.candidate.attemptId));

    assert.equal((await h.post(h.submission(next, "upstream", "t", "reuse-2", nodes, requests))).status, 202);
    const second = await h.settled("reuse-2");
    assert.equal(second.state, "succeeded");
    assert.equal(h.state.renderCalls, 5, "only the target went to the provider");
    assert.deepEqual(second.steps.map((step: any) => [step.nodeId, step.state, step.disposition]), [["r", "succeeded", "reuse"], ["x", "succeeded", "reuse"], ["y", "succeeded", "reuse"], ["t", "succeeded", "run"]]);
    assert.ok(second.steps.slice(0, 3).every((step: any) => step.reusedFromAttemptId && step.attempts.length === 0));
    // The target read the reused images, so it is the same input as the first run's target.
    assert.equal(stepOf(second, "t").inputHash, stepOf(first, "t").inputHash);

    const all = h.commitResults(next, second);
    assert.equal((await h.post(h.submission(all, "upstream", "t", "reuse-3", nodes, requests, { upstreamReuse: "never" }))).status, 202);
    const third = await h.settled("reuse-3");
    assert.equal(third.summary.run, 4);
    assert.equal(h.state.renderCalls, 9, "with reuse off every step runs again");
    assert.notEqual(stepOf(third, "x").inputHash, stepOf(first, "x").inputHash, "r produced a new image, so x's input is a different one");
  });

  it("the target is reused only when the request says so, and a run of reused steps calls nothing", async () => {
    const sess = h.graph(LINEAR);
    const requests = { a: { prompt: "target reuse A" }, b: { prompt: "target reuse B" }, c: { prompt: "target reuse C" } };
    const nodes = ["a", "b", "c"];
    await h.post(h.submission(sess, "upstream", "c", "tr-1", nodes, requests));
    const first = await h.settled("tr-1");
    const next = h.commitResults(sess, first);
    const before = h.state.renderCalls;
    const res = await h.post(h.submission(next, "upstream", "c", "tr-2", nodes, requests, { reuse: "if-same-input" }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.reused, true);
    assert.deepEqual(body.steps.map((step: any) => step.disposition), ["reuse", "reuse", "reuse"]);
    const done = await h.waitFor("tr-2", "done");
    assert.equal(done.data.reused, true);
    assert.equal(h.state.renderCalls, before);
    assert.equal((await h.get("/api/runs/tr-2")).state, "succeeded");
  });

  it("dirty leaves current ancestors alone and runs only what changed, with the downstream of a change", async () => {
    const sess = h.graph(DIAMOND);
    const requests = { r: { prompt: "dirty R one" }, x: { prompt: "dirty X one" }, y: { prompt: "dirty Y one" }, t: { prompt: "dirty T one" } };
    const nodes = ["r", "x", "y", "t"];
    await h.post(h.submission(sess, "upstream", "t", "dirty-1", nodes, requests));
    const full = await h.settled("dirty-1");
    const current = h.commitResults(sess, full);
    const callsAfterFull = h.state.renderCalls;

    // Nothing changed: only the target is in the plan (a target is not reused unless asked).
    const idle = await (await h.post(h.submission(current, "dirty", "t", "dirty-2", nodes, requests, { dryRun: true }))).json();
    assert.deepEqual(idle.steps.map((step: any) => step.nodeId), ["t"]);
    assert.deepEqual(idle.unchanged.map((entry: any) => entry.nodeId), ["r", "x", "y"]);
    assert.deepEqual(idle.summary, { run: 1, reuse: 0, unchanged: 3, estimate: { byUnit: { images: 1 }, spend: 1, unavailableSteps: 0 } });
    assert.equal(idle.steps[0].inputsFinal, true, "the target reads images that exist");

    // y's prompt changed: y and t run, r and x are left alone.
    const changed = { ...requests, y: { prompt: "dirty Y two" } };
    assert.equal((await h.post(h.submission(current, "dirty", "t", "dirty-3", nodes, changed))).status, 202);
    const partial = await h.settled("dirty-3");
    assert.equal(partial.state, "succeeded");
    assert.deepEqual(partial.steps.map((step: any) => step.nodeId), ["y", "t"]);
    assert.deepEqual(partial.unchanged.map((entry: any) => entry.nodeId), ["r", "x"]);
    assert.equal(h.state.renderCalls, callsAfterFull + 2);
    // t read x's old image (the one on the canvas) and y's new one.
    const attemptT = h.ledger.listAttempts(h.core().db, { stepId: stepOf(partial, "t").stepId })[0]!;
    const inputs = (attemptT.requestSnapshot as any).inputs as Array<{ port: string; sha256: string }>;
    assert.equal(inputs.find((input) => input.port === "source")!.sha256, stepOf(full, "x").attempts[0].result.sha256);
    assert.equal(inputs.find((input) => input.port === "refs")!.sha256, stepOf(partial, "y").attempts[0].result.sha256);
    assert.notEqual(stepOf(partial, "y").attempts[0].result.sha256, stepOf(full, "y").attempts[0].result.sha256);
  });

  it("a change at the root reaches every step below it, because the images they read are new ones", async () => {
    const sess = h.graph(DIAMOND);
    const requests = { r: { prompt: "root R one" }, x: { prompt: "root X one" }, y: { prompt: "root Y one" }, t: { prompt: "root T one" } };
    const nodes = ["r", "x", "y", "t"];
    await h.post(h.submission(sess, "upstream", "t", "root-1", nodes, requests));
    const full = await h.settled("root-1");
    const current = h.commitResults(sess, full);
    const calls = h.state.renderCalls;
    const changed = { ...requests, r: { prompt: "root R two" } };
    const dry = await (await h.post(h.submission(current, "dirty", "t", "root-2", nodes, changed, { dryRun: true }))).json();
    assert.deepEqual(dry.steps.map((step: any) => [step.nodeId, step.disposition, step.inputsFinal]), [["r", "run", true], ["x", "run", false], ["y", "run", false], ["t", "run", false]]);
    assert.deepEqual(dry.unchanged, []);
    assert.equal((await h.post(h.submission(current, "dirty", "t", "root-2", nodes, changed))).status, 202);
    const rerun = await h.settled("root-2");
    assert.equal(h.state.renderCalls, calls + 4);
    for (const id of ["x", "y", "t"]) assert.notEqual(stepOf(rerun, id).inputHash, stepOf(full, id).inputHash, `${id} reads a new image`);
    // The new x read the new r (not the one on the canvas).
    const xAttempt = h.ledger.listAttempts(h.core().db, { stepId: stepOf(rerun, "x").stepId })[0]!;
    const xSource = ((xAttempt.requestSnapshot as any).inputs as Array<{ port: string; sha256: string }>).find((input) => input.port === "source")!;
    assert.equal(xSource.sha256, stepOf(rerun, "r").attempts[0].result.sha256);
    assert.notEqual(xSource.sha256, stepOf(full, "r").attempts[0].result.sha256);
  });

  it("a node whose last success is not the image it shows is not unchanged: it takes its recorded result back", async () => {
    const sess = h.graph(LINEAR);
    const requests = { a: { prompt: "shown A" }, b: { prompt: "shown B" }, c: { prompt: "shown C" } };
    const nodes = ["a", "b", "c"];
    await h.post(h.submission(sess, "upstream", "c", "shown-1", nodes, requests));
    const full = await h.settled("shown-1");
    const current = h.commitResults(sess, full);
    // The canvas shows an image for node b that the ledger never recorded for it (generated some other way).
    const session = h.sessions.getSession(current.sessionId)!;
    const swapped = h.sessions.saveGraph(current.sessionId, { expectedVersion: session.graphVersion,
      nodes: session.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: node.id === "b" ? { ...node.data, serverNodeId: "n_somewhere_else" } : node.data })),
      edges: session.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number };
    const dry = await (await h.post(h.submission({ ...current, graphVersion: swapped.graphVersion }, "dirty", "c", "shown-2", nodes, requests, { dryRun: true }))).json();
    assert.deepEqual(dry.steps.map((step: any) => [step.nodeId, step.disposition]), [["b", "reuse"], ["c", "run"]]);
    assert.deepEqual(dry.unchanged.map((entry: any) => entry.nodeId), ["a"]);
    assert.equal(dry.steps[0].reuse.candidate.resultNodeId, stepOf(full, "b").attempts[0].result.nodeId);
    assert.equal(dry.steps[1].inputsFinal, true, "c reads the recorded image of b, which exists");
  });
});

const reqs = (tag: string, nodes: string[]) => Object.fromEntries(nodes.map((id) => [id, { prompt: `${tag} ${id}` }]));
const waitUntil = async (condition: () => boolean, what: string, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("a step that did not produce a result", () => {
  it("failed: the steps that read it are skipped without being sent, the independent branch goes on", async () => {
    const sess = h.graph(DIAMOND);
    h.script("success", "reject"); // r succeeds, x is refused, y (not downstream of x) succeeds
    assert.equal((await h.post(h.submission(sess, "upstream", "t", "fail-1", ["r", "x", "y", "t"], reqs("fail", ["r", "x", "y", "t"])))).status, 202);
    const view = await h.settled("fail-1");
    assert.equal(view.state, "failed");
    assert.deepEqual(view.steps.map((step: any) => [step.nodeId, step.state]), [["r", "succeeded"], ["x", "failed"], ["y", "succeeded"], ["t", "skipped"]]);
    const t = stepOf(view, "t");
    assert.equal(t.reasonCode, "UPSTREAM_FAILED");
    assert.equal(t.attempts[0].state, "canceled", "its planned attempt ended without a submission");
    assert.equal(t.attempts[0].submittedAt, null);
    assert.equal(h.state.renderCalls, 3, "the skipped target reached no provider");
    // A client following the skipped target's job is told, instead of waiting for a result that will not come.
    const error = await h.waitFor("fail-1", "error");
    assert.equal(error.data.code, "UPSTREAM_FAILED");
  });

  it("unknown on the account lane: it is never resent, the steps behind it are skipped, an independent sibling still goes", async () => {
    const sess = h.graph(DIAMOND);
    h.script("success", "drop"); // r succeeds, the connection of x drops: x may have been billed
    assert.equal((await h.post(h.submission(sess, "upstream", "t", "doubt-1", ["r", "x", "y", "t"], reqs("doubt", ["r", "x", "y", "t"])))).status, 202);
    const view = await h.settled("doubt-1");
    assert.equal(view.state, "blocked_unknown");
    assert.deepEqual(view.steps.map((step: any) => [step.nodeId, step.state]), [["r", "succeeded"], ["x", "unknown"], ["y", "succeeded"], ["t", "skipped"]]);
    // One doubt on the user's own subscription account does not stop what does not read it (lib/engine/runExecutor.ts); a credit lane
    // or a capped run still stops (run-executor.test.ts).
    assert.equal(stepOf(view, "t").reasonCode, "UPSTREAM_UNKNOWN");
    assert.equal(h.state.renderCalls, 3);
    // Nothing resubmits it afterwards.
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(h.state.renderCalls, 3);
    assert.equal(h.ledger.listAttempts(h.core().db, { runId: view.runId }).filter((attempt) => attempt.submittedAt !== null).length, 3);
    const error = await h.waitFor("doubt-1", "error");
    assert.equal(error.data.code, "UPSTREAM_UNKNOWN");
  });

  it("a plain new run over the node in doubt is refused (naming the node); the user's explicit choice passes", async () => {
    const sess = h.graph(LINEAR);
    h.script("success", "drop"); // a succeeds, b is unknown
    await h.post(h.submission(sess, "upstream", "c", "again-1", ["a", "b", "c"], reqs("again", ["a", "b", "c"])));
    const first = await h.settled("again-1");
    assert.equal(first.state, "blocked_unknown");
    const unknownAttempt = stepOf(first, "b").attempts[0].attemptId;
    const calls = h.state.renderCalls;

    const plain = await h.post(h.submission(sess, "upstream", "c", "again-2", ["a", "b", "c"], reqs("again", ["a", "b", "c"])));
    assert.equal(plain.status, 409);
    const refusal = await plain.json();
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.nodeId, "b");
    assert.equal(refusal.error.details.attemptId, unknownAttempt);
    assert.equal(refusal.error.details.requestId, "again-1.1", "the hold names the job of the step that is in doubt, which is where \"check again\" looks");
    assert.equal(h.state.renderCalls, calls);

    // "Check again" with that id looks at b's attempt, not at the target's (which was never sent).
    const again = await (await h.postTo("/api/runs/again-1.1/reconcile", {})).json();
    assert.equal(again.action, "still-unknown");
    assert.equal(again.run.steps.find((step: any) => step.nodeId === "b").attempts[0].attemptId, unknownAttempt);
    assert.equal(h.state.renderCalls, calls, "looking again sends nothing");
    const skipped = await (await h.postTo("/api/runs/again-1/reconcile", {})).json();
    assert.equal(skipped.action, "already-final", "the target was skipped, not in doubt: nothing to look at");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "again-2"), null, "a refused run leaves nothing behind, no half-reserved nodes");

    const chosen = await h.post(h.submission(sess, "upstream", "c", "again-3", ["a", "b", "c"], reqs("again", ["a", "b", "c"]), { supersedesAttemptId: unknownAttempt }));
    assert.equal(chosen.status, 202);
    const second = await h.settled("again-3");
    assert.equal(second.state, "succeeded");
    assert.equal(stepOf(second, "b").attempts[0].supersedes, unknownAttempt);
    assert.equal(stepOf(second, "a").disposition, "reuse", "a's result was already there");
    assert.equal(h.state.renderCalls, calls + 2, "b and c ran; a was reused");
  });

  it("a node that is busy in another run refuses the whole run before anything is sent", async () => {
    const sess = h.graph(LINEAR);
    h.script("hold");
    assert.equal((await h.post(h.submission(sess, "node", "a", "busy-1", ["a"], reqs("busy", ["a"])))).status, 202);
    await waitUntil(() => h.state.renderCalls === 1, "the held call");
    const refused = await h.post(h.submission(sess, "upstream", "c", "busy-2", ["a", "b", "c"], reqs("busy", ["a", "b", "c"]), { upstreamReuse: "never" }));
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.error.code, "RUN_STEP_IN_PROGRESS");
    assert.equal(body.error.details.nodeId, "a");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "busy-2"), null);
    h.release();
    await h.settled("busy-1");
    assert.equal(h.state.renderCalls, 1);
  });
});

describe("canceling a run", () => {
  it("what was not sent is canceled and the step in flight is stopped; nothing else reaches the provider", async () => {
    const sess = h.graph(LINEAR);
    h.script("hold");
    assert.equal((await h.post(h.submission(sess, "upstream", "c", "cancel-1", ["a", "b", "c"], reqs("cancel", ["a", "b", "c"])))).status, 202);
    await waitUntil(() => h.state.renderCalls === 1, "a to be in flight");
    const res = await h.postTo("/api/runs/cancel-1/cancel", {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.previousState, "running");
    const view = await h.settled("cancel-1");
    assert.equal(view.state, "unknown", "a was already sent: the cancel cannot say it was not billed");
    assert.deepEqual(view.steps.map((step: any) => step.state), ["unknown", "canceled", "canceled"]);
    assert.equal(stepOf(view, "a").attempts[0].reasonCode, "CANCELED_AFTER_SUBMIT");
    assert.equal(stepOf(view, "b").attempts[0].reasonCode, "RUN_CANCELED");
    assert.equal(stepOf(view, "b").attempts[0].submittedAt, null);
    h.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(h.state.renderCalls, 1, "the steps that had not been sent were never sent");
    // The jobs of the steps that never started say so.
    const error = h.events.find((entry) => entry.jobId === "cancel-1" && entry.event === "error");
    assert.equal(error?.data.code, "GENERATION_CANCELED");
  });

  it("canceling a finished run changes nothing", async () => {
    const sess = h.graph(LINEAR);
    await h.post(h.submission(sess, "upstream", "c", "cancel-2", ["a", "b", "c"], reqs("cancel late", ["a", "b", "c"])));
    const done = await h.settled("cancel-2");
    assert.equal(done.state, "succeeded");
    const res = await (await h.postTo("/api/runs/cancel-2/cancel", {})).json();
    assert.equal(res.alreadyFinal, true);
    assert.equal(res.run.state, "succeeded");
    assert.equal((await h.postTo("/api/runs/nope/cancel", {})).status, 404);
  });
});

describe("spend cap", () => {
  it("refuses a plan that would spend more than the cap and answers with the estimate of every step", async () => {
    const sess = h.graph(DIAMOND);
    const nodes = ["r", "x", "y", "t"];
    const refused = await h.post(h.submission(sess, "upstream", "t", "cap-1", nodes, reqs("cap", nodes), { spendCap: 3 }));
    assert.equal(refused.status, 422);
    const body = await refused.json();
    assert.equal(body.error.code, "SPEND_CAP_EXCEEDED");
    assert.deepEqual(body.error.details.estimate, { byUnit: { images: 4 }, spend: 4, unavailableSteps: 0 });
    assert.deepEqual(body.error.details.steps.map((step: any) => [step.nodeId, step.estimate.unit, step.estimate.amount]), [["r", "images", 1], ["x", "images", 1], ["y", "images", 1], ["t", "images", 1]]);
    assert.equal(h.state.renderCalls, 0);
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "cap-1"), null);
    assert.equal((await h.post(h.submission(sess, "upstream", "t", "cap-2", nodes, reqs("cap", nodes), { spendCap: 4, dryRun: true }))).status, 200);
  });

  it("counts only the steps that will be sent: reused steps are free", async () => {
    const sess = h.graph(LINEAR);
    const nodes = ["a", "b", "c"];
    await h.post(h.submission(sess, "upstream", "c", "cap-3", nodes, reqs("cap free", nodes)));
    const first = await h.settled("cap-3");
    const next = h.commitResults(sess, first);
    const res = await h.post(h.submission(next, "upstream", "c", "cap-4", nodes, reqs("cap free", nodes), { spendCap: 1, dryRun: true }));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).summary.estimate.spend, 1);
  });

  it("a lane without a price source is named as such, never counted as zero", async () => {
    const sess = h.graph({ nodes: ["a"] });
    const request = { a: { prompt: "cap unpriced", provider: "api", model: "gpt-5.6-luna" } };
    const free = await h.post(h.submission(sess, "upstream", "a", "cap-5", ["a"], request, { dryRun: true }));
    assert.equal(free.status, 200, "without a cap the plan is shown, with the missing estimate marked");
    const plan = await free.json();
    assert.equal(plan.steps[0].estimate.unit, null);
    assert.equal(plan.steps[0].estimate.amount, null);
    assert.match(plan.steps[0].estimate.source, /^unavailable:/);
    assert.equal(plan.summary.estimate.unavailableSteps, 1);
    const capped = await h.post(h.submission(sess, "upstream", "a", "cap-6", ["a"], request, { spendCap: 100 }));
    assert.equal(capped.status, 422);
    assert.equal((await capped.json()).error.code, "SPEND_ESTIMATE_UNAVAILABLE");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "cap-6"), null);
    assert.equal(h.state.renderCalls, 0);
  });

  it("prices a credits lane from the price table; a single node run is held to the cap too", async () => {
    const sess = h.graph({ nodes: ["k"] });
    const kie = { k: { prompt: "cap credits", provider: "kie", model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" } };
    const plan = await (await h.post(h.submission(sess, "upstream", "k", "cap-7", ["k"], kie, { dryRun: true }))).json();
    assert.equal(plan.steps[0].estimate.unit, "credits");
    assert.ok(plan.steps[0].estimate.amount > 0);
    assert.match(plan.steps[0].estimate.source, /^development-policy:/);
    const price = plan.steps[0].estimate.amount as number;
    const node = await h.post(h.submission(sess, "node", "k", "cap-8", ["k"], kie, { spendCap: price - 1 }));
    assert.equal(node.status, 422);
    const refusal = await node.json();
    assert.equal(refusal.error.code, "SPEND_CAP_EXCEEDED");
    assert.equal(refusal.error.details.steps[0].estimate.amount, price);
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "cap-8"), null);
  });

  it("a single oauth node counts as one image against the cap", async () => {
    const sess = h.graph({ nodes: ["s"] });
    const refused = await h.post(h.submission(sess, "node", "s", "cap-9", ["s"], reqs("cap single", ["s"]), { spendCap: 0 }));
    assert.equal(refused.status, 422);
    assert.equal((await refused.json()).error.code, "SPEND_CAP_EXCEEDED");
    assert.equal(h.state.renderCalls, 0);
    assert.equal((await h.post(h.submission(sess, "node", "s", "cap-10", ["s"], reqs("cap single", ["s"]), { spendCap: 1 }))).status, 202);
    await h.settled("cap-10");
  });
});

describe("following the steps", () => {
  it("a request id finds the run through the job id of any of its steps", async () => {
    const sess = h.graph(LINEAR);
    await h.post(h.submission(sess, "upstream", "c", "jobs-1", ["a", "b", "c"], reqs("jobs", ["a", "b", "c"])));
    const view = await h.settled("jobs-1");
    assert.deepEqual(view.steps.map((step: any) => step.requestId), ["jobs-1.0", "jobs-1.1", "jobs-1"]);
    const byStep = await h.get("/api/runs?requestId=jobs-1.1");
    assert.equal(byStep.runs.length, 1);
    assert.equal(byStep.runs[0].runId, view.runId);
    assert.equal((await h.get("/api/runs/jobs-1.0")).runId, view.runId);
    // A step's job id cannot be taken as the request id of another run, and a run cannot use another run's ids for its steps.
    const taken = await h.post(h.submission(sess, "node", "a", "jobs-1.0", ["a"], reqs("jobs other", ["a"])));
    assert.equal(taken.status, 409);
    assert.equal((await taken.json()).error.code, "REQUEST_ID_CONFLICT");
    const other = h.graph(LINEAR);
    const clash = await h.post(h.submission(other, "upstream", "c", "jobs-1", ["a", "b", "c"], reqs("jobs clash", ["a", "b", "c"])));
    assert.equal(clash.status, 409, "the run's own request id is taken");
    await h.post(h.submission(other, "node", "a", "jobs-2.1", ["a"], reqs("jobs clash node", ["a"])));
    await h.settled("jobs-2.1");
    const stepClash = await h.post(h.submission(other, "upstream", "c", "jobs-2", ["a", "b", "c"], reqs("jobs clash steps", ["a", "b", "c"]), { upstreamReuse: "never" }));
    assert.equal(stepClash.status, 409);
    const refusal = await stepClash.json();
    assert.equal(refusal.error.code, "REQUEST_ID_CONFLICT");
    assert.equal(refusal.error.details.jobRequestId, "jobs-2.1", "one of the run's own step ids was already in use");
    assert.equal(h.ledger.getRunByRequestId(h.core().db, "jobs-2"), null, "nothing of the refused run was stored");
  });

  it("the same upstream request twice runs once and replays the run", async () => {
    const sess = h.graph(LINEAR);
    h.script("hold");
    const body = h.submission(sess, "upstream", "c", "twice-1", ["a", "b", "c"], reqs("twice", ["a", "b", "c"]));
    assert.equal((await h.post(body)).status, 202);
    await waitUntil(() => h.state.renderCalls === 1, "the held call");
    const again = await h.post(body);
    assert.equal(again.status, 200);
    const replay = await again.json();
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.run.steps.length, 3);
    h.release();
    await h.settled("twice-1");
    assert.equal(h.state.renderCalls, 3);
  });
});

describe("a step that waits for the user", () => {
  /** A run with one waiting step, built in the ledger (no node type asks for the user yet; the review node is P5's). */
  function waitingRun(tag: string) {
    const core = h.core();
    const reuse = { policy: "never" as const, candidate: null, applied: false };
    h.ledger.createRun(core.db, { runId: `run_${tag}`, requestId: `req_${tag}`, fingerprint: `fp_${tag}`,
      plan: { schema: "imggen2.run-plan/3", source: "graph", sessionId: "s_gate", graphVersion: 1, mode: "upstream", targets: ["g"], spendCap: null, upstreamReuse: null, unchanged: [],
        summary: { run: 1, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] },
      steps: [{ id: `stp_${tag}`, ordinal: 0, nodeId: "g", nodeType: "review.gate", typeVersion: 1, inputHash: "ih", requestHash: "rh", reuse, jobRequestId: `req_${tag}` }],
      attempts: [{ id: `att_${tag}`, stepId: `stp_${tag}`, number: 1, supersedes: null, provider: "user", model: "review", renderer: null, billing: "none", supportsReconcile: false,
        requestHash: "rh", inputHash: "ih", requestSnapshot: {}, outputNodeId: `n_${tag}`, ownerPid: process.pid, ownerInstance: core.instanceId, ownerStartedAt: core.ownerStartedAt }] });
    return { runId: `run_${tag}`, stepId: `stp_${tag}`, attemptId: `att_${tag}`, waiting: core.awaitUser(`att_${tag}`) };
  }

  it("shows as awaiting_user, and the answer is recorded once and wakes the run", async () => {
    const gate = waitingRun("approve");
    const view = await h.get("/api/runs/req_approve");
    assert.equal(view.state, "awaiting_user");
    assert.equal(view.steps[0].state, "awaiting_user");
    assert.equal(view.steps[0].attempts[0].reconcilable, false);
    const answered = await h.postTo(`/api/runs/${gate.runId}/steps/${gate.stepId}/respond`, { decision: "approve" });
    assert.equal(answered.status, 200);
    const body = await answered.json();
    assert.equal(body.decision, "approved");
    assert.equal(body.run.state, "succeeded");
    assert.equal(await gate.waiting, "approved");
    const again = await h.postTo(`/api/runs/${gate.runId}/steps/${gate.stepId}/respond`, { decision: "reject" });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error.code, "STEP_NOT_AWAITING_USER");
  });

  it("a rejection fails the step; an unknown run or step, and a bad answer, are explained", async () => {
    const gate = waitingRun("reject");
    assert.equal((await h.postTo(`/api/runs/${gate.runId}/steps/${gate.stepId}/respond`, { decision: "maybe" })).status, 400);
    assert.equal((await h.postTo(`/api/runs/nope/steps/${gate.stepId}/respond`, { decision: "approve" })).status, 404);
    assert.equal((await h.postTo(`/api/runs/${gate.runId}/steps/stp_nope/respond`, { decision: "approve" })).status, 404);
    const rejected = await (await h.postTo(`/api/runs/${gate.runId}/steps/${gate.stepId}/respond`, { decision: "reject" })).json();
    assert.equal(rejected.decision, "rejected");
    assert.equal(rejected.run.state, "failed");
    assert.equal(rejected.run.steps[0].attempts[0].reasonCode, "USER_REJECTED");
    assert.equal(await gate.waiting, "rejected");
  });

  it("canceling the run while it waits cancels the step and wakes the continuation", async () => {
    const gate = waitingRun("cancel");
    const res = await (await h.postTo(`/api/runs/${gate.runId}/cancel`, {})).json();
    assert.equal(res.run.state, "canceled");
    assert.equal(await gate.waiting, "canceled");
  });
});
