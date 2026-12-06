import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { checkRunGraph } from "../lib/engine/graphCheck.ts";
import { canvasGraphToWorkflow, isSplitThumbRef, validateWorkflow, workflowTypeOfCanvasNode } from "../shared/index.ts";
import { GRAPH_DATA_MAX_CHARS } from "../shared/graph/payload.ts";

/**
 * The split nodes (layers, segment) are app-only: the engine never plans them. The same graph is planned with and without them, and
 * with a finished result on them, and every plan must be the plan of the others - the hash of the plan, the steps, their hashes, their
 * estimates and their order. A split node as a run target is refused by the rule that refuses every non-generation node.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

type CanvasNode = { id: string; x: number; y: number; type?: string; data: Record<string, unknown> };
type CanvasEdge = { id: string; source: string; target: string; data: Record<string, unknown> };
type CanvasGraph = { nodes: CanvasNode[]; edges: CanvasEdge[] };

const GENERATION = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } as const;
const node = (id: string, type: string | undefined, data: Record<string, unknown>): CanvasNode => ({ id, x: 0, y: 0, ...(type === undefined ? {} : { type }), data });
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string): CanvasEdge => ({ id, source, target, data: { sourceHandle, targetHandle } });

/** Two generation nodes, the second editing the first. */
const BASE: CanvasGraph = {
  nodes: [
    node("up", "imageNode", { ...GENERATION, prompt: "a harbour at dusk" }),
    node("gen", "imageNode", { ...GENERATION, prompt: "the same harbour at dawn" }),
  ],
  edges: [edge("e1", "up", "gen", "image-out", "img1")],
};

/** The same two nodes with both split nodes reading the first one, a save node collecting the layers, and no result on any of them. */
const WITH_SPLIT: CanvasGraph = {
  nodes: [
    ...BASE.nodes,
    node("layers", "layersNode", { nodeType: "image-layers", layersPrompt: "split the boats", layersSize: "auto", maxImages: 6, textRecognition: false }),
    node("seg", "segmentNode", { nodeType: "image-segment" }),
    node("save", "imageSaveNode", { nodeType: "image-save" }),
  ],
  edges: [...BASE.edges, edge("e2", "up", "layers", "image-out", "source-in"), edge("e3", "up", "seg", "image-out", "source-in"), edge("e4", "layers", "save", "images-out", "images-in")],
};

/** The same, with results on the split nodes: a finished layer decomposition and a picked segment. */
const WITH_RESULTS: CanvasGraph = {
  nodes: [
    ...BASE.nodes,
    { ...WITH_SPLIT.nodes[2]!, data: { ...WITH_SPLIT.nodes[2]!.data, serverNodeId: "layer-base", imageUrl: "/generated/layer-base.png", split: {
      engine: "kie-layers", state: "ready", requestId: "layers-1", source: { filename: "up.png" }, pick: { filename: "layer-base.png" },
      items: [{ filename: "layer-base.png", url: "/generated/layer-base.png", role: "base", index: 0 }, { filename: "layer-1.png", url: "/generated/layer-1.png", role: "layer", index: 1 }],
    } } },
    { ...WITH_SPLIT.nodes[3]!, data: { ...WITH_SPLIT.nodes[3]!.data, split: { engine: "cloud-segment", state: "failed", requestId: null, source: null, items: [], pick: null } } },
    WITH_SPLIT.nodes[4]!,
  ],
  edges: WITH_SPLIT.edges,
};

async function saved(fx: EngineFixture, graph: CanvasGraph) {
  const created = fx.modules.sessions.createSession({ title: "split plan" });
  const result = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0, nodes: graph.nodes, edges: graph.edges }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: result.graphVersion };
}

async function plan(graph: CanvasGraph, requestId: string, targets: string[] = ["gen"]) {
  const fx = await engineFixture();
  fixtures.push(fx);
  const session = await saved(fx, graph);
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.sessionId, graphVersion: session.graphVersion, targets, mode: "upstream", requestId, settings: { quality: "low" } } });
  return { fx, session, planned };
}

/** The comparable content of a plan: what will be made, not the ids that name this submission. */
function content(planned: Awaited<ReturnType<typeof plan>>["planned"]) {
  if (planned.ok === false) throw new Error(JSON.stringify(planned.rejection.body));
  const { plan: runPlan } = planned.planned;
  const ordinalOf = new Map(runPlan.steps.map((step) => [step.stepId, step.ordinal] as const));
  return {
    planHash: runPlan.planHash,
    summary: runPlan.summary,
    steps: runPlan.steps.map((step) => ({
      ordinal: step.ordinal, nodeId: step.nodeId, nodeType: step.nodeType, disposition: step.disposition, inputHash: step.inputHash, requestHash: step.requestHash,
      intentHash: step.intentHash, estimate: step.estimate, lane: step.lane,
      inputs: step.inputs.map((input) => ({ port: input.port, index: input.index, type: input.type, sha256: input.sha256, pendingFrom: input.pendingFrom, fromNode: input.fromNode, fromPort: input.fromPort })),
      dependsOn: step.dependsOn.map((id) => ordinalOf.get(id)).sort((a, b) => a! - b!),
    })),
  };
}

test("split nodes in the graph change no plan: same steps, same hashes, same plan hash", async () => {
  const base = content((await plan(BASE, "inv-base")).planned);
  assert.deepEqual(base.steps.map((step) => [step.nodeId, step.nodeType]), [["up", "image.generate"], ["gen", "image.generate"]]);
  const withSplit = content((await plan(WITH_SPLIT, "inv-split")).planned);
  const withResults = content((await plan(WITH_RESULTS, "inv-results")).planned);
  assert.deepEqual(withSplit, base);
  assert.deepEqual(withResults, base);
  assert.equal(withSplit.planHash, base.planHash);
  assert.equal(withResults.planHash, base.planHash);
  for (const planned of [withSplit, withResults]) assert.ok(planned.steps.every((step) => !["layers", "seg", "save"].includes(step.nodeId)), "a split node is never a step");
});

test("planning the graph with split nodes writes nothing and calls no provider", async () => {
  const { fx } = await plan(WITH_RESULTS, "inv-quiet");
  const count = (table: string) => (fx.modules.db.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.deepEqual(["runs", "run_steps", "attempts"].map(count), [0, 0, 0]);
  assert.equal(fx.fake.calls.length, 0);
});

test("a split node is not a run target: it is refused with the code every non-generation node gets", async () => {
  for (const target of ["layers", "seg"]) {
    const { fx, session } = await plan(WITH_SPLIT, `inv-target-${target}`, ["gen"]);
    const checked = checkRunGraph(fx.ctx, { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: [target] });
    assert.equal(checked.ok, false, target);
    if (checked.ok === false) {
      assert.equal(checked.error.status, 422);
      assert.equal(checked.error.code, "RUN_TARGET_INVALID");
    }
    const refused = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: [target], mode: "upstream", requestId: `inv-refused-${target}`, settings: { quality: "low" } } });
    assert.equal(refused.ok, false, target);
    if (refused.ok === false) assert.equal((refused.rejection.body.error as { code: string }).code, "RUN_TARGET_INVALID");
  }
});

test("the saved graph with split nodes is a valid workflow the engine reads as typed", async () => {
  const { fx, session } = await plan(WITH_RESULTS, "inv-workflow");
  const stored = fx.modules.sessions.getSession(session.sessionId)!;
  const workflow = canvasGraphToWorkflow(stored);
  assert.deepEqual(workflow.nodes.map((entry) => entry.type), ["image.generate", "image.generate", "image.layers", "image.segment", "image.save"]);
  assert.deepEqual(workflow.nodes.find((entry) => entry.id === "layers")!.params, { layersPrompt: "split the boats", layersSize: "auto", maxImages: 6, textRecognition: false });
  const checked = checkRunGraph(fx.ctx, { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: ["gen"] });
  assert.equal(checked.ok, true);
});

test("the split field survives the save: the request id, the pick and the items read back as they were saved", async () => {
  const { fx, session } = await plan(WITH_RESULTS, "inv-roundtrip");
  const stored = fx.modules.sessions.getSession(session.sessionId)!;
  const dataOf = (id: string) => stored.nodes.find((entry) => entry.id === id)!.data as Record<string, unknown>;
  for (const id of ["layers", "seg"]) assert.deepEqual(dataOf(id).split, WITH_RESULTS.nodes.find((entry) => entry.id === id)!.data.split, id);
  assert.equal(dataOf("layers").serverNodeId, "layer-base");
  assert.equal(dataOf("layers").imageUrl, "/generated/layer-base.png");
});

test("a decomposition of the most images saves whole and reads back: a preview is a reference, so it stays far under the node data limit", async () => {
  const items = Array.from({ length: 100 }, (_, index) => {
    const filename = `layers_${"a".repeat(64)}_${String(index).padStart(3, "0")}.png`;
    return { filename, url: `/generated/${filename}`, role: index === 0 ? "base" : "layer", index, zIndex: index, name: `layer ${index}`, thumb: `/generated/${filename}` };
  });
  assert.ok(items.every((item) => isSplitThumbRef(item.thumb)));
  const split = { engine: "kie-layers", state: "ready", requestId: "layers-100", source: { filename: "up.png" }, pick: { filename: items[0]!.filename }, items };
  const graph: CanvasGraph = { ...WITH_SPLIT, nodes: WITH_SPLIT.nodes.map((entry) => entry.id === "layers" ? { ...entry, data: { ...entry.data, serverNodeId: `layers_${"a".repeat(64)}_000`, imageUrl: items[0]!.url, split } } : entry) };
  const fx = await engineFixture();
  fixtures.push(fx);
  const { sessionId } = await saved(fx, graph);
  const stored = fx.modules.sessions.getSession(sessionId)!;
  const data = stored.nodes.find((entry) => entry.id === "layers")!.data as Record<string, unknown>;
  assert.deepEqual(data.split, split);
  assert.ok(JSON.stringify(data).length < GRAPH_DATA_MAX_CHARS / 4, "the node data of the largest result is a small part of the limit");
});

test("a graph saved before the fal video and layers lanes closed still reads as typed, validates, and plans only its image nodes", async () => {
  const graph: CanvasGraph = {
    nodes: [
      ...BASE.nodes,
      node("clip", "falVideoNode", { nodeType: "fal-video", falModel: "seedance-2.5", prompt: "a slow pan", imageUrl: "/generated/clip.mp4", serverNodeId: "clip", status: "ready" }),
      WITH_RESULTS.nodes[2]!,
    ],
    edges: [...BASE.edges, edge("e2", "up", "layers", "image-out", "source-in")],
  };
  const { fx, session, planned } = await plan(graph, "inv-closed-lanes");
  const stored = fx.modules.sessions.getSession(session.sessionId)!;
  const workflow = canvasGraphToWorkflow(stored);
  assert.deepEqual(workflow.nodes.map((entry) => [entry.id, entry.type]), [["up", "image.generate"], ["gen", "image.generate"], ["clip", "video.fal"], ["layers", "image.layers"]]);
  assert.deepEqual(stored.nodes.map((entry) => workflowTypeOfCanvasNode(entry)), ["image.generate", "image.generate", "video.fal", "image.layers"]);
  assert.ok(!validateWorkflow(workflow).issues.some((issue) => issue.code === "NODE_TYPE_UNKNOWN"));
  assert.deepEqual(content(planned).steps.map((step) => [step.nodeId, step.nodeType]), [["up", "image.generate"], ["gen", "image.generate"]]);
});
