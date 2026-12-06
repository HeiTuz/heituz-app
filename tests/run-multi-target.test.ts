import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { RunSubmissionSchema } from "../shared/run/schema.ts";

/**
 * Several targets in one upstream run: A feeds B and C (the two images a video node takes). The shared ancestor A is one
 * step, both targets are steps, and a single-target plan is what it was before.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

const NODE = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024" };
const edge = (id: string, source: string, target: string) => ({ id, source, target, data: { toPort: "source", toIndex: 0, sourceHandle: "source-right", targetHandle: "target-left" } });

async function forkedSession() {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session("A", { ...NODE, prompt: "a harbour" });
  const { sessions } = fx.modules;
  const session = sessions.getSession(sess.sessionId)!;
  const saved = sessions.saveGraph(sess.sessionId, { expectedVersion: session.graphVersion,
    nodes: [
      ...session.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: node.data })),
      { id: "B", x: 240, y: 0, data: { ...NODE, prompt: "the harbour at night", status: "empty" } },
      { id: "C", x: 240, y: 200, data: { ...NODE, prompt: "the harbour in fog", status: "empty" } },
    ],
    edges: [edge("eAB", "A", "B"), edge("eAC", "A", "C")] }) as { graphVersion: number };
  return { fx, sessionId: sess.sessionId, graphVersion: saved.graphVersion };
}

test("two targets share their ancestor: A is planned once, B and C are both targets", async () => {
  const { fx, sessionId, graphVersion } = await forkedSession();
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId, graphVersion, targets: ["C", "B"], mode: "upstream", requestId: "multi-1", dryRun: true, settings: { quality: "low" } } });
  if (planned.ok === false) return assert.fail(JSON.stringify(planned.rejection.body));
  const { plan, steps } = planned.planned;
  assert.deepEqual(plan.targets, ["C", "B"]);
  assert.deepEqual(steps.map((step) => step.nodeId).sort(), ["A", "B", "C"]);
  assert.ok(steps.every((step) => step.planStep.disposition === "run"));
  assert.equal(steps.find((step) => step.nodeId === "C")!.planStep.jobRequestId, "multi-1", "the primary target keeps the submission's job id");
  assert.match(steps.find((step) => step.nodeId === "B")!.planStep.jobRequestId, /^multi-1\.\d+$/);
  assert.equal(steps.find((step) => step.nodeId === "B")!.planStep.reuse.policy, "never", "every target follows the target reuse policy");
  assert.equal(steps.find((step) => step.nodeId === "A")!.planStep.reuse.policy, "if-same-input");
});

test("a target that feeds another target stays a target, and one target plans as before", async () => {
  const { fx, sessionId, graphVersion } = await forkedSession();
  const both = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId, graphVersion, targets: ["B", "A"], mode: "upstream", requestId: "multi-2", dryRun: true } });
  if (both.ok === false) return assert.fail(JSON.stringify(both.rejection.body));
  assert.deepEqual(both.planned.steps.map((step) => step.nodeId), ["A", "B"]);
  assert.equal(both.planned.steps[0]!.planStep.reuse.policy, "never");
  const one = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId, graphVersion, targets: ["B"], mode: "upstream", requestId: "multi-3", dryRun: true } });
  if (one.ok === false) return assert.fail(JSON.stringify(one.rejection.body));
  assert.deepEqual(one.planned.plan.targets, ["B"]);
  assert.deepEqual(one.planned.steps.map((step) => step.nodeId), ["A", "B"]);
  assert.equal(one.planned.steps[0]!.planStep.reuse.policy, "if-same-input");
});

test("the submission takes several targets only in upstream mode, each once and without count", () => {
  const base = { sessionId: "s", graphVersion: 1, requestId: "r" };
  assert.ok(RunSubmissionSchema.safeParse({ ...base, targets: ["a", "b"], mode: "upstream" }).success);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: ["a", "b"], mode: "node" }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: ["a", "b"], mode: "dirty" }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: ["a", "a"], mode: "upstream" }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: ["a", "b"], mode: "upstream", count: 1 }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: [], mode: "upstream" }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ ...base, targets: Array.from({ length: 9 }, (_, i) => `n${i}`), mode: "upstream" }).success, false);
});
