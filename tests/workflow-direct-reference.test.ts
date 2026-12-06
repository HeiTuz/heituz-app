import assert from "node:assert/strict";
import { test } from "node:test";
import { attachReference, editableNodes, emptyReferenceNodes, type SessionGraph } from "../bin/lib/workflowGraph.ts";

const graph: SessionGraph = { nodes: [
  { id: "load", x: 0, y: 0, data: { nodeType: "element-reference", elementId: null, referencePaths: ["loaded.png"], refCount: 1, missing: false } },
  { id: "gen", x: 100, y: 0, data: { prompt: "fixture" } },
], edges: [{ id: "e", source: "load", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }] };

test("CLI identifies a directly loaded reference as filled", () => {
  assert.deepEqual(emptyReferenceNodes(graph, ["gen"], new Set()), []);
  assert.equal(editableNodes(graph, new Map()).find(node => node.nodeId === "load")?.current.hasImage, true);
});

test("CLI still marks invalid direct references as empty", () => {
  const invalid = { ...graph, nodes: graph.nodes.map(node => node.id === "load" ? { ...node, data: { ...node.data, referencePaths: ["../bad.png"] } } : node) };
  assert.deepEqual(emptyReferenceNodes(invalid, ["gen"], new Set()), ["load"]);
});

test("attaching an existing element replaces stale direct references without mutating the original graph", () => {
  const next = attachReference(graph, "load", { elementId: "asset-new", elementName: "New", thumbnailUrl: null, refCount: 2 });
  const data = next.nodes.find(node => node.id === "load")?.data;
  assert.equal(data?.elementId, "asset-new");
  assert.equal(data?.referencePaths, undefined);
  assert.deepEqual(graph.nodes[0]?.data.referencePaths, ["loaded.png"]);
});
