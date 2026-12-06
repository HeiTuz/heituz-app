import assert from "node:assert/strict";
import { after, test } from "node:test";
import { canonicalJson, type PinnedLane } from "../shared/index.ts";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { buildRunPlan, computeInputHash, hashStep, nodeStepParams, nodeStepInputs } from "../lib/engine/plan.ts";
import { checkRunGraph } from "../lib/engine/graphCheck.ts";
import { hashCanonical } from "../lib/engine/hash.ts";
import type { PreparedNodeStep } from "../lib/engine/nodeStepPrepare.ts";

const lane: PinnedLane = { provider: "oauth", model: "gpt-6-luna", renderer: "gpt-image-2", billing: "subscription", supportsReconcile: false, supportsCancel: false };
const png = (text: string) => Buffer.from(text).toString("base64");

/** The fields the hashes read; everything else of a prepared step is irrelevant to them. */
function step(overrides: Partial<PreparedNodeStep> = {}): PreparedNodeStep {
  return {
    requestId: "req-1", sessionId: "s1", clientNodeId: "n1", parentNodeId: null, extraParentNodeIds: [], provider: "oauth",
    model: "gpt-6-luna", imageToolModel: undefined, reasoningEffort: "low", size: "1024x1024", quality: "low", format: "png",
    moderation: "low", webSearchEnabled: false, promptMode: "direct", contextMode: "parent-plus-refs", searchMode: "off",
    prompt: "a quiet harbour", generationPrompt: "a quiet harbour", qualityWarnings: [], elementIds: [], elementRevisions: null,
    parentB64: null, operation: "generate", references: [], reportedReferenceCount: 0, inputImageCount: 0,
    referenceMismatchCount: 0, referenceDetectedMimes: "", referenceDeclaredMimes: "",
    referencePayload: { refsCount: 0, referenceBytes: 0, referenceB64Chars: 0 }, nai: {}, kieRecovery: undefined,
    ...overrides,
  } as PreparedNodeStep;
}

const hash = (prepared: PreparedNodeStep) => hashStep(prepared, "n1", null).inputHash;

test("the input hash ignores request ids and key order but nothing that changes the result", () => {
  const base = hash(step());
  assert.equal(base.length, 64);
  assert.equal(hash(step({ requestId: "another-request", sessionId: "other-session", clientNodeId: "other-node" })), base);
  assert.equal(hash(step({ elementRevisions: { a: 1 } })), base, "revision stamps are metadata, the images they resolve to are hashed");
  assert.notEqual(hash(step({ prompt: "a loud harbour", generationPrompt: "a loud harbour" })), base);
  assert.notEqual(hash(step({ model: "gpt-6-sol" })), base);
  assert.notEqual(hash(step({ size: "1536x1024" })), base);
  assert.notEqual(hash(step({ quality: "high" })), base);
  assert.notEqual(hash(step({ provider: "api" })), base);
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("an upstream image changes the hash by its bytes, and its port and position count", () => {
  const imageA = { b64: png("image-a") }, imageB = { b64: png("image-b") };
  const withRefs = (...refs: Array<{ b64: string }>) => step({ references: refs as never, reportedReferenceCount: refs.length });
  const base = hash(withRefs(imageA));
  assert.notEqual(hash(withRefs(imageB)), base, "other bytes");
  assert.notEqual(hash(withRefs(imageA, imageB)), hash(withRefs(imageB, imageA)), "the order of references is part of the input");
  assert.notEqual(hash(step({ parentB64: png("image-a"), operation: "edit" })), base, "the same image as the edit source is a different input than as a reference");
  const asSource = nodeStepInputs(step({ parentB64: png("image-a"), operation: "edit" }), "n1");
  assert.deepEqual(asSource.filter((input) => input.type === "image").map(({ port, index }) => ({ port, index })), [{ port: "source", index: 0 }]);
  const asRef = nodeStepInputs(withRefs(imageA, imageB), "n1");
  assert.deepEqual(asRef.filter((input) => input.type === "image").map(({ port, index }) => ({ port, index })), [{ port: "refs", index: 0 }, { port: "refs", index: 1 }]);
});

test("the hash is H(node type, typeVersion, params, upstream hashes, toPort/toIndex)", () => {
  const prepared = step({ references: [{ b64: png("x") }] as never });
  const params = nodeStepParams(prepared);
  const inputs = nodeStepInputs(prepared, "n1");
  const base = computeInputHash(params, inputs);
  const bound = inputs.map(({ port, index, type, sha256 }) => ({ port, index, type, sha256 }));
  assert.equal(base, hashCanonical({ nodeType: "image.generate", typeVersion: 1, params, inputs: bound }), "the documented formula");
  assert.notEqual(base, hashCanonical({ nodeType: "image.generate", typeVersion: 2, params, inputs: bound }), "a new node version is another input");
  assert.notEqual(base, hashCanonical({ nodeType: "mpw.enhance", typeVersion: 1, params, inputs: bound }));
  const moved = inputs.map((input) => (input.port === "refs" ? { ...input, index: 1 } : input));
  assert.notEqual(computeInputHash(params, moved), base);
  const renamed = inputs.map((input) => (input.port === "refs" ? { ...input, port: "source" } : input));
  assert.notEqual(computeInputHash(params, renamed), base);
  const provenance = inputs.map((input) => ({ ...input, fromNode: "somewhere" }));
  assert.equal(computeInputHash(params, provenance), base, "where an input came from is recorded in the plan but is not part of what is generated");
});

test("the plan is a pure function of the request: the same request gives the same fingerprint and hashes", () => {
  const input = { source: "graph" as const, sessionId: "s1", graphVersion: 3, mode: "node" as const, targets: ["n1"], spendCap: null, nodeId: "n1",
    lane, reuse: "never" as const, candidate: null, workflow: null, jobRequestId: "job", outputNodeId: "n_out",
    estimate: { unit: "images" as const, amount: 1, source: "subscription-image-count" } };
  const a = buildRunPlan({ ...input, step: step({ requestId: "r-a" }) });
  const b = buildRunPlan({ ...input, step: step({ requestId: "r-b" }) });
  assert.equal(a.fingerprint, b.fingerprint, "ids do not enter the fingerprint");
  assert.equal(a.inputHash, b.inputHash);
  assert.equal(a.requestHash, b.requestHash);
  assert.notEqual(a.stepId, b.stepId);
  const c = buildRunPlan({ ...input, graphVersion: 4, step: step() });
  assert.notEqual(c.fingerprint, a.fingerprint, "another graph version is another request");
  const d = buildRunPlan({ ...input, reuse: "if-same-input", step: step() });
  assert.notEqual(d.fingerprint, a.fingerprint, "the reuse policy is part of the request");
  assert.equal(a.plan.schema, "imggen2.run-plan/3");
  assert.equal(a.plan.steps[0]!.lane.billing, "subscription");
  assert.equal(a.plan.steps[0]!.nodeType, "image.generate");
  assert.equal(a.plan.steps[0]!.typeVersion, 1);
});

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

test("graph check: a missing session, a stale version, a rule-breaking graph and a bad target are explicit errors", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const { sessions } = fx.modules;
  const ok = fx.session();
  assert.equal(checkRunGraph(fx.ctx, { sessionId: ok.sessionId, graphVersion: ok.graphVersion, targets: ["n1"] }).ok, true);

  const missing = checkRunGraph(fx.ctx, { sessionId: "s_nope", graphVersion: 0, targets: ["n1"] });
  assert.equal(missing.ok === false && missing.error.code, "SESSION_NOT_FOUND");
  assert.equal(missing.ok === false && missing.error.status, 404);

  const stale = checkRunGraph(fx.ctx, { sessionId: ok.sessionId, graphVersion: ok.graphVersion - 1, targets: ["n1"] });
  assert.equal(stale.ok === false && stale.error.code, "GRAPH_VERSION_MISMATCH");
  assert.deepEqual(stale.ok === false && stale.error.details, { expectedVersion: ok.graphVersion - 1, currentVersion: ok.graphVersion });

  const wrongTarget = checkRunGraph(fx.ctx, { sessionId: ok.sessionId, graphVersion: ok.graphVersion, targets: ["missing-node"] });
  assert.equal(wrongTarget.ok === false && wrongTarget.error.code, "RUN_TARGET_INVALID");

  // An older session: two text nodes feed the single prompt port of one image node.
  const session = sessions.createSession({ title: "legacy" });
  const saved = sessions.saveGraph(session.id, { expectedVersion: 0,
    nodes: [
      { id: "t1", x: 0, y: 0, data: { nodeType: "text-input", prompt: "one" } },
      { id: "t2", x: 0, y: 100, data: { nodeType: "text-input", prompt: "two" } },
      { id: "img", x: 300, y: 0, data: { prompt: "", status: "empty" } },
    ],
    edges: [
      { id: "e1", source: "t1", target: "img", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
      { id: "e2", source: "t2", target: "img", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
    ] }) as { graphVersion: number };
  const broken = checkRunGraph(fx.ctx, { sessionId: session.id, graphVersion: saved.graphVersion, targets: ["img"] });
  assert.equal(broken.ok === false && broken.error.status, 422);
  assert.equal(broken.ok === false && broken.error.code, "WORKFLOW_INVALID");
  const issues = (broken.ok === false && broken.error.details?.issues) as Array<{ code: string; node?: string }>;
  assert.ok(issues.some((issue) => issue.code === "PORT_MULTIPLE_EDGES" && issue.node === "img"), JSON.stringify(issues));

  // The same refusal reaches the caller of submitNodeRun, before anything is prepared or stored.
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "req-broken", body: { prompt: "p" },
    graph: { sessionId: session.id, graphVersion: saved.graphVersion, targets: ["img"], mode: "node" } });
  assert.equal(outcome.kind, "rejected");
  assert.equal(fx.modules.ledger.listRuns(fx.core.db).length, 0);
});
