import assert from "node:assert/strict";
import test from "node:test";
import { digestReferenceCount, templateHoldsOf, templateRunsToFollow } from "../ui/src/lib/templateHolds.ts";
import type { RunView } from "../shared/run/view.ts";

/**
 * The create form's requests in doubt, read from the ledger's runs (the server's hold list only knows the classic screens'
 * requests). A form run is a template run; its image step is the one that can have been billed.
 */

type Json = Record<string, unknown>;
const attempt = (id: string, over: Json = {}): Json => ({
  attemptId: id, number: 1, state: "unknown", supersedes: null, provider: "oauth", model: "gpt-6-luna", renderer: null, providerTaskId: null, stage: "settled",
  reasonCode: "NETWORK_FAILED", reason: null, requestHash: "h", reconcilable: true, result: null, resultText: null, results: [], createdAt: 1_000, submittedAt: 1_001, finishedAt: null, ...over,
});
const step = (nodeId: string, state: string, attempts: Json[], over: Json = {}): Json => ({
  stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType: nodeId === "image" ? "image.generate" : "mpw.enhance", requestId: `req-${nodeId}`, disposition: "run", dependsOn: [],
  estimate: null, reasonCode: null, reason: null, state, inputHash: "i", reuse: { policy: "if-same-input", candidate: null, applied: false }, resultText: null,
  reusedFromAttemptId: null, clientSnapshot: null, attempts, ...over,
});
const run = (id: string, state: string, steps: Json[], over: Json = {}): RunView => ({
  schema: "imggen2.run/1", runId: `run_${id}`, requestId: `form_${id}`, sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null, state,
  createdAt: 1_000, updatedAt: 1_000, finishedAt: null, planHash: "p", provenance: { workflowHash: "wf-1", template: { id: "basic-image", version: 1 }, bindings: { prompt: "a harbour at dusk", provider: "oauth" } },
  summary: null, unchanged: [], spendCap: null, steps, ...over,
}) as unknown as RunView;

test("a template run whose image step is unknown is a hold with the run's own words: prompt, lane, attempt, and where to look again", () => {
  const holds = templateHoldsOf([run("a", "unknown", [step("mpw", "succeeded", [attempt("att_m", { state: "succeeded" })]), step("image", "unknown", [attempt("att_1")], { requestId: "form_a" })])]);
  assert.equal(holds.length, 1);
  const { hold, anewRunning, context } = holds[0]!;
  assert.equal(hold.attemptId, "att_1");
  assert.equal(hold.requestId, "form_a", "check again is asked with the image step's job id");
  assert.equal(hold.state, "unknown");
  assert.equal(hold.reconcilable, true);
  assert.equal(hold.prompt, "a harbour at dusk");
  assert.equal(hold.provider, "oauth");
  assert.equal(hold.surface, null);
  assert.equal(anewRunning, false);
  assert.deepEqual(context.template, { id: "basic-image", version: 1 });
  assert.equal(context.bindings?.prompt, "a harbour at dusk");
});

test("an accepted task parked for a lookup is a hold too (checking), but work that is merely moving, finished or failed is not", () => {
  const parked = run("p", "running", [step("image", "accepted", [attempt("att_p", { state: "accepted", stage: "resume-pending" })])]);
  const moving = run("m", "running", [step("image", "submitting", [attempt("att_m", { state: "submitting", stage: "sent" })])]);
  const done = run("d", "succeeded", [step("image", "succeeded", [attempt("att_d", { state: "succeeded" })])]);
  const failed = run("f", "failed", [step("image", "failed", [attempt("att_f", { state: "failed" })])]);
  assert.deepEqual(templateHoldsOf([parked, moving, done, failed]).map((entry) => entry.hold.attemptId), ["att_p"]);
});

test("only template runs count: a classic run in the list is the classic hold list's business", () => {
  const classic = run("c", "unknown", [step("image", "unknown", [attempt("att_c")])], { source: "direct", surface: "generate" });
  assert.deepEqual(templateHoldsOf([classic]), []);
});

test("a later attempt of the chain that produced the result ends the hold; one still working marks it as under replacement", () => {
  const old = run("old", "unknown", [step("image", "unknown", [attempt("att_old")])]);
  const settled = run("new", "succeeded", [step("image", "succeeded", [attempt("att_new", { state: "succeeded", supersedes: "att_old" })])]);
  assert.deepEqual(templateHoldsOf([old, settled]), []);
  const working = run("work", "running", [step("image", "submitting", [attempt("att_work", { state: "submitting", supersedes: "att_old", stage: "sent" })])]);
  const [only] = templateHoldsOf([old, working]);
  assert.equal(only!.hold.attemptId, "att_old");
  assert.equal(only!.anewRunning, true);
  const failed = run("bad", "failed", [step("image", "failed", [attempt("att_bad", { state: "failed", supersedes: "att_old" })])]);
  assert.equal(templateHoldsOf([old, failed])[0]!.anewRunning, false, "a replacement that definitely failed leaves the earlier one to decide over again");
});

test("an upload is a digest in the run's record, so a request that carried one cannot be sent again from it", () => {
  assert.equal(digestReferenceCount({ references: [{ sha256: "a".repeat(64), bytes: 3 }, { result: "b".repeat(64) }, { sha256: "c".repeat(64), bytes: 4 }] }), 2);
  assert.equal(digestReferenceCount({ prompt: "x" }), 0);
  assert.equal(digestReferenceCount(null), 0);
});

test("a window follows the template runs still going that it did not start", () => {
  const going = run("g", "running", [step("image", "submitting", [attempt("att_g", { state: "submitting" })])]);
  const mine = run("mine", "running", [step("image", "submitting", [attempt("att_mine", { state: "submitting" })])]);
  const graph = run("gr", "running", [step("image", "submitting", [])], { source: "graph" });
  assert.deepEqual(templateRunsToFollow([going, mine, graph], new Set(["form_mine"])).map((entry) => entry.requestId), ["form_g"]);
});
