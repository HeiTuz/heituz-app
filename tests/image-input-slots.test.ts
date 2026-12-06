import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionGraphOfTemplate, type TemplateGraph } from "../bin/lib/workflowGraph.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import {
  assignInputPorts, canvasGraphToWorkflow, connectedSlots, edgesBeyondSlots, freeInputSlot, imageInputRoom, imgHandleOf, imgSlotOf,
  maxImageInputs, migrateImageInputEdges, shownInputCount, usesOriginalSlot, VIEW_DATA_FIELDS,
  type CanvasEdgeShape, type CanvasGraphNode,
} from "../shared/index.ts";

/**
 * Image input slots of a generate node (U7). The slot is where an edge sits on the node; the logical port it feeds (`source`
 * for the edit original, `refs` for the rest) is what plans and hashes read, and it is derived the same way for a graph saved
 * with the old sockets. The plan-hash side of that promise is pinned in tests/image-input-slots-plan-hash.test.ts.
 */

const gen = (id: string): CanvasGraphNode => ({ id, type: "imageNode", data: {} });
const element = (id: string): CanvasGraphNode => ({ id, type: "elementReferenceNode", data: { nodeType: "element-reference" } });
const edge = (id: string, source: string, targetHandle: string, extra: Partial<CanvasEdgeShape> = {}): CanvasEdgeShape =>
  ({ id, source, target: "b", targetHandle, sourceHandle: "image-out", ...extra });
const portsOf = (nodes: CanvasGraphNode[], edges: CanvasEdgeShape[]) =>
  Object.fromEntries([...assignInputPorts(nodes, edges)].map(([id, port]) => [id, `${port.port}:${port.index}`]));

describe("slot handles", () => {
  it("names slots img1..imgN and reads only those", () => {
    assert.equal(imgHandleOf(1), "img1");
    assert.equal(imgHandleOf(16), "img16");
    assert.equal(imgSlotOf("img1"), 1);
    assert.equal(imgSlotOf("img16"), 16);
    for (const other of ["img0", "img01", "img", "img1a", "source-in", "refs-in", "target-left", "prompt-in", "", null, undefined]) {
      assert.equal(imgSlotOf(other), null, String(other));
    }
  });
});

describe("how a slot feeds the logical ports", () => {
  const nodes = [gen("a1"), gen("a2"), gen("a3"), element("el"), gen("b")];

  it("img1 holding a generated image is the edit original; every other slot is a reference in slot order", () => {
    const edges = [edge("e1", "a1", "img1"), edge("e2", "a2", "img2"), edge("e3", "a3", "img3")];
    assert.deepEqual(portsOf(nodes, edges), { e1: "source:0", e2: "refs:0", e3: "refs:1" });
  });

  it("the order of the edge array does not decide: the slot does", () => {
    const edges = [edge("e3", "a3", "img3"), edge("e1", "a1", "img1"), edge("e2", "a2", "img2")];
    assert.deepEqual(portsOf(nodes, edges), { e1: "source:0", e2: "refs:0", e3: "refs:1" });
  });

  it("an empty img1 means no original: the first filled slot is the first reference", () => {
    const edges = [edge("e2", "a2", "img2"), edge("e3", "a3", "img3")];
    assert.deepEqual(portsOf(nodes, edges), { e2: "refs:0", e3: "refs:1" });
  });

  it("an image node (element reference) and a batch output are references even in img1", () => {
    assert.deepEqual(portsOf(nodes, [edge("e1", "el", "img1", { sourceHandle: "refs" }), edge("e2", "a2", "img2")]), { e1: "refs:0", e2: "refs:1" });
    assert.deepEqual(portsOf(nodes, [edge("e1", "a1", "img1", { sourceHandle: "images-out" }), edge("e2", "a2", "img2")]), { e1: "refs:0", e2: "refs:1" });
  });

  it("the badge is on while a generated image sits in img1, and not for an element there", () => {
    assert.equal(usesOriginalSlot(nodes, [edge("e1", "a1", "img1")], "b"), true);
    assert.equal(usesOriginalSlot(nodes, [edge("e1", "a1", "img2")], "b"), false);
    assert.equal(usesOriginalSlot(nodes, [edge("e1", "el", "img1", { sourceHandle: "refs" })], "b"), false);
    assert.equal(usesOriginalSlot(nodes, [], "b"), false);
  });

  it("the old handles still derive what they derived", () => {
    assert.deepEqual(portsOf(nodes, [edge("e1", "a1", "source-in"), edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in")]), { e1: "source:0", e2: "refs:0", e3: "refs:1" });
    assert.deepEqual(portsOf(nodes, [edge("e1", "a1", "target-left"), edge("e2", "a2", "target-top")]), { e1: "source:0", e2: "refs:0" });
  });
});

describe("slot count of a node", () => {
  const edges = [edge("e1", "a1", "img1"), edge("e3", "a3", "img3")];

  it("is the stored count, 1 when nothing is stored, held to what the model takes", () => {
    assert.equal(shownInputCount(undefined, [], "b", 5), 1);
    assert.equal(shownInputCount(3, [], "b", 5), 3);
    assert.equal(shownInputCount(9, [], "b", 5), 5);
    assert.equal(shownInputCount(0, [], "b", 5), 1);
    assert.equal(shownInputCount("3", [], "b", 5), 1);
  });

  it("never hides a connected slot, even beyond the model's number", () => {
    assert.equal(shownInputCount(1, edges, "b", 5), 3);
    assert.equal(shownInputCount(2, edges, "b", 2), 3);
  });

  it("lists connected slots and the edges a smaller count would cut", () => {
    assert.deepEqual(connectedSlots(edges, "b"), [1, 3]);
    assert.deepEqual(connectedSlots(edges, "other"), []);
    assert.deepEqual(edgesBeyondSlots(edges, "b", 2).map((entry) => entry.id), ["e3"]);
    assert.deepEqual(edgesBeyondSlots(edges, "b", 3), []);
    assert.deepEqual(edgesBeyondSlots(edges, "b", 1).map((entry) => entry.id), ["e3"]);
  });

  it("picks the first free slot, or the next one while the model has room", () => {
    assert.equal(freeInputSlot([], "b", 3, 5), 1);
    assert.equal(freeInputSlot(edges, "b", 3, 5), 2);
    assert.equal(freeInputSlot([edge("e1", "a1", "img1")], "b", 1, 5), 2);
    assert.equal(freeInputSlot([edge("e1", "a1", "img1")], "b", 1, 1), null);
  });

  it("is a view option: it never enters a workflow hash", () => {
    assert.equal(VIEW_DATA_FIELDS.has("inputCount"), true);
    const graph = (data: Record<string, unknown>) => canvasGraphToWorkflow({
      nodes: [{ id: "b", x: 0, y: 0, type: "imageNode", data: { provider: "oauth", model: "m", ...data } }], edges: [] });
    assert.deepEqual(graph({ inputCount: 6 }), graph({}));
  });
});

describe("a graph saved with the old sockets moves onto slots", () => {
  const nodes = [gen("a1"), gen("a2"), gen("a3"), element("el"), gen("b")];
  const mapped = (edges: CanvasEdgeShape[]) => Object.fromEntries(migrateImageInputEdges(nodes, edges).map((entry) => [entry.id, entry.targetHandle]));
  const workflowEdges = (edges: CanvasEdgeShape[]) => canvasGraphToWorkflow({
    nodes: nodes.map((node) => ({ id: node.id, x: 0, y: 0, type: node.type, data: node.data })),
    edges: edges.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, data: { sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle } })),
  }).edges;

  const GRAPHS: Record<string, CanvasEdgeShape[]> = {
    "source and references": [edge("e1", "a1", "source-in"), edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in")],
    "refs-in sockets with no source-in": [edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in")],
    "source only": [edge("e1", "a1", "source-in")],
    "positional handles": [edge("e1", "a1", "target-left"), edge("e2", "a2", "target-left"), edge("e3", "a3", "target-top")],
    "an element among the references": [edge("e1", "a1", "source-in"), edge("e4", "el", "refs-in", { sourceHandle: "refs" }), edge("e3", "a3", "refs-in")],
    "references listed before the source": [edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in"), edge("e1", "a1", "source-in")],
  };

  it("puts the original on img1 and the references on img2, img3 ... in their reference order", () => {
    assert.deepEqual(mapped(GRAPHS["source and references"]!), { e1: "img1", e2: "img2", e3: "img3" });
    // Before the slots, the first image edge into a node was its original whichever socket it used, and it still is here.
    assert.deepEqual(mapped(GRAPHS["refs-in sockets with no source-in"]!), { e2: "img1", e3: "img2" });
    assert.deepEqual(mapped(GRAPHS["source only"]!), { e1: "img1" });
    assert.deepEqual(mapped(GRAPHS["positional handles"]!), { e1: "img1", e2: "img2", e3: "img3" });
    assert.deepEqual(mapped(GRAPHS["an element among the references"]!), { e1: "img1", e4: "img2", e3: "img3" });
    assert.deepEqual(mapped(GRAPHS["references listed before the source"]!), { e2: "img2", e3: "img3", e1: "img1" });
  });

  for (const [name, edges] of Object.entries(GRAPHS)) {
    it(`derives the same ports before and after: ${name}`, () => {
      const converted = migrateImageInputEdges(nodes, edges);
      assert.deepEqual(workflowEdges(converted), workflowEdges(edges));
    });
  }

  it("converting twice changes nothing, and edges that are not image inputs are left alone", () => {
    const edges: CanvasEdgeShape[] = [...GRAPHS["source and references"]!,
      { id: "p", source: "text", target: "b", targetHandle: "prompt-in", sourceHandle: "prompt-out" },
      { id: "s", source: "b", target: "save", targetHandle: "images-in", sourceHandle: "images-out" }];
    const withOthers = [...nodes, { id: "text", type: "textNode", data: { nodeType: "text-input" } }, { id: "save", type: "imageSaveNode", data: { nodeType: "image-save" } }];
    const once = migrateImageInputEdges(withOthers, edges);
    assert.deepEqual(migrateImageInputEdges(withOthers, once), once);
    assert.equal(once.find((entry) => entry.id === "p")!.targetHandle, "prompt-in");
    assert.equal(once.find((entry) => entry.id === "s")!.targetHandle, "images-in");
  });

  it("leaves an MPW node's own reference socket as it is", () => {
    const withMpw = [...nodes, { id: "mpw", type: "mpwNode", data: { nodeType: "mpw" } }];
    const edges: CanvasEdgeShape[] = [{ id: "m", source: "a1", target: "mpw", targetHandle: "refs-in", sourceHandle: "image-out" }];
    assert.deepEqual(migrateImageInputEdges(withMpw, edges), edges);
  });
});

describe("how many slots a model offers", () => {
  const capability = (lane: string, model: string) => buildServerModelCapabilities(16).capabilities.find((entry) => entry.lane === lane && entry.model === model)!;

  it("reads the model's own reference limits: GPT 16, Grok 5, fal 10", () => {
    assert.equal(maxImageInputs(capability("oauth", "gpt-6-luna")), 16);
    assert.equal(maxImageInputs(capability("grok", "grok-imagine-image-2.0")), 5);
    assert.equal(maxImageInputs(capability("fal", "seedream-5-5")), 10);
  });

  it("follows the app's own cap", () => {
    const lowered = buildServerModelCapabilities(4).capabilities.find((entry) => entry.lane === "oauth" && entry.model === "gpt-6-luna")!;
    assert.equal(maxImageInputs(lowered), 4);
  });

  it("keeps the GPT split: 16 to generate, original + 15 to edit, original + mask + 14 with a guide mask", () => {
    const gpt = capability("oauth", "gpt-6-luna");
    assert.equal(imageInputRoom(gpt, { hasSource: false }), 16);
    assert.equal(imageInputRoom(gpt, { hasSource: true }), 15);
    assert.equal(imageInputRoom(gpt, { hasSource: true, maskGuide: true }), 14);
    assert.equal(imageInputRoom(capability("grok", "grok-imagine-image-2.0"), { hasSource: true }), 4);
  });
});

describe("a template made with slots, as the workflow CLI turns it into a session graph", () => {
  const TEMPLATE: TemplateGraph = {
    nodes: [
      { id: "a1", type: "imageNode", position: { x: 0, y: 0 }, data: { prompt: "one" } },
      { id: "a2", type: "imageNode", position: { x: 0, y: 200 }, data: { prompt: "two" } },
      { id: "b", type: "imageNode", position: { x: 400, y: 0 }, data: { prompt: "merge", inputCount: 2 } },
    ],
    edges: [
      { id: "e1", source: "a1", target: "b", sourceHandle: "image-out", targetHandle: "img1" },
      { id: "e2", source: "a2", target: "b", sourceHandle: "image-out", targetHandle: "img2" },
    ],
  };
  const workflowOf = (template: TemplateGraph) => {
    const graph = sessionGraphOfTemplate(template);
    return { graph, workflow: canvasGraphToWorkflow({ nodes: graph.nodes.map((node) => ({ ...node, type: "imageNode" })), edges: graph.edges }) };
  };

  it("keeps the slot handles and the count, and the server reads them as the original and a reference", () => {
    const { graph, workflow } = workflowOf(TEMPLATE);
    assert.deepEqual(graph.edges.map((entry) => [entry.id, entry.data.targetHandle]), [["e1", "img1"], ["e2", "img2"]]);
    assert.equal(graph.nodes.find((node) => node.id === "b")!.data.inputCount, 2);
    assert.deepEqual(workflow.edges.map((entry) => `${entry.to.port}:${entry.index}`), ["source:0", "refs:0"]);
    // The count is a view option: the node's workflow params do not carry it.
    assert.equal("inputCount" in workflow.nodes.find((node) => node.id === "b")!.params, false);
  });

  it("still takes a template made with the old sockets, whose handles the CLI names target-left", () => {
    const { workflow } = workflowOf({ ...TEMPLATE, edges: [
      { id: "e1", source: "a1", target: "b", sourceHandle: "output", targetHandle: "input" },
      { id: "e2", source: "a2", target: "b", sourceHandle: "image-out", targetHandle: "refs-in" },
    ] });
    assert.deepEqual(workflow.edges.map((entry) => `${entry.to.port}:${entry.index}`), ["source:0", "refs:0"]);
  });
});

describe("an image edge that ends on a save node", () => {
  const save: CanvasGraphNode = { id: "s", type: "imageSaveNode", data: { nodeType: "image-save" } };
  const toSave = (extra: Partial<CanvasEdgeShape>): CanvasEdgeShape => ({ id: "e", source: "a", target: "s", ...extra });

  it("moves an old positional edge onto the batch output and the save input, and keeps its stored port", () => {
    const [moved] = migrateImageInputEdges([gen("a"), save], [toSave({ sourceHandle: "source-right", targetHandle: "target-left", toPort: "images", toIndex: 0 })]);
    assert.equal(moved!.sourceHandle, "images-out");
    assert.equal(moved!.targetHandle, "images-in");
    assert.equal(moved!.toPort, "images");
    assert.equal(moved!.toIndex, 0);
  });

  it("also takes an edge that names no handles", () => {
    const [moved] = migrateImageInputEdges([gen("a"), save], [toSave({})]);
    assert.deepEqual([moved!.sourceHandle, moved!.targetHandle], ["images-out", "images-in"]);
  });

  it("leaves a batch edge and an explicit representative edge as they are, and converts twice to the same graph", () => {
    const batch = toSave({ sourceHandle: "images-out", targetHandle: "images-in" });
    const representative = toSave({ id: "r", sourceHandle: "image-out", targetHandle: "images-in" });
    assert.deepEqual(migrateImageInputEdges([gen("a"), save], [batch, representative]), [batch, representative]);
    const once = migrateImageInputEdges([gen("a"), save], [toSave({ sourceHandle: "source-right", targetHandle: "target-left" })]);
    assert.deepEqual(migrateImageInputEdges([gen("a"), save], once), once);
  });

  it("derives the same logical port before and after", () => {
    const old = [toSave({ sourceHandle: "source-right", targetHandle: "target-left" })];
    const nodes = [gen("a"), save];
    const before = [...assignInputPorts(nodes, old)].map(([id, p]) => `${id}:${p.port}:${p.index}`);
    const after = [...assignInputPorts(nodes, migrateImageInputEdges(nodes, old))].map(([id, p]) => `${id}:${p.port}:${p.index}`);
    assert.deepEqual(after, before);
  });
});
