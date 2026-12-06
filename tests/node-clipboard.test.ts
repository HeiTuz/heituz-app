import assert from "node:assert/strict";
import { it, describe } from "node:test";
import {
  PASTE_DROPPED_FIELDS,
  copySelection,
  buildPaste,
  sanitizeNodeData,
  createNodeClipboard,
} from "../ui/src/lib/nodeClipboard.ts";
import { RUNTIME_DATA_FIELDS } from "../shared/workflow/runtimeFields.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

const baseData = (over: Record<string, unknown> = {}) => ({
  clientId: "nc_a",
  serverNodeId: "srv_1",
  parentServerNodeId: "srv_0",
  prompt: "a cat",
  model: "flux-1",
  provider: "fal",
  size: "1024x1024",
  n: 2,
  status: "ready",
  ...over,
} as never);

describe("sanitizeNodeData", () => {
  it("drops runtime keys and resets run state, keeps inputs, does not mutate input", () => {
    const original = baseData({
      recoveryRequestId: "rec_1",
      ledgerHold: { attempt: 1 },
      resultExecution: { request: {} },
      pendingExecution: { request: {} },
      batchImages: [{ nodeId: "x", url: "u" }],
      errorInfo: { code: "E" },
      error: "boom",
      kieTaskId: "k1",
      workflowOutput: "out",
      workflowDraft: { steps: [1, 2] },
      referenceImages: ["r1.png"],
    });
    const snapshot = structuredClone(original);
    const out = sanitizeNodeData(original);
    assert.equal(out.serverNodeId, null);
    assert.equal(out.parentServerNodeId, null);
    assert.equal(out.imageUrl, null);
    assert.equal(out.status, "empty");
    assert.equal(out.pendingRequestId, null);
    assert.equal(out.pendingPhase, null);
    for (const key of ["recoveryRequestId", "ledgerHold", "resultExecution", "pendingExecution",
      "batchImages", "errorInfo", "error", "kieTaskId", "workflowOutput"]) {
      assert.equal(key in (out as Record<string, unknown>), false, `${key} should be dropped`);
    }
    assert.deepEqual(
      { prompt: out.prompt, model: out.model, provider: out.provider, size: out.size,
        workflowDraft: out.workflowDraft, referenceImages: out.referenceImages, n: out.n },
      { prompt: "a cat", model: "flux-1", provider: "fal", size: "1024x1024",
        workflowDraft: { steps: [1, 2] }, referenceImages: ["r1.png"], n: 2 },
    );
    assert.deepEqual(original, snapshot, "sanitizeNodeData must not mutate its input");
  });
});

it("PASTE_DROPPED_FIELDS covers RUNTIME_DATA_FIELDS plus ledgerHold", () => {
  for (const key of RUNTIME_DATA_FIELDS) assert.ok(PASTE_DROPPED_FIELDS.has(key), key);
  assert.ok(PASTE_DROPPED_FIELDS.has("ledgerHold"));
});

it("copySelection: null with no selection; copies only internal edges; strips runtime node keys", () => {
  const nodes = [
    { id: "A", type: "imageNode", position: { x: 0, y: 0 }, selected: true, measured: { width: 10, height: 10 }, dragging: true, data: baseData({ clientId: "A" }) },
    { id: "B", type: "imageNode", position: { x: 1, y: 0 }, selected: true, data: baseData({ clientId: "B" }) },
    { id: "C", type: "imageNode", position: { x: 2, y: 0 }, selected: false, data: baseData({ clientId: "C" }) },
  ] as unknown as GraphNode[];
  const edges = [
    { id: "e1", source: "A", target: "B", selected: true },
    { id: "e2", source: "B", target: "C" },
  ] as unknown as GraphEdge[];
  // Nothing selected -> null.
  assert.equal(copySelection({ nodes: [], edges: [] }), null);
  assert.equal(copySelection({ nodes: nodes.map((n) => ({ ...n, selected: false })), edges }), null);
  // A,B selected, C not: only edge A->B survives.
  const clip = copySelection({ nodes, edges });
  assert.ok(clip);
  assert.deepEqual(clip.nodes.map((n) => n.id), ["A", "B"]);
  assert.deepEqual(clip.edges, [{ id: "e1", source: "A", target: "B" }]);
  for (const n of clip.nodes as unknown as Record<string, unknown>[]) {
    const keys = Object.keys(n);
    assert.ok(!keys.includes("selected"), "selected must be stripped");
    assert.ok(!keys.includes("measured"), "measured must be stripped");
    assert.ok(!keys.includes("dragging"), "dragging must be stripped");
    assert.deepEqual(Object.keys(n).sort(), ["data", "id", "position", "type"]);
  }
});

it("buildPaste: remaps ids, keeps offsets and handles, toggles selection, preserves inputs", () => {
  const ids = ["n1", "n2"];
  let i = 0;
  const newId = () => ids[i++];
  const nodes = [
    { id: "A", type: "imageNode", position: { x: 10, y: 20 }, selected: true, data: baseData({ clientId: "A" }) },
    { id: "B", type: "imageNode", position: { x: 30, y: 40 }, selected: false, data: baseData({ clientId: "B" }) },
  ] as unknown as GraphNode[];
  const clip = {
    nodes: [
      { id: "A", type: "imageNode", position: { x: 10, y: 20 }, data: baseData({ clientId: "A" }) },
      { id: "B", type: "imageNode", position: { x: 30, y: 40 }, data: baseData({ clientId: "B" }) },
    ] as unknown as GraphNode[],
    edges: [{ id: "e1", source: "A", target: "B", sourceHandle: "source-right", targetHandle: "target-left" }] as GraphEdge[],
  };
  const graphSnapshot = structuredClone({ nodes, edges: [] });
  const next = buildPaste({ nodes, edges: [] }, clip, newId, { x: 40, y: 40 });
  assert.deepEqual(next.nodes.map((n) => n.id), ["A", "B", "n1", "n2"]);
  const pastedA = next.nodes[2], pastedB = next.nodes[3];
  assert.deepEqual(
    { id: pastedA.id, cid: pastedA.data.clientId, x: pastedA.position.x, y: pastedA.position.y, sel: pastedA.selected },
    { id: "n1", cid: "n1", x: 50, y: 60, sel: true });
  assert.deepEqual(
    { id: pastedB.id, cid: pastedB.data.clientId, x: pastedB.position.x, y: pastedB.position.y, sel: pastedB.selected },
    { id: "n2", cid: "n2", x: 70, y: 80, sel: true });
  assert.equal(next.nodes[0].selected, false);
  assert.equal(next.nodes[1].selected, false);
  assert.deepEqual(next.edges, [{ id: "n1:source-right->n2:target-left", source: "n1", target: "n2", sourceHandle: "source-right", targetHandle: "target-left" }]);
  assert.deepEqual({ nodes, edges: [] }, graphSnapshot, "buildPaste must not mutate its graph input");
  assert.deepEqual(clip.nodes[0].position, { x: 10, y: 20 }, "clip must not be mutated");
});

it("createNodeClipboard: empty paste is null, committed pastes move 40/80, a rejected paste does not, new copy resets", () => {
  const ids = ["p1", "p2", "p3", "p4", "p5"];
  let i = 0;
  const cb = createNodeClipboard(() => ids[i++]);
  assert.equal(cb.paste({ nodes: [], edges: [] }), null);
  assert.equal(cb.hasContent(), false);
  const nodes = [
    { id: "A", type: "imageNode", position: { x: 0, y: 0 }, selected: true, data: baseData({ clientId: "A" }) },
  ] as unknown as GraphNode[];
  const edges: GraphEdge[] = [];
  const pastedX = (graph: { nodes: GraphNode[] } | null, id: string) => graph?.nodes.find((n) => n.id === id)?.position.x;
  assert.equal(cb.copy({ nodes, edges }), 1);
  assert.equal(cb.hasContent(), true);
  assert.equal(pastedX(cb.paste({ nodes, edges }), "p1"), 40);
  cb.markPasted();
  assert.equal(pastedX(cb.paste({ nodes, edges }), "p2"), 80);
  // The second paste was rejected (no markPasted): the next one stays at 80.
  assert.equal(pastedX(cb.paste({ nodes, edges }), "p3"), 80);
  cb.markPasted();
  // Failed copy (nothing selected) returns 0 and keeps the buffer and its offset.
  const noneSelected = nodes.map((n) => ({ ...n, selected: false }));
  assert.equal(cb.copy({ nodes: noneSelected, edges }), 0);
  assert.equal(pastedX(cb.paste({ nodes, edges }), "p4"), 120);
  // A fresh successful copy resets the offset.
  assert.equal(cb.copy({ nodes, edges }), 1);
  assert.equal(pastedX(cb.paste({ nodes, edges }), "p5"), 40);
});
