import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { commitPlannedRun, planRun } from "../lib/engine/runPlanner.ts";
import { startPlannedRun } from "../lib/engine/multiRun.ts";
import { findSucceededByInputHash, listAttempts } from "../lib/engine/ledger.ts";
import type { StepRunner } from "../lib/engine/runExecutor.ts";

/**
 * A node that made two images shows one of them. A run that reaches it from below takes the image on display, not the newest
 * one with the same input, and the node below reads that image as its parent.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

const PROMPT = "a quiet harbour";
const NODE_A = { prompt: PROMPT, provider: "oauth", model: "gpt-6-luna", size: "1024x1024" };

test("upstream reuse takes the result the node shows, and the node below reads it as its parent", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session("A", { ...NODE_A, n: 2 });

  const first = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["A"], mode: "node", requestId: "batch-1", settings: { quality: "low" } } });
  if (first.ok === false) return assert.fail("the n=2 run was not planned");
  assert.equal(first.planned.steps.length, 2);
  const outcome = commitPlannedRun(fx.core, first.planned, undefined, sess.sessionId);
  if (outcome.kind !== "created") return assert.fail("the n=2 run was not created");
  const runner: StepRunner = { async run(spec) {
    fx.fake.behavior = { kind: "success" };
    await fx.core.drive({ attemptId: spec.attemptId, driver: fx.fake.driver(PROMPT), signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  } };
  await startPlannedRun({ ctx: fx.ctx, core: fx.core, run: outcome.run, planned: first.planned, runner, hooks: { onStepNotSubmitted() {}, abortJob() {} } }).done;

  const succeeded = listAttempts(fx.core.db, { runId: outcome.run.id }).filter((attempt) => attempt.status === "succeeded");
  assert.equal(succeeded.length, 2, "both images of the batch were made");
  const inputHash = succeeded[0]!.inputHash;
  assert.equal(succeeded[1]!.inputHash, inputHash, "the two images share one wish");
  const newest = findSucceededByInputHash(fx.core.db, inputHash)!;
  const shown = succeeded.find((attempt) => attempt.id !== newest.id)!;
  assert.notEqual(shown.outputNodeId, newest.outputNodeId, "the image on display is not the newest one of that input");

  // The app saves the shown image as the node's current result; n goes back to one; a node B is added below A.
  const { sessions } = fx.modules;
  const session = sessions.getSession(sess.sessionId)!;
  const saved = sessions.saveGraph(sess.sessionId, { expectedVersion: session.graphVersion,
    nodes: [
      ...session.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: { ...node.data, n: 1, serverNodeId: shown.outputNodeId, imageUrl: `/generated/${shown.resultFilename}`, status: "ready" } })),
      { id: "B", x: 240, y: 0, data: { ...NODE_A, prompt: "the same harbour at night", status: "empty" } },
    ],
    edges: [{ id: "eAB", source: "A", target: "B", data: { toPort: "source", toIndex: 0, sourceHandle: "source-right", targetHandle: "target-left" } }] }) as { graphVersion: number };

  const second = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: sess.sessionId, graphVersion: saved.graphVersion, targets: ["B"], mode: "upstream", requestId: "batch-2", settings: { quality: "low" } } });
  if (second.ok === false) return assert.fail(JSON.stringify(second.rejection.body));
  const [stepA, stepB] = second.planned.steps;
  assert.deepEqual([stepA!.nodeId, stepB!.nodeId], ["A", "B"]);
  assert.equal(stepA!.planStep.disposition, "reuse", "A is not generated again");
  assert.equal(stepA!.planStep.reuse.candidate?.resultNodeId, shown.outputNodeId, "A takes the image on display");
  assert.equal(stepA!.planStep.reuse.candidate?.attemptId, shown.id);
  assert.equal(stepB!.planStep.disposition, "run");
  assert.equal(stepB!.image?.body.parentNodeId, shown.outputNodeId, "B edits the first image, not the newest one");
  assert.notEqual(stepB!.image?.body.parentNodeId, newest.outputNodeId);
});

