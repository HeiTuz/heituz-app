import assert from "node:assert/strict";
import { after, beforeEach, it } from "node:test";
import { routeFixture, probe, dispose } from "./_runAccountReadinessFixture.ts";
import { canvasGraphToWorkflow } from "../shared/index.ts";
import { dependencyOrder, imageAncestors, imageParents } from "../lib/engine/runGraph.ts";
import { promptWriterRefParents } from "../lib/engine/mpwRefEdges.ts";

// Images wired into the `refs` of a prompt writer are made before the image the writer feeds, but only while the writer is on:
// a switched-off writer passes its text on and looks at nothing, so what it was shown is no part of the run.

const sessions = await import("../lib/sessionStore.js");

after(dispose);
beforeEach(() => { probe.calls = 0; probe.starts = 0; probe.live = { status: "ready" }; });

const image = (prompt: string) => ({ prompt, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" });
const canvasNode = (id: string, data: Record<string, unknown>) => ({ id, x: 0, y: 0, data });
const canvasEdge = (id: string, source: string, target: string, targetHandle: string) => ({ id, source, target, data: { targetHandle } });
const writerData = (extra: Record<string, unknown>) => ({ nodeType: "mpw", mpwEngine: "codex", mpwModel: "fixture-writer", ...extra });

/** ref (image) -> writer.refs; text -> writer -> gen. A second writer sits in front of the first when `lead` is given. */
function nodesAndEdges(writer: Record<string, unknown>, lead?: Record<string, unknown>) {
  const nodes = [
    canvasNode("ref", image("a reference")), canvasNode("gen", image("")),
    canvasNode("text", { nodeType: "text-input", prompt: "a quiet harbour" }), canvasNode("writer", writerData(writer)),
  ];
  const edges = [canvasEdge("ref-writer", "ref", "writer", "refs-in"), canvasEdge("writer-gen", "writer", "gen", "prompt-in")];
  if (lead) {
    nodes.push(canvasNode("lead", writerData(lead)), canvasNode("lead-ref", image("a lead reference")));
    edges.push(canvasEdge("text-lead", "text", "lead", "prompt-in"), canvasEdge("lead-writer", "lead", "writer", "prompt-in"),
      canvasEdge("lead-ref-lead", "lead-ref", "lead", "refs-in"));
  } else {
    edges.push(canvasEdge("text-writer", "text", "writer", "prompt-in"));
  }
  return { nodes, edges };
}

const OFF = { mpwEnabled: false };
/**
 * `planHash` of the upstream dry run of the graph in `nodesAndEdges({})`. The switch-off rule did not move it; the E bundle's MPW
 * target recognition did, once (the writer's step now names the image model it writes for; tests/mpw-plan-golden.test.ts).
 * GPT Image 2.6 exception (2026-11-05, user request): the OAuth render default moved from gpt-image-2 to gpt-image-2.6-sunburst, so the plans of OAuth image steps moved once; the step input hashes did not.
 * Reasoning exception (2026-11-07, user request): the subscription lane's reasoning default moved from medium to none
 *, so this plan, whose steps name no effort, moved once more.
 * MPW 4.1.4 exception (2026-11-22, user request): the writer step's hash names the MPW version, so the embedded MPW moving from 3.3.13 to 4.1.4 moved this plan once.
 */
const PLAN_HASH_WRITER_ON = "9df86a7fcedee378226e6b8cac119a06e2bdb5006aac69a61986fdcedbf8d193";
const PLAN_HASH_WRITER_ON_BEFORE_NONE_REASONING = "1fb6cdecd893008f75e18a250f6e1eaac9888022725ef1c6c52ca39082574e63";
const PLAN_HASH_WRITER_ON_BEFORE_TARGET = "7b18b9ed8e10adb891def6a3a0b27e04b8a82e72dd5a0335ca5c58f92f311091";
const workflowOf = (writer: Record<string, unknown>, lead?: Record<string, unknown>) => canvasGraphToWorkflow(nodesAndEdges(writer, lead));

it("a writer that is on makes the image wired into its refs a dependency of the image it writes for", () => {
  const workflow = workflowOf({});
  assert.deepEqual(promptWriterRefParents(workflow, "gen"), ["ref"]);
  assert.deepEqual(imageParents(workflow, "gen"), ["ref"]);
  assert.deepEqual(imageAncestors(workflow, "gen"), ["ref"]);
  assert.deepEqual(dependencyOrder(workflow, new Set(["gen", "ref"])), ["ref", "gen"]);
});

it("a writer that is switched off takes no dependency from its refs", () => {
  const workflow = workflowOf(OFF);
  assert.deepEqual(promptWriterRefParents(workflow, "gen"), []);
  assert.deepEqual(imageParents(workflow, "gen"), []);
  assert.deepEqual(imageAncestors(workflow, "gen"), []);
});

it("an authModelNode writer counts as on whatever mpwEnabled says, as the run selection does", () => {
  assert.deepEqual(imageParents(workflowOf({ ...OFF, authModelNode: true }), "gen"), ["ref"]);
});

it("the walk over the writers goes on past a switched-off one: an earlier writer that is on still counts", () => {
  const workflow = workflowOf(OFF, {});
  assert.deepEqual(imageParents(workflow, "gen"), ["lead-ref"]);
  assert.deepEqual(imageAncestors(workflow, "gen"), ["lead-ref"]);
  assert.deepEqual(imageParents(workflowOf({}, OFF), "gen"), ["ref"]);
});

async function dryRunSteps(writer: Record<string, unknown>) {
  const { nodes, edges } = nodesAndEdges(writer);
  const created = sessions.createSession({ title: "mpw refs" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes, edges });
  assert.ok("graphVersion" in saved);
  const result = await routeFixture().post({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["gen"], mode: "upstream", dryRun: true,
    requestId: `mpw-refs-${writer.mpwEnabled === false ? "off" : "on"}`, settings: { quality: "low", format: "png", moderation: "low" } });
  assert.equal(result.status, 200);
  return result.body;
}

it("an upstream run plans the referenced image only while the writer in front of the target is on", async () => {
  const on = await dryRunSteps({});
  const off = await dryRunSteps(OFF);
  const nodesOf = (body: Awaited<ReturnType<typeof dryRunSteps>>) => (body.steps ?? []).map((step) => (step as { nodeId?: string }).nodeId);
  assert.ok(nodesOf(on).includes("ref"), "the referenced image is part of the run while the writer is on");
  assert.deepEqual(nodesOf(off), ["gen"]);
  // The plan of a graph whose writer is on is pinned; only the target recognition moved it from the value it had before.
  assert.equal(on.planHash, PLAN_HASH_WRITER_ON);
  assert.notEqual(on.planHash, PLAN_HASH_WRITER_ON_BEFORE_TARGET);
  assert.notEqual(on.planHash, PLAN_HASH_WRITER_ON_BEFORE_NONE_REASONING);
});
