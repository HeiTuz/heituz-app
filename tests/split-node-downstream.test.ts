import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { SEGMENT_SOURCE_HASH, seedSplitOutputs } from "./_splitOutputFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import type { LayersFixtureLane } from "./_layerFixture.ts";

/**
 * A split node (layers, segment) is not a step, and what it shows is a flat library file: its `serverNodeId` is the file's stem and
 * its `imageUrl` is `/generated/<file>`. Every path that reads a parent image reads that file by its bytes: the `source` port, the
 * `refs` port (also when the run makes another parent), and the prompt writer's own `refs` (wired or implied). A split node whose file
 * is gone is refused by the plan, before anything is submitted.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

const IMAGE = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" };
type CanvasNode = { id: string; type?: string; x: number; y: number; data: Record<string, unknown> };
const edge = (id: string, source: string, target: string, toPort: string, toIndex: number, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, data: { toPort, toIndex, sourceHandle, targetHandle } });

const segmentStem = `seg_${SEGMENT_SOURCE_HASH}_1`;
function splitNode(id: string, type: "layersNode" | "segmentNode", stem: string | null): CanvasNode {
  const layer = type === "layersNode";
  const nodeType = layer ? "image-layers" : "image-segment";
  if (!stem) return { id, type, x: 0, y: 0, data: { nodeType } };
  const filename = `${stem}.png`;
  const item = layer
    ? { filename, role: stem === "split-b" ? "layer" : "base", index: stem === "split-b" ? 2 : 1 }
    : { filename: `segments/${SEGMENT_SOURCE_HASH}/1.png`, role: "segment", index: 1 };
  const split = { engine: layer ? "kie-layers" : "cloud-segment", state: "ready", requestId: layer ? "layers-1" : null,
    source: { filename: layer ? "src.png" : "up.png" }, pick: { filename }, items: [item] };
  return { id, type, x: 0, y: 0, data: { nodeType, serverNodeId: stem, imageUrl: `/generated/${filename}`, split } };
}

interface Setup { readonly nodes: readonly CanvasNode[]; readonly edges: ReadonlyArray<ReturnType<typeof edge>>; readonly files: Readonly<Record<string, string>>; readonly target: string }

async function prepare(setup: Setup, requestId: string, nodeInputs?: Record<string, { parentNodeId?: string | null }>, lane: LayersFixtureLane = "kie") {
  const fx = await engineFixture();
  fixtures.push(fx);
  const shas = await seedSplitOutputs(fx, setup.files, "src.png", lane);
  const created = fx.modules.sessions.createSession({ title: "split downstream" });
  const saved = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [...setup.nodes], edges: [...setup.edges] }) as { graphVersion: number };
  const submission = { sessionId: created.id, graphVersion: saved.graphVersion, targets: [setup.target], mode: "upstream" as const, requestId, settings: { quality: "low" }, ...(nodeInputs ? { nodeInputs } : {}) };
  return { fx, shas, sessionId: created.id, plan: () => planRun({ ctx: fx.ctx, core: fx.core, submission }) };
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

test("source and refs: matching graph fields do not make another request's file a split result", async () => {
  for (const port of ["source", "refs"] as const) {
    const node = splitNode("S", "layersNode", "split-a");
    node.data.split = { engine: "kie-layers", state: "ready", requestId: "forged-layers-request", source: { filename: "src.png" },
      pick: { filename: "split-a.png" }, items: [{ filename: "split-a.png", role: "base", index: 1 }] };
    const { fx, planned } = await planWith({
      nodes: [node, { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "combine" } }],
      edges: [edge("e1", "S", "G", port, 0, "image-out", `${port}-in`)], files: { "split-a": "#c03030" }, target: "G",
    }, `forged-layer-${port}`);
    assert.equal(fx.fake.calls.length, 0);
    assert.equal(planned.ok, false, port);
    if (!planned.ok) assert.equal((planned.rejection.body.error as { code: string }).code, "NODE_DERIVED_OUTPUT_UNVERIFIED");
  }
});

test("refs: a legacy saved extra parent cannot substitute a different file for a wired split result", async () => {
  const { fx, sessionId, plan } = await prepare({
    nodes: [splitNode("S", "layersNode", "split-a"), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "combine" } }],
    edges: [edge("e1", "S", "G", "refs", 0, "image-out", "refs-in")], files: { "split-a": "#c03030", "split-b": "#30c030" }, target: "G",
  }, "forged-extra-parent");
  fx.core.db.prepare("UPDATE nodes SET data = json_set(data, '$.extraParentServerNodeIds', json(?)) WHERE session_id = ? AND id = ?")
    .run(JSON.stringify(["split-b"]), sessionId, "G");
  const planned = await plan();
  assert.equal(fx.fake.calls.length, 0);
  assert.equal(planned.ok, false);
  if (!planned.ok) assert.equal((planned.rejection.body.error as { code: string }).code, "NODE_PARENT_MISMATCH");
});

test("layer and segment claims are rejected if the published file's bytes no longer match the server record", async () => {
  for (const [type, stem] of [["layersNode", "split-a"], ["segmentNode", segmentStem]] as const) {
    const requestId = `changed-derived-${type}`;
    const { fx, plan } = await prepare({
      nodes: [splitNode("S", type, stem), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
      edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: { [stem]: "#c03030" }, target: "G",
    }, requestId);
    await writeFile(join(fx.generatedDir, `${stem}.png`), await tinyPng("#426195"));
    const planned = await plan();
    assert.equal(planned.ok, false, type);
    if (!planned.ok) assert.equal((planned.rejection.body.error as { code: string }).code, "NODE_DERIVED_OUTPUT_UNVERIFIED");
    assert.equal(fx.fake.calls.length, 0);
    assert.equal(fx.modules.ledger.getRunByRequestId(fx.core.db, requestId), null);
  }
});

test("a failed layer retry can still use the retained result proved by the previous request's record", async () => {
  const node = splitNode("S", "layersNode", "split-a");
  node.data.split = { ...(node.data.split as Record<string, unknown>), state: "failed", requestId: null };
  const { shas, planned } = await planWith({
    nodes: [node, { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
    edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: { "split-a": "#c03030" }, target: "G",
  }, "down-failed-retry");
  assert.deepEqual(inputsOf(planned, "G", "source"), [{ sha256: shas["split-a"], fromNode: "S" }]);
});

test("source: a split node's file reaches the generator by its bytes, and the split node is no step", async () => {
  for (const type of ["layersNode", "segmentNode"] as const) {
    const stem = type === "layersNode" ? "split-a" : segmentStem;
    const { shas, planned } = await planWith({
      nodes: [splitNode("S", type, stem), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
      edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: { [stem]: "#c03030" }, target: "G",
    }, `down-source-${type}`);
    assert.deepEqual(inputsOf(planned, "G", "source"), [{ sha256: shas[stem], fromNode: "S" }], type);
    assert.deepEqual(steps(planned).map((step) => step.nodeId), ["G"], "only the generator is a step");
    assert.deepEqual(steps(planned)[0]!.dependsOn, [], "and it waits for nothing");
  }
});

test("source and refs: a decomposition made at fal is read the same way as one KIE made before the move, by its sidecar and the ledger's record", async () => {
  for (const lane of ["kie", "fal"] as const) {
    const { shas, plan } = await prepare({
      nodes: [splitNode("S", "layersNode", "split-a"), splitNode("T", "layersNode", "split-b"), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
      edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in"), edge("e2", "T", "G", "refs", 0, "image-out", "refs-in")],
      files: { "split-a": "#c03030", "split-b": "#30c030" }, target: "G",
    }, `down-lane-${lane}`, undefined, lane);
    const planned = await plan();
    assert.deepEqual(inputsOf(planned, "G", "source"), [{ sha256: shas["split-a"], fromNode: "S" }], lane);
    assert.deepEqual(inputsOf(planned, "G", "refs"), [{ sha256: shas["split-b"], fromNode: "T" }], lane);
  }
});

test("refs: a split node's file is a reference of the generator, in port order with another split node", async () => {
  const { shas, planned } = await planWith({
    nodes: [splitNode("S1", "layersNode", "split-a"), splitNode("S2", "segmentNode", segmentStem), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "combine" } }],
    edges: [edge("e1", "S2", "G", "refs", 0, "image-out", "refs-in"), edge("e2", "S1", "G", "refs", 1, "image-out", "refs-in")],
    files: { "split-a": "#c03030", [segmentStem]: "#30c030" }, target: "G",
  }, "down-refs");
  assert.deepEqual(inputsOf(planned, "G", "refs"), [{ sha256: shas[segmentStem], fromNode: "S2" }, { sha256: shas["split-a"], fromNode: "S1" }]);
});

test("refs: when the run makes another parent of the node, the split node's reference stays", async () => {
  const { shas, planned } = await planWith({
    nodes: [
      { id: "P", x: 0, y: 0, data: { ...IMAGE, prompt: "a harbour" } },
      splitNode("S", "layersNode", "split-a"),
      { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "the harbour, with the lantern" } },
    ],
    edges: [edge("e1", "P", "G", "source", 0, "image-out", "source-in"), edge("e2", "S", "G", "refs", 0, "image-out", "refs-in")],
    files: { "split-a": "#c03030" }, target: "G",
  }, "down-refs-kept");
  const all = steps(planned);
  assert.deepEqual(all.map((step) => step.nodeId), ["P", "G"], "the run makes P; the split node is no step");
  const generator = all.find((step) => step.nodeId === "G")!;
  assert.ok(generator.dependsOn.includes(all.find((step) => step.nodeId === "P")!.stepId));
  assert.deepEqual(inputsOf(planned, "G", "refs"), [{ sha256: shas["split-a"], fromNode: "S" }], "the reference is in the request, and its provenance names the split node");
});

test("prompt writer: a split node wired into its refs is shown by its bytes; without a wired reference the writer is shown the split parent", async () => {
  const graph = (wired: boolean): Setup => ({
    nodes: [
      { id: "T", type: "textNode", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk" } },
      { id: "M", type: "mpwNode", x: 120, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
      splitNode("S", "layersNode", "split-a"),
      { id: "G", x: 240, y: 0, data: { ...IMAGE, prompt: "" } },
    ],
    edges: [
      edge("e1", "T", "M", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e2", "M", "G", "prompt", 0, "prompt-out", "prompt-in"),
      edge("e3", "S", wired ? "M" : "G", wired ? "refs" : "source", 0, "image-out", wired ? "refs-in" : "source-in"),
    ],
    files: { "split-a": "#c03030" }, target: "G",
  });
  const explicit = await planWith(graph(true), "down-mpw-explicit");
  assert.deepEqual(inputsOf(explicit.planned, "M", "refs"), [{ sha256: explicit.shas["split-a"], fromNode: "S" }], "wired into the writer");
  assert.ok(steps(explicit.planned).every((step) => step.nodeId !== "S"));
  const implicit = await planWith(graph(false), "down-mpw-implicit");
  assert.deepEqual(inputsOf(implicit.planned, "M", "refs"), [{ sha256: implicit.shas["split-a"], fromNode: "S" }], "the generator's own parent");
  assert.deepEqual(inputsOf(implicit.planned, "G", "source"), [{ sha256: implicit.shas["split-a"], fromNode: "S" }]);
});

test("a split node whose file is gone fails the plan with NODE_NOT_FOUND before anything is submitted", async () => {
  const { fx, plan } = await prepare({
    nodes: [splitNode("S", "layersNode", "split-gone"), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
    edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: {}, target: "G",
  }, "down-gone");
  await assert.rejects(plan(), { code: "NODE_NOT_FOUND", status: 404 });
  assert.equal(fx.fake.calls.length, 0);
  assert.equal((fx.modules.db.getDb().prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n, 0);
});

test("a split node with no result wired into refs is refused by the plan, never left out of the request", async () => {
  const cases: ReadonlyArray<readonly [string, "layersNode" | "segmentNode", boolean]> = [
    ["refs only, layers", "layersNode", false], ["refs only, segment", "segmentNode", false],
    ["refs beside a parent the run makes", "layersNode", true],
  ];
  for (const [label, type, withParent] of cases) {
    const { fx, plan } = await prepare({
      nodes: [
        ...(withParent ? [{ id: "P", x: 0, y: 0, data: { ...IMAGE, prompt: "a harbour" } }] : []),
        splitNode("S", type, null),
        { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "the harbour, with the lantern" } },
      ],
      edges: [...(withParent ? [edge("e0", "P", "G", "source", 0, "image-out", "source-in")] : []), edge("e1", "S", "G", "refs", 0, "image-out", "refs-in")],
      files: {}, target: "G",
    }, `down-refs-unrun-${type}-${withParent}`);
    const planned = await plan();
    assert.equal(planned.ok, false, label);
    if (planned.ok) continue;
    assert.equal(planned.rejection.status, 400, label);
    const { code, details } = (planned.rejection.body as { error: { code: string; details?: unknown } }).error;
    assert.equal(code, "NODE_PARENT_IMAGE_REQUIRED", label);
    assert.deepEqual(details, { nodeId: "G" }, label);
    assert.equal(fx.fake.calls.length, 0, label);
    assert.equal((fx.modules.db.getDb().prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n, 0, label);
  }
});

test("a split node's parent that is not its output is refused by the plan with NODE_PARENT_MISMATCH before anything is submitted", async () => {
  const split = splitNode("S", "layersNode", "split-a");
  const graph = (data: Record<string, unknown>): Setup => ({
    nodes: [{ ...split, data: { ...split.data, ...data } }, { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
    edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: { "split-a": "#c03030", "split-b": "#30c030" }, target: "G",
  });
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>, Record<string, { parentNodeId?: string | null }> | undefined]> = [
    ["the app names another file", { serverNodeId: "split-a", imageUrl: "/generated/split-a.png" }, { G: { parentNodeId: "split-b" } }],
    ["the saved node id is not the output's stem", { serverNodeId: "split-b", imageUrl: "/generated/split-a.png" }, undefined],
  ];
  for (const [label, data, inputs] of cases) {
    const { fx, plan } = await prepare(graph(data), `down-mismatch-${label.length}`, inputs);
    const planned = await plan();
    assert.equal(planned.ok, false, label);
    if (planned.ok) continue;
    assert.equal(planned.rejection.status, 400, label);
    assert.equal((planned.rejection.body as { error: { code: string } }).error.code, "NODE_PARENT_MISMATCH", label);
    assert.equal(fx.fake.calls.length, 0, label);
    assert.equal(fx.modules.ledger.getRunByRequestId(fx.core.db, `down-mismatch-${label.length}`), null, label);
  }
  const accepted = await prepare(graph({ serverNodeId: "split-a", imageUrl: "/generated/split-a.png" }), "down-mismatch-ok", { G: { parentNodeId: "split-a" } });
  assert.equal((await accepted.plan()).ok, true, "the output's own stem as the parent plans");
});

test("the stand-in layer files carry the sidecar a layers commit writes, and the history list reads their role and stacking order from it", async () => {
  const { fx } = await prepare({
    nodes: [splitNode("S", "layersNode", "split-a"), { id: "G", x: 100, y: 0, data: { ...IMAGE, prompt: "repaint it" } }],
    edges: [edge("e1", "S", "G", "source", 0, "image-out", "source-in")], files: { "split-a": "#c03030", "split-b": "#30c030" }, target: "G",
  }, "down-sidecar");
  const sidecar = JSON.parse(await readFile(join(fx.generatedDir, "split-b.png.json"), "utf8")) as Record<string, unknown>;
  assert.equal(sidecar.kind, "layer-decomposition");
  const { listHistoryRows } = await import("../lib/historyList.ts");
  const rows = new Map((await listHistoryRows(fx.generatedDir)).map((row) => [row.filename, row]));
  assert.deepEqual([rows.get("split-a.png")?.layer, rows.get("split-b.png")?.layer].map((layer) => layer && { role: layer.role, zIndex: layer.zIndex }),
    [{ role: "base", zIndex: 0 }, { role: "layer", zIndex: 1 }]);
});
