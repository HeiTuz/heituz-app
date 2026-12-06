import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { checkRunGraph } from "../lib/engine/graphCheck.ts";

/**
 * A reference wired into the `refs` socket of a prompt writer is what the writer is shown: it reaches the writer's inputs and
 * hash and makes the generator that made it a dependency. The generator's own references stay the generator's.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

const IMAGE = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" };
const edge = (id: string, source: string, target: string, toPort: string, toIndex: number, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, data: { toPort, toIndex, sourceHandle, targetHandle } });

async function planGraph(explicit: boolean, requestId: string) {
  const fx = await engineFixture();
  fixtures.push(fx);
  const created = fx.modules.sessions.createSession({ title: "explicit mpw ref" });
  const saved = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [
      { id: "T", type: "textNode", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk" } },
      { id: "M", type: "mpwNode", x: 120, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
      { id: "G", x: 240, y: 0, data: { ...IMAGE, prompt: "" } },
      { id: "R", x: 0, y: 200, data: { ...IMAGE, prompt: "a red lantern" } },
      { id: "X", x: 0, y: 400, data: { ...IMAGE, prompt: "a blue boat" } },
    ],
    edges: [
      edge("e1", "T", "M", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e2", "M", "G", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e3", "X", "G", "refs", 0, "image-out", "refs-in"),
      ...(explicit ? [edge("e4", "R", "M", "refs", 0, "image-out", "refs-in")] : []),
    ] }) as { graphVersion: number };
  const submission = { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["G"], mode: "upstream" as const, requestId, settings: { quality: "low" } };
  const checked = checkRunGraph(fx.ctx, submission);
  assert.equal(checked.ok, true, "the graph with a refs socket on the writer is a valid workflow");
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission });
  if (planned.ok === false) return assert.fail(JSON.stringify(planned.rejection.body));
  return planned.planned.plan.steps;
}

const refSources = (step: { inputs: ReadonlyArray<{ port: string; fromNode: string | null }> }) =>
  step.inputs.filter((input) => input.port === "refs").map((input) => input.fromNode);

test("a reference wired into the writer is what the writer is shown, and the generator's other reference is not added", async () => {
  const steps = await planGraph(true, "mpw-ref-1");
  const writer = steps.find((step) => step.nodeId === "M")!;
  const generator = steps.find((step) => step.nodeId === "G")!;
  assert.deepEqual(refSources(writer), ["R"], "only the wired reference reaches the writer");
  assert.deepEqual(refSources(generator), ["X"], "the generator keeps its own reference");
  const idOf = (nodeId: string) => steps.find((step) => step.nodeId === nodeId)!.stepId;
  assert.ok(writer.dependsOn.includes(idOf("R")), "the writer waits for the image it is shown");
  assert.ok(!writer.dependsOn.includes(idOf("X")), "and not for the generator's reference");
  assert.ok(generator.dependsOn.includes(idOf("M")) && generator.dependsOn.includes(idOf("X")));
  assert.ok(steps.findIndex((step) => step.nodeId === "R") < steps.findIndex((step) => step.nodeId === "M"), "R is made before the writer runs");
});

test("without a wired reference the writer is shown the generator's references, and the two plans hash differently", async () => {
  const fallback = await planGraph(false, "mpw-ref-2");
  const explicit = await planGraph(true, "mpw-ref-3");
  assert.deepEqual(refSources(fallback.find((step) => step.nodeId === "M")!), ["X"], "the existing behavior is kept");
  assert.notEqual(fallback.find((step) => step.nodeId === "M")!.inputHash, explicit.find((step) => step.nodeId === "M")!.inputHash);
});

