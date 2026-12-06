import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { checkRunGraph } from "../lib/engine/graphCheck.ts";
import { seedSplitOutputs } from "./_splitOutputFixture.ts";
import { canvasGraphToWorkflow, validateWorkflow } from "../shared/index.ts";

/**
 * The pick node (image.pick) is app-only: the engine never plans it, so the same graph is planned with and without it, bound or not, and
 * every plan must be the plan of the others - the hash of the plan, the steps, their hashes and their order. A pick is also transparent:
 * a generator that reads a picked file gets the hashes it would get reading that file from any other node that shows it. A pick node as
 * a run target is refused by the rule that refuses every non-generation node.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

type CanvasNode = { id: string; x: number; y: number; type?: string; data: Record<string, unknown> };
type CanvasEdge = { id: string; source: string; target: string; data: Record<string, unknown> };
type CanvasGraph = { nodes: CanvasNode[]; edges: CanvasEdge[] };

const GENERATION = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } as const;
const node = (id: string, type: string | undefined, data: Record<string, unknown>): CanvasNode => ({ id, x: 0, y: 0, ...(type === undefined ? {} : { type }), data });
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string): CanvasEdge => ({ id, source, target, data: { sourceHandle, targetHandle } });

const LAYERS = {
  engine: "kie-layers", state: "ready", requestId: "layers-1", source: { filename: "up.png" }, pick: { filename: "split-a.png" },
  items: [{ filename: "split-a.png", url: "/generated/split-a.png", role: "base", index: 1 }, { filename: "split-b.png", url: "/generated/split-b.png", role: "layer", index: 2 }],
};
const BOUND = { nodeType: "image-pick", pickIndex: 2, pickBinding: { filename: "split-b.png", requestId: "layers-1" }, serverNodeId: "split-b", imageUrl: "/generated/split-b.png" };

/** Two generation nodes, the second editing the first. */
const BASE: CanvasGraph = {
  nodes: [
    node("up", "imageNode", { ...GENERATION, prompt: "a harbour at dusk" }),
    node("gen", "imageNode", { ...GENERATION, prompt: "the same harbour at dawn" }),
  ],
  edges: [edge("e1", "up", "gen", "image-out", "img1")],
};

/** The same with a layers node reading the first one and a pick node on its list, with nothing wired out of the pick. */
const withPick = (pickData: Record<string, unknown>, split: Record<string, unknown> | null = LAYERS): CanvasGraph => ({
  nodes: [...BASE.nodes, node("layers", "layersNode", { nodeType: "image-layers", ...(split ? { split } : {}) }), node("pick", "pickNode", pickData)],
  edges: [...BASE.edges, edge("e2", "up", "layers", "image-out", "source-in"), edge("e3", "layers", "pick", "images-out", "images-in")],
});

async function plan(graph: CanvasGraph, requestId: string, targets: string[] = ["gen"], files: Record<string, string> = {}, shared?: EngineFixture) {
  const fx = shared ?? await engineFixture();
  if (!shared) fixtures.push(fx);
  await seedSplitOutputs(fx, files, "up.png");
  const created = fx.modules.sessions.createSession({ title: "pick plan" });
  const saved = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0, nodes: graph.nodes, edges: graph.edges }) as { graphVersion: number };
  const submission = { sessionId: created.id, graphVersion: saved.graphVersion, targets, mode: "upstream" as const, requestId, settings: { quality: "low" } };
  return { fx, session: { sessionId: created.id, graphVersion: saved.graphVersion }, planned: await planRun({ ctx: fx.ctx, core: fx.core, submission }) };
}

type Planned = Awaited<ReturnType<typeof plan>>["planned"];

/** The comparable content of a plan: what will be made, not the ids that name this submission. `provenance` keeps the source node ids out when false. */
function content(planned: Planned, provenance = true) {
  if (planned.ok === false) throw new Error(JSON.stringify(planned.rejection.body));
  const { plan: runPlan } = planned.planned;
  const ordinalOf = new Map(runPlan.steps.map((step) => [step.stepId, step.ordinal] as const));
  return {
    planHash: runPlan.planHash,
    summary: runPlan.summary,
    steps: runPlan.steps.map((step) => ({
      ordinal: step.ordinal, nodeId: step.nodeId, nodeType: step.nodeType, disposition: step.disposition, inputHash: step.inputHash, requestHash: step.requestHash,
      intentHash: step.intentHash, estimate: step.estimate, lane: step.lane,
      inputs: step.inputs.map((input) => ({ port: input.port, index: input.index, type: input.type, sha256: input.sha256, pendingFrom: input.pendingFrom,
        ...(provenance ? { fromNode: input.fromNode, fromPort: input.fromPort } : {}) })),
      dependsOn: step.dependsOn.map((id) => ordinalOf.get(id)).sort((a, b) => a! - b!),
    })),
  };
}

test("a pick node in the graph, bound or not, changes no plan: same steps, same hashes, same plan hash", async () => {
  const base = content((await plan(BASE, "pinv-base")).planned);
  assert.deepEqual(base.steps.map((step) => [step.nodeId, step.nodeType]), [["up", "image.generate"], ["gen", "image.generate"]]);
  const variants: Array<[string, CanvasGraph]> = [
    ["unpicked, no result upstream", withPick({ nodeType: "image-pick", pickIndex: null }, null)],
    ["criterion only", withPick({ nodeType: "image-pick", pickIndex: 2 })],
    ["bound", withPick(BOUND)],
    ["stale", withPick({ ...BOUND, pickBinding: { filename: "split-b.png", requestId: "layers-0" } })],
  ];
  for (const [label, graph] of variants) {
    const planned = content((await plan(graph, `pinv-${label}`)).planned);
    assert.deepEqual(planned, base, label);
    assert.equal(planned.planHash, base.planHash, label);
    assert.ok(planned.steps.every((step) => !["layers", "pick"].includes(step.nodeId)), `${label}: a pick node is never a step`);
  }
});

test("a pick node is transparent: reading a file through it hashes like reading that file from the node that shows it", async () => {
  const files = { "split-b": "#c03030" };
  // A: the layers node itself shows split-b (its own pick) and the generator reads its single image.
  const direct: CanvasGraph = {
    nodes: [node("layers", "layersNode", { nodeType: "image-layers", serverNodeId: "split-b", imageUrl: "/generated/split-b.png", split: { ...LAYERS, pick: { filename: "split-b.png" } } }),
      node("gen", "imageNode", { ...GENERATION, prompt: "repaint it" })],
    edges: [{ id: "e1", source: "layers", target: "gen", data: { toPort: "source", toIndex: 0, sourceHandle: "image-out", targetHandle: "source-in" } }],
  };
  // B: the same file, through a pick node on the list.
  const picked: CanvasGraph = {
    nodes: [node("layers", "layersNode", { nodeType: "image-layers", serverNodeId: "split-a", imageUrl: "/generated/split-a.png", split: LAYERS }), node("pick", "pickNode", BOUND),
      node("gen", "imageNode", { ...GENERATION, prompt: "repaint it" })],
    edges: [
      { id: "e0", source: "layers", target: "pick", data: { toPort: "images", toIndex: 0, sourceHandle: "images-out", targetHandle: "images-in" } },
      { id: "e1", source: "pick", target: "gen", data: { toPort: "source", toIndex: 0, sourceHandle: "image-out", targetHandle: "source-in" } },
    ],
  };
  // One library for both plans: the same file, byte for byte.
  const first = await plan(direct, "ptrans-direct", ["gen"], files);
  const a = content(first.planned, false);
  const b = content((await plan(picked, "ptrans-picked", ["gen"], {}, first.fx)).planned, false);
  assert.deepEqual(b, a);
  assert.equal(b.planHash, a.planHash);
  assert.equal(b.steps[0]!.inputs[0]!.sha256 !== undefined, true, "the file's bytes are in the hash");
  assert.deepEqual(b.steps.map((step) => step.nodeId), ["gen"]);
});

test("planning the graph with a pick node writes nothing and calls no provider", async () => {
  const { fx } = await plan(withPick(BOUND), "pinv-quiet");
  const count = (table: string) => (fx.modules.db.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.deepEqual(["runs", "run_steps", "attempts"].map(count), [0, 0, 0]);
  assert.equal(fx.fake.calls.length, 0);
});

test("a pick node is not a run target: it is refused with the code every non-generation node gets", async () => {
  const { fx, session } = await plan(withPick(BOUND), "pinv-target", ["gen"]);
  const checked = checkRunGraph(fx.ctx, { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: ["pick"] });
  assert.equal(checked.ok, false);
  if (checked.ok === false) {
    assert.equal(checked.error.status, 422);
    assert.equal(checked.error.code, "RUN_TARGET_INVALID");
  }
  const refused = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: ["pick"], mode: "upstream", requestId: "pinv-refused", settings: { quality: "low" } } });
  assert.equal(refused.ok, false);
  if (refused.ok === false) assert.equal((refused.rejection.body.error as { code: string }).code, "RUN_TARGET_INVALID");
});

test("the saved graph with a pick node is a valid workflow the engine reads as typed; the run check accepts it", async () => {
  const { fx, session } = await plan(withPick(BOUND), "pinv-workflow");
  const stored = fx.modules.sessions.getSession(session.sessionId)!;
  const workflow = canvasGraphToWorkflow(stored);
  assert.deepEqual(workflow.nodes.map((entry) => entry.type), ["image.generate", "image.generate", "image.layers", "image.pick"]);
  assert.deepEqual(workflow.nodes.find((entry) => entry.id === "pick")!.params, { pickIndex: 2 });
  assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
  assert.equal(checkRunGraph(fx.ctx, { sessionId: session.sessionId, graphVersion: session.graphVersion, targets: ["gen"] }).ok, true);
});

test("the pick fields survive the save: the criterion, the binding and the output read back as they were saved", async () => {
  const { fx, session } = await plan(withPick(BOUND), "pinv-roundtrip");
  const stored = fx.modules.sessions.getSession(session.sessionId)!;
  assert.deepEqual(stored.nodes.find((entry) => entry.id === "pick")!.data, { ...BOUND, parentServerNodeId: null, extraParentServerNodeIds: [] });
});
