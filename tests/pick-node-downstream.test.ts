import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { SEGMENT_SOURCE_HASH, seedSplitOutputs } from "./_splitOutputFixture.ts";

/**
 * A pick node (image.pick) is not a step, and what it shows is a flat library file: its `serverNodeId` is the file's stem and its
 * `imageUrl` is `/generated/<file>`. Every path that reads a parent image reads that file by its bytes - the `source` port, the `refs`
 * port (also when the run makes another parent) and the prompt writer's `refs` - but only while the saved graph is consistent about the
 * pick: the output it carries is the file its criterion, its binding and the upstream result give. Anything else is refused by the plan,
 * before anything is submitted, and is never read as another file.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

const IMAGE = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" };
type CanvasNode = { id: string; type?: string; x: number; y: number; data: Record<string, unknown> };
const edge = (id: string, source: string, target: string, toPort: string, toIndex: number, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, data: { toPort, toIndex, sourceHandle, targetHandle } });

const LAYERS = {
  engine: "kie-layers", state: "ready", requestId: "layers-1", source: { filename: "up.png" }, pick: { filename: "split-a.png" },
  items: [{ filename: "split-a.png", url: "/generated/split-a.png", role: "base", index: 1 }, { filename: "split-b.png", url: "/generated/split-b.png", role: "layer", index: 2 }],
};
const HASH = SEGMENT_SOURCE_HASH;
const SEGMENTS = {
  engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "up.png" }, sourceHash: HASH, pick: null,
  items: [{ filename: `segments/${HASH}/0.png`, url: `/generated/segments/${HASH}/0.png`, role: "segment", index: 0 }, { filename: `segments/${HASH}/1.png`, url: `/generated/segments/${HASH}/1.png`, role: "segment", index: 1 }],
};
/** A pick node that really chose `stem.png` of the layers result above. */
const BOUND = { nodeType: "image-pick", pickIndex: 2, pickBinding: { filename: "split-b.png", requestId: "layers-1" }, serverNodeId: "split-b", imageUrl: "/generated/split-b.png" };

const layers = (split: Record<string, unknown> | null = LAYERS): CanvasNode => ({ id: "S", type: "layersNode", x: 0, y: 0, data: { nodeType: "image-layers", ...(split ? { split } : {}) } });
const segments = (split: Record<string, unknown>): CanvasNode => ({ id: "S", type: "segmentNode", x: 0, y: 0, data: { nodeType: "image-segment", split } });
const pick = (data: Record<string, unknown> = BOUND): CanvasNode => ({ id: "P", type: "pickNode", x: 50, y: 0, data });
const list = edge("el", "S", "P", "images", 0, "images-out", "images-in");

interface Setup { readonly nodes: readonly CanvasNode[]; readonly edges: ReadonlyArray<ReturnType<typeof edge>>; readonly files: Readonly<Record<string, string>>; readonly target: string }

async function prepare(setup: Setup, requestId: string, nodeInputs?: Record<string, { parentNodeId?: string | null }>) {
  const fx = await engineFixture();
  fixtures.push(fx);
  const shas = await seedSplitOutputs(fx, setup.files, "up.png");
  const created = fx.modules.sessions.createSession({ title: "pick downstream" });
  const saved = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [...setup.nodes], edges: [...setup.edges] }) as { graphVersion: number };
  const submission = { sessionId: created.id, graphVersion: saved.graphVersion, targets: [setup.target], mode: "upstream" as const, requestId, settings: { quality: "low" }, ...(nodeInputs ? { nodeInputs } : {}) };
  return { fx, shas, plan: () => planRun({ ctx: fx.ctx, core: fx.core, submission }) };
}

async function planWith(setup: Setup, requestId: string) {
  const { fx, shas, plan } = await prepare(setup, requestId);
  return { fx, shas, planned: await plan() };
}

type Planned = Awaited<ReturnType<typeof planWith>>["planned"];
function steps(planned: Planned) {
  if (planned.ok === false) return assert.fail(JSON.stringify(planned.rejection.body));
  return planned.planned.plan.steps;
}
const inputsOf = (planned: Planned, nodeId: string, port: string) =>
  steps(planned).find((step) => step.nodeId === nodeId)!.inputs.filter((input) => input.port === port).map((input) => ({ sha256: input.sha256, fromNode: input.fromNode }));

const FILES = { "split-a": "#c03030", "split-b": "#30c030" };
const generator = (prompt: string) => ({ id: "G", x: 100, y: 0, data: { ...IMAGE, prompt } });

async function refusal(setup: Setup, requestId: string, nodeInputs?: Record<string, { parentNodeId?: string | null }>) {
  const { fx, plan } = await prepare(setup, requestId, nodeInputs);
  const planned = await plan();
  assert.equal(planned.ok, false, requestId);
  const rejection = planned.ok === false ? planned.rejection : null;
  assert.equal(fx.fake.calls.length, 0, requestId);
  assert.equal(fx.modules.ledger.getRunByRequestId(fx.core.db, requestId), null, requestId);
  return rejection;
}

test("an internally consistent pick cannot send an unrecorded layer file into generator or prompt-writer refs", async () => {
  for (const target of ["G", "M"]) {
    const rejection = await refusal({
      nodes: [
        layers({ ...LAYERS, requestId: "forged-layers-request" }),
        pick({ ...BOUND, pickBinding: { filename: "split-b.png", requestId: "forged-layers-request" } }),
        { id: "T", type: "textNode", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk" } },
        { id: "M", type: "mpwNode", x: 120, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
        generator("repaint it"),
      ],
      edges: [list, edge("e1", "T", "M", "prompt", 0, "prompt-out", "prompt-in"), edge("e2", "M", "G", "prompt", 0, "prompt-out", "prompt-in"),
        edge("e3", "P", target, "refs", 0, "image-out", "refs-in")],
      files: FILES, target: "G",
    }, `forged-pick-${target}`);
    assert.equal((rejection!.body.error as { code: string }).code, "NODE_DERIVED_OUTPUT_UNVERIFIED");
  }
});

test("source: a picked file reaches the generator by its bytes, and neither the pick nor the split node is a step", async () => {
  const { shas, planned } = await planWith({
    nodes: [layers(), pick(), generator("repaint it")], edges: [list, edge("e1", "P", "G", "source", 0, "image-out", "source-in")], files: FILES, target: "G",
  }, "pdown-source");
  assert.deepEqual(inputsOf(planned, "G", "source"), [{ sha256: shas["split-b"], fromNode: "P" }]);
  assert.deepEqual(steps(planned).map((step) => step.nodeId), ["G"]);
  assert.deepEqual(steps(planned)[0]!.dependsOn, []);
});

test("source: a picked cut-out is read by its promoted copy", async () => {
  const stem = `seg_${HASH}_1`;
  const { shas, planned } = await planWith({
    nodes: [segments(SEGMENTS), pick({ nodeType: "image-pick", pickIndex: 1, pickBinding: { filename: `${stem}.png`, requestId: null }, serverNodeId: stem, imageUrl: `/generated/${stem}.png` }), generator("repaint it")],
    edges: [list, edge("e1", "P", "G", "source", 0, "image-out", "source-in")], files: { [stem]: "#3030c0" }, target: "G",
  }, "pdown-segment");
  assert.deepEqual(inputsOf(planned, "G", "source"), [{ sha256: shas[stem], fromNode: "P" }]);
});

test("refs: two pick nodes of one result are two references, in port order", async () => {
  const second = { id: "Q", type: "pickNode", x: 50, y: 50, data: { nodeType: "image-pick", pickIndex: 1, pickBinding: { filename: "split-a.png", requestId: "layers-1" }, serverNodeId: "split-a", imageUrl: "/generated/split-a.png" } };
  const { shas, planned } = await planWith({
    nodes: [layers(), pick(), second, generator("combine")],
    edges: [list, edge("el2", "S", "Q", "images", 0, "images-out", "images-in"), edge("e1", "P", "G", "refs", 0, "image-out", "refs-in"), edge("e2", "Q", "G", "refs", 1, "image-out", "refs-in")],
    files: FILES, target: "G",
  }, "pdown-refs");
  assert.deepEqual(inputsOf(planned, "G", "refs"), [{ sha256: shas["split-b"], fromNode: "P" }, { sha256: shas["split-a"], fromNode: "Q" }]);
});

test("refs: when the run makes another parent of the node, the pick's reference stays", async () => {
  const { shas, planned } = await planWith({
    nodes: [{ id: "X", x: 0, y: 0, data: { ...IMAGE, prompt: "a harbour" } }, layers(), pick(), generator("the harbour, with the lantern")],
    edges: [list, edge("e1", "X", "G", "source", 0, "image-out", "source-in"), edge("e2", "P", "G", "refs", 0, "image-out", "refs-in")],
    files: FILES, target: "G",
  }, "pdown-refs-kept");
  const all = steps(planned);
  assert.deepEqual(all.map((step) => step.nodeId), ["X", "G"], "the run makes X; the pick is no step");
  assert.ok(all.find((step) => step.nodeId === "G")!.dependsOn.includes(all.find((step) => step.nodeId === "X")!.stepId));
  assert.deepEqual(inputsOf(planned, "G", "refs"), [{ sha256: shas["split-b"], fromNode: "P" }], "the reference is in the request, and its provenance names the pick");
});

test("prompt writer: a pick wired into its refs is shown by its bytes; without a wired reference the writer is shown the pick parent", async () => {
  const graph = (wired: boolean): Setup => ({
    nodes: [
      { id: "T", type: "textNode", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk" } },
      { id: "M", type: "mpwNode", x: 120, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
      layers(), pick(), { id: "G", x: 240, y: 0, data: { ...IMAGE, prompt: "" } },
    ],
    edges: [
      list,
      edge("e1", "T", "M", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e2", "M", "G", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e3", "P", wired ? "M" : "G", wired ? "refs" : "source", 0, "image-out", wired ? "refs-in" : "source-in"),
    ],
    files: FILES, target: "G",
  });
  const explicit = await planWith(graph(true), "pdown-mpw-explicit");
  assert.deepEqual(inputsOf(explicit.planned, "M", "refs"), [{ sha256: explicit.shas["split-b"], fromNode: "P" }], "wired into the writer");
  assert.ok(steps(explicit.planned).every((step) => !["S", "P"].includes(step.nodeId)));
  const implicit = await planWith(graph(false), "pdown-mpw-implicit");
  assert.deepEqual(inputsOf(implicit.planned, "M", "refs"), [{ sha256: implicit.shas["split-b"], fromNode: "P" }], "the generator's own parent");
  assert.deepEqual(inputsOf(implicit.planned, "G", "source"), [{ sha256: implicit.shas["split-b"], fromNode: "P" }]);
});

/** Pick nodes the saved graph is not consistent about: each is refused wherever it is read. */
const INCONSISTENT: ReadonlyArray<readonly [string, CanvasNode[], ReturnType<typeof edge>[]]> = [
  ["unbound: a criterion, no binding, and no output", [layers(), pick({ nodeType: "image-pick", pickIndex: 2 })], [list]],
  ["unbound, with an output nobody chose", [layers(), pick({ nodeType: "image-pick", pickIndex: 2, serverNodeId: "split-b", imageUrl: "/generated/split-b.png" })], [list]],
  ["unpicked", [layers(), pick({ nodeType: "image-pick", pickIndex: null })], [list]],
  ["a criterion with no item upstream", [layers(), pick({ nodeType: "image-pick", pickIndex: 9, serverNodeId: "split-b", imageUrl: "/generated/split-b.png" })], [list]],
  ["stale: the upstream result is another request's", [layers({ ...LAYERS, requestId: "layers-2" }), pick()], [list]],
  ["stale: the bound file is not at the criterion any more", [layers({ ...LAYERS, items: [{ filename: "split-b.png", role: "base", index: 1 }, { filename: "split-a.png", role: "layer", index: 2 }] }), pick()], [list]],
  ["stale: the bound file is gone from the result", [layers({ ...LAYERS, items: [LAYERS.items[0]!], requestId: "layers-1" }), pick()], [list]],
  ["mismatch: the output is another file than the binding", [layers(), pick({ ...BOUND, serverNodeId: "split-a", imageUrl: "/generated/split-a.png" })], [list]],
  ["mismatch: half an output", [layers(), pick({ ...BOUND, imageUrl: undefined })], [list]],
  ["no result upstream", [layers(null), pick()], [list]],
  ["an empty result upstream", [layers({ ...LAYERS, items: [], state: "idle", requestId: null }), pick()], [list]],
  ["no upstream", [layers(), pick()], []],
];

test("source and refs: a pick the saved graph is not consistent about is refused with NODE_PARENT_IMAGE_REQUIRED, before anything is submitted", async () => {
  for (const [label, nodes, wiring] of INCONSISTENT) {
    for (const port of ["source", "refs"] as const) {
      const rejection = await refusal({
        nodes: [...nodes, generator("repaint it")], edges: [...wiring, edge("e1", "P", "G", port, 0, "image-out", port === "source" ? "source-in" : "refs-in")], files: FILES, target: "G",
      }, `pdown-refuse-${port}-${label}`);
      assert.equal(rejection!.status, 400, `${label} ${port}`);
      const { code, details } = (rejection!.body as { error: { code: string; details?: unknown } }).error;
      assert.equal(code, "NODE_PARENT_IMAGE_REQUIRED", `${label} ${port}`);
      assert.deepEqual(details, { nodeId: "G" }, `${label} ${port}`);
    }
  }
});

test("a parent the app named does not make an inconsistent pick readable", async () => {
  // The generator carries the pick's file as its parent (the app's derived value); the saved pick is stale, so the plan still refuses.
  const stale = layers({ ...LAYERS, requestId: "layers-2" });
  const named = (data: Record<string, unknown>) => ({ id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it", ...data } });
  for (const [label, port, data] of [["source", "source", { parentServerNodeId: "split-b" }], ["refs", "refs", { extraParentServerNodeIds: ["split-b"] }]] as const) {
    const rejection = await refusal({
      nodes: [stale, pick(), named(data)], edges: [list, edge("e1", "P", "G", port, 0, "image-out", port === "source" ? "source-in" : "refs-in")], files: FILES, target: "G",
    }, `pdown-named-${label}`);
    assert.equal((rejection!.body as { error: { code: string } }).error.code, "NODE_PARENT_IMAGE_REQUIRED", label);
  }
});

test("a pick with no output wired into refs beside a parent the run makes is refused, never left out of the request", async () => {
  const rejection = await refusal({
    nodes: [{ id: "X", x: 0, y: 0, data: { ...IMAGE, prompt: "a harbour" } }, layers(), pick({ nodeType: "image-pick", pickIndex: 2 }), generator("the harbour, with the lantern")],
    edges: [list, edge("e1", "X", "G", "source", 0, "image-out", "source-in"), edge("e2", "P", "G", "refs", 0, "image-out", "refs-in")], files: FILES, target: "G",
  }, "pdown-refs-beside-parent");
  assert.equal((rejection!.body as { error: { code: string } }).error.code, "NODE_PARENT_IMAGE_REQUIRED");
});

test("prompt writer: a pick the saved graph is not consistent about is refused with MPW_INVALID_REFERENCE", async () => {
  const wired = (data: Record<string, unknown>): Setup => ({
    nodes: [
      { id: "T", type: "textNode", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk" } },
      { id: "M", type: "mpwNode", x: 120, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
      layers(), pick(data), { id: "G", x: 240, y: 0, data: { ...IMAGE, prompt: "" } },
    ],
    edges: [list, edge("e1", "T", "M", "prompt", 0, "prompt-out", "prompt-in"), edge("e2", "M", "G", "prompt", 0, "prompt-out", "prompt-in"), edge("e3", "P", "M", "refs", 0, "image-out", "refs-in")],
    files: FILES, target: "G",
  });
  for (const [label, data] of [["unbound", { nodeType: "image-pick", pickIndex: 2 }], ["stale", { ...BOUND, pickBinding: { filename: "split-b.png", requestId: "layers-0" } }],
    ["mismatch", { ...BOUND, serverNodeId: "split-a" }]] as const) {
    const { fx, plan } = await prepare(wired(data), `pdown-mpw-refuse-${label}`);
    const planned = await plan().catch((error: unknown) => ({ thrown: error as { code?: string } }));
    const code = "thrown" in planned ? planned.thrown.code : planned.ok === false ? (planned.rejection.body.error as { code: string }).code : "planned";
    assert.equal(code, "MPW_INVALID_REFERENCE", label);
    assert.equal(fx.fake.calls.length, 0, label);
    assert.equal(fx.modules.ledger.getRunByRequestId(fx.core.db, `pdown-mpw-refuse-${label}`), null, label);
  }
});

test("a pick wired to the single-image output of a split node breaks the workflow rule, so the plan is refused before any pick is read", async () => {
  const rejection = await refusal({
    nodes: [layers(), pick(), generator("repaint it")],
    edges: [edge("el", "S", "P", "images", 0, "image-out", "images-in"), edge("e1", "P", "G", "source", 0, "image-out", "source-in")], files: FILES, target: "G",
  }, "pdown-wrong-handle");
  assert.equal(rejection!.status, 422);
  assert.equal((rejection!.body as { error: { code: string } }).error.code, "WORKFLOW_INVALID");
});

test("a parent the app names that is not the pick's output is refused before anything is spent, and the pick's own stem is read", async () => {
  const setup: Setup = { nodes: [layers(), pick(), generator("repaint it")], edges: [list, edge("e1", "P", "G", "source", 0, "image-out", "source-in")], files: FILES, target: "G" };
  const refused = await refusal(setup, "pdown-parent-mismatch", { G: { parentNodeId: "split-a" } });
  const { code, details } = (refused!.body as { error: { code: string; details?: unknown } }).error;
  assert.equal(refused!.status, 400);
  assert.equal(code, "NODE_PARENT_MISMATCH");
  assert.deepEqual(details, { nodeId: "G" });
  const { planned } = await planWith(setup, "pdown-parent-match");
  assert.equal(planned.ok, true, "the app's own derivation (no override) plans");
  const same = await prepare(setup, "pdown-parent-same", { G: { parentNodeId: "split-b" } });
  assert.equal((await same.plan()).ok, true, "the pick's own stem as the parent is accepted");
});
