import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { commitPlannedRun, planRun } from "../lib/engine/runPlanner.ts";
import { specsOf, startPlannedRun } from "../lib/engine/multiRun.ts";
import { listAttempts, getRun } from "../lib/engine/ledger.ts";
import { buildTemplateFile, parseTemplateFile } from "../lib/nodeTemplateFile.ts";
import type { StepRunner } from "../lib/engine/runExecutor.ts";

/** One image node with n: n independent single-image steps in the ledger; nothing is sent as one n-image call. */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

async function plan(n: unknown, requestId: string) {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session("grok", { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", ...(n === undefined ? {} : { n }) });
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["grok"], mode: "node", requestId, settings: { quality: "low" } } });
  return { fx, sess, planned };
}

test("n=8 plans eight independent steps with one wish, eight distinct results and an eight-image estimate", async () => {
  const { planned } = await plan(8, "req-n8");
  if (planned.ok === false) return assert.fail("not planned");
  const { plan: runPlan, steps } = planned.planned;
  assert.equal(steps.length, 8);
  assert.equal(runPlan.summary.run, 8);
  assert.equal(runPlan.summary.estimate.byUnit.images, 8);
  assert.equal(new Set(steps.map((step) => step.planStep.outputNodeId)).size, 8);
  assert.equal(new Set(steps.map((step) => step.planStep.jobRequestId)).size, 8);
  assert.equal(new Set(steps.map((step) => step.planStep.inputHash)).size, 1, "the same wish");
  assert.deepEqual(steps.map((step) => step.planStep.ordinal), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(steps[0]!.planStep.jobRequestId, "req-n8");
});

test("without n the node stays one step; a bad n is refused before anything is stored", async () => {
  const single = await plan(undefined, "req-n1");
  assert.equal(single.planned.ok && single.planned.planned.steps.length, 1);
  for (const bad of [0, 1.5, "8", 25]) {
    const refused = await plan(bad, "req-bad-" + String(bad));
    assert.equal(refused.planned.ok, false, String(bad));
    if (refused.planned.ok === false) assert.equal((refused.planned.rejection.body.error as { code: string }).code, "NODE_COUNT_INVALID");
  }
});

async function runAll(behavior: "success" | "reject" | "receipt-lost", badOrdinal: number, stopOnFailure = false) {
  const { fx, sess, planned } = await plan(8, "req-run-" + behavior);
  if (planned.ok === false) throw new Error("not planned");
  const outcome = commitPlannedRun(fx.core, planned.planned, undefined, sess.sessionId);
  assert.equal(outcome.kind, "created");
  if (outcome.kind !== "created") throw new Error("not created");
  const ordinals = new Map(specsOf(planned.planned).map((spec) => [spec.attemptId, spec.ordinal]));
  const runner: StepRunner = { async run(spec) {
    const bad = spec.ordinal === badOrdinal && behavior !== "success";
    fx.fake.behavior = bad ? (behavior === "reject" ? { kind: "reject", status: 400, code: "PROVIDER_REJECTED" } : { kind: "receipt-lost" }) : { kind: "success" };
    await fx.core.drive({ attemptId: spec.attemptId, driver: fx.fake.driver("a quiet harbour"), signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  } };
  const executor = startPlannedRun({ ctx: fx.ctx, core: fx.core, run: outcome.run, planned: planned.planned, runner, stopOnFailure, hooks: { onStepNotSubmitted() {}, abortJob() {} } });
  await executor.done;
  const attempts = new Map(listAttempts(fx.core.db, { runId: outcome.run.id }).map((attempt) => [ordinals.get(attempt.id)!, attempt] as const));
  return { fx, run: getRun(fx.core.db, outcome.run.id)!, attempts, files: (await readdir(fx.generatedDir)).filter((name) => name.endsWith(".png")) };
}

test("eight succeed: eight provider calls and eight stored results", async () => {
  const { fx, attempts, files } = await runAll("success", -1);
  assert.equal(fx.fake.calls.length, 8);
  assert.equal([...attempts.values()].filter((attempt) => attempt.status === "succeeded").length, 8);
  assert.equal(files.length, 8);
});

test("one definite failure keeps the other seven results and is never sent again", async () => {
  const { fx, attempts, files } = await runAll("reject", 2);
  assert.equal(fx.fake.calls.length, 8, "each image is sent exactly once");
  assert.equal(attempts.get(2)!.status, "failed");
  assert.equal([...attempts.values()].filter((attempt) => attempt.status === "succeeded").length, 7);
  assert.equal(files.length, 7);
});

test("a live-check batch stops sending as soon as one image definitively fails", async () => {
  const { fx, attempts, files } = await runAll("reject", 2, true);
  assert.equal(fx.fake.calls.length, 3);
  assert.equal(attempts.get(2)!.status, "failed");
  assert.equal(files.length, 2);
  assert.equal([...attempts.values()].filter(attempt => attempt.status === "canceled").length, 5);
});

test("a lost receipt on the account lane stays unknown and is never resent, while the other images of the batch go on", async () => {
  const { fx, run, attempts, files } = await runAll("receipt-lost", 2);
  assert.equal(attempts.get(2)!.billing, "subscription");
  assert.equal(attempts.get(2)!.status, "unknown");
  assert.equal(fx.fake.calls.length, 8, "each image is sent once: one doubt on the user's own account does not stop its siblings");
  assert.equal(files.length, 7);
  assert.notEqual(run.status, "succeeded");
});


test("n survives the template file: export, then import", () => {
  const graph = { nodes: [{ id: "grok", type: "imageNode", position: { x: 0, y: 0 }, data: { kind: "generator", provider: "grok", model: "grok-imagine-image-2.0", n: 8, status: "idle" } }], edges: [] };
  const record = { id: "t1", name: "n8", description: "", source: "user" as const, graph, tags: [], version: 1 as const, createdAt: 1, updatedAt: 1 };
  const file = buildTemplateFile(record);
  assert.equal((file.graph.nodes[0]!.data as { n?: number }).n, 8);
  const parsed = parseTemplateFile(JSON.parse(JSON.stringify(file)));
  assert.equal((parsed.graph.nodes[0]!.data as { n?: number }).n, 8);
});

test("a node id with # is still held by its unknown attempt", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session("odd#1", { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024" });
  const submission = (requestId: string) => ({ sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["odd#1"], mode: "node" as const, requestId, settings: { quality: "low" as const } });
  const first = await planRun({ ctx: fx.ctx, core: fx.core, submission: submission("req-odd-1") });
  if (first.ok === false) return assert.fail("not planned");
  const created = commitPlannedRun(fx.core, first.planned, undefined, sess.sessionId);
  if (created.kind !== "created") return assert.fail("not created");
  fx.fake.behavior = { kind: "receipt-lost" };
  const spec = specsOf(first.planned)[0]!;
  await fx.core.drive({ attemptId: spec.attemptId, driver: fx.fake.driver("a quiet harbour"), signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  assert.equal(listAttempts(fx.core.db, { runId: created.run.id })[0]!.status, "unknown");
  const second = await planRun({ ctx: fx.ctx, core: fx.core, submission: submission("req-odd-2") });
  if (second.ok === false) return assert.fail("not planned");
  assert.equal(commitPlannedRun(fx.core, second.planned, undefined, sess.sessionId).kind, "uncertain", "the hold is not skipped");
  assert.equal(fx.fake.calls.length, 1);
});

