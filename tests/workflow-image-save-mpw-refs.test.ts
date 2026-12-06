import assert from "node:assert/strict";
import test from "node:test";
import { canvasGraphToWorkflow, validateWorkflow } from "../shared/index.ts";
import { NODE_TYPE_REGISTRY, workflowTypeOfCanvasNode } from "../shared/workflow/nodeTypes.ts";
import { assignInputPorts } from "../shared/workflow/edgePorts.ts";
import { dependencyOrder, imageAncestors, imageParents } from "../lib/engine/runGraph.ts";
import { explicitRefParents, mpwRefEdges } from "../lib/engine/mpwRefEdges.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";

const node = (id: string, type: string | undefined, data: Record<string, unknown> = {}) => ({ id, x: 0, y: 0, type, data });
const edge = (id: string, source: string, target: string, data: Record<string, unknown> = {}) => ({ id, source, target, data });

const GRAPH = {
  nodes: [
    node("text", "textNode", { nodeType: "text-input" }), node("mpw", "mpwNode", { nodeType: "mpw" }),
    node("ref", "imageNode"), node("gen", "imageNode"), node("save", "imageSaveNode", { nodeType: "image-save", label: "out" }),
  ],
  edges: [
    edge("e1", "text", "mpw", { targetHandle: "prompt-in" }),
    edge("e2", "mpw", "gen", { targetHandle: "prompt-in" }),
    edge("e3", "ref", "mpw", { sourceHandle: "image-out", targetHandle: "refs-in" }),
    edge("e4", "gen", "save", { sourceHandle: "images-out", targetHandle: "images-in" }),
  ],
};

test("batch outputs cannot silently narrow to one reference for another generation", () => {
  const graph = structuredClone(GRAPH);
  graph.edges[2]!.data.sourceHandle = "images-out";
  const result = validateWorkflow(canvasGraphToWorkflow(graph));
  assert.equal(result.ok, false);
  assert.ok(result.issues.some(issue => issue.code === "CAPABILITY_LIMIT_EXCEEDED"));
});

test("the registry has an image.save sink and the batch / refs sockets", () => {
  assert.deepEqual(NODE_TYPE_REGISTRY["image.save"].inputs, { images: { type: "image[]", many: true } });
  assert.deepEqual(NODE_TYPE_REGISTRY["image.save"].outputs, {});
  assert.deepEqual(NODE_TYPE_REGISTRY["image.generate"].outputs, { image: { type: "image" }, images: { type: "image[]" } });
  assert.deepEqual(NODE_TYPE_REGISTRY["mpw.enhance"].inputs.refs, { type: "image[]", many: true });
  assert.equal(workflowTypeOfCanvasNode({ type: "imageSaveNode" }), "image.save");
  assert.equal(workflowTypeOfCanvasNode({ type: "x", data: { nodeType: "image-save" } }), "image.save");
});

test("named handles become ports; legacy positional handles keep their meaning", () => {
  const ports = assignInputPorts(GRAPH.nodes, GRAPH.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, targetHandle: e.data.targetHandle as string, sourceHandle: (e.data as { sourceHandle?: string }).sourceHandle })));
  assert.deepEqual(ports.get("e2"), { port: "prompt", index: 0 });
  assert.deepEqual(ports.get("e3"), { port: "refs", index: 0 });
  assert.deepEqual(ports.get("e4"), { port: "images", index: 0 });

  const nodes = [node("a", "imageNode"), node("b", "imageNode"), node("c", "imageNode"), node("t", "imageNode")];
  const legacy = assignInputPorts(nodes, [
    { id: "l1", source: "a", target: "t", targetHandle: "target-left" }, { id: "l2", source: "b", target: "t", targetHandle: "target-top" },
  ]);
  assert.deepEqual([legacy.get("l1"), legacy.get("l2")], [{ port: "source", index: 0 }, { port: "refs", index: 0 }]);

  const named = assignInputPorts(nodes, [
    { id: "n1", source: "a", target: "t", targetHandle: "refs-in" }, { id: "n2", source: "b", target: "t", targetHandle: "source-in" },
    { id: "n3", source: "c", target: "t", targetHandle: "target-left", sourceHandle: "images-out" },
  ]);
  assert.deepEqual([named.get("n1"), named.get("n2"), named.get("n3")], [{ port: "refs", index: 0 }, { port: "source", index: 0 }, { port: "refs", index: 1 }]);
});

test("a canvas with a save node and mpw refs converts to a valid workflow", () => {
  const workflow = canvasGraphToWorkflow(GRAPH);
  const ends = (index: number) => [workflow.edges[index]!.from, workflow.edges[index]!.to];
  assert.deepEqual(ends(2), [{ node: "ref", port: "image" }, { node: "mpw", port: "refs" }]);
  assert.deepEqual(ends(3), [{ node: "gen", port: "images" }, { node: "save", port: "images" }]);
  assert.deepEqual(workflow.nodes.find((n) => n.id === "save")!.params, { label: "out" });
  assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
});

test("a save node needs no input, and a save fed by one image is valid", () => {
  const bare = canvasGraphToWorkflow({ nodes: [node("save", "imageSaveNode", { nodeType: "image-save" })], edges: [] });
  assert.equal(validateWorkflow(bare).ok, true);
  const single = canvasGraphToWorkflow({ nodes: [node("gen", "imageNode"), node("save", "imageSaveNode")], edges: [edge("e", "gen", "save", { sourceHandle: "image-out", targetHandle: "images-in" })] });
  assert.equal(validateWorkflow(single).ok, true);
});

test("an image batch cannot feed a single-image port", () => {
  const workflow = canvasGraphToWorkflow({ nodes: [node("a", "imageNode"), node("b", "imageNode")], edges: [edge("e", "a", "b", { sourceHandle: "images-out", targetHandle: "source-in" })] });
  assert.equal(workflow.edges[0]!.to.port, "refs");
  assert.equal(validateWorkflow(workflow).ok, false);
  assert.deepEqual(validateWorkflow(workflow).issues.map(issue => issue.code), ["CAPABILITY_LIMIT_EXCEEDED"]);
  const forced = { ...workflow, edges: [{ ...workflow.edges[0]!, to: { node: "b", port: "source" } }] };
  assert.deepEqual(validateWorkflow(forced).issues.map((i) => i.code), ["EDGE_TYPE_MISMATCH"]);
});

test("explicit mpw refs are ordered before the image they write the prompt for; a save is not a dependency", () => {
  const workflow = canvasGraphToWorkflow(GRAPH);
  assert.deepEqual(mpwRefEdges(workflow, "mpw").map((e) => e.from.node), ["ref"]);
  assert.deepEqual(explicitRefParents(workflow, "mpw"), ["ref"]);
  assert.equal(explicitRefParents(workflow, "gen"), null);
  assert.deepEqual(imageParents(workflow, "gen"), ["ref"]);
  assert.deepEqual(imageAncestors(workflow, "gen"), ["ref"]);
  assert.deepEqual(dependencyOrder(workflow, new Set(["gen", "ref"])), ["ref", "gen"]);
  assert.deepEqual(imageParents(workflow, "ref"), []);
});

test("the template file keeps an image-save node and its label, and nothing run-shaped", () => {
  const graph = portableTemplateGraph({ nodes: [{ id: "s", type: "imageSaveNode", position: { x: 1, y: 2 }, data: { nodeType: "image-save", label: "out", status: "done", batchImages: ["x"], imageUrl: "/a.png" } }], edges: [] }, "strict");
  assert.equal(graph.nodes[0]!.type, "imageSaveNode");
  assert.deepEqual(graph.nodes[0]!.data, { nodeType: "image-save", label: "out", status: "idle" });
});

