import assert from "node:assert/strict";
import test from "node:test";
import { bypassPromptNode } from "../ui/src/lib/bypassPromptNode.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";
import { newGraphEdgeId } from "../ui/src/lib/graph.ts";

/**
 * Removing a disabled MPW node must keep the flow: its single prompt-in edge is re-wired onto every downstream prompt edge,
 * refs edges die with the node, and ambiguous graphs (0 or 2+ prompt-in edges) are refused rather than guessed.
 */

const node = (id: string, prompt = "p"): GraphNode =>
  ({
    id,
    type: "imageNode",
    position: { x: 0, y: 0 },
    data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt, imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null, nodeType: "mpw", mpwEnabled: false },
  }) as unknown as GraphNode;

const edge = (source: string, target: string, sourceHandle = "prompt-out", targetHandle = "prompt-in"): GraphEdge =>
  ({ id: newGraphEdgeId(source, target, sourceHandle, targetHandle), source, target, sourceHandle, targetHandle }) as unknown as GraphEdge;

test("text→mpw→image: the upstream prompt edge is re-wired onto the downstream prompt edge with handles preserved", () => {
  const nodes = [node("text"), node("mpw"), node("image")];
  const edges = [edge("text", "mpw"), edge("mpw", "image")];
  const result = bypassPromptNode(nodes, edges, "mpw");
  assert.ok(result, "a 1-in/1-out prompt chain must be rewirable");
  assert.deepEqual(result.nodes.map(n => n.id), ["text", "image"]);
  assert.equal(result.edges.length, 1, "exactly one edge remains");
  const e = result.edges[0]!;
  assert.equal(e.source, "text");
  assert.equal(e.target, "image");
  assert.equal(e.sourceHandle, "prompt-out", "the upstream source handle is preserved");
  assert.equal(e.targetHandle, "prompt-in", "the downstream target handle is preserved");
  assert.equal(e.id, newGraphEdgeId("text", "image", "prompt-out", "prompt-in"));
});

test("one upstream, two downstream prompt edges: both are re-wired", () => {
  const nodes = [node("text"), node("mpw"), node("a"), node("b")];
  const edges = [edge("text", "mpw"), edge("mpw", "a"), edge("mpw", "b")];
  const result = bypassPromptNode(nodes, edges, "mpw");
  assert.ok(result);
  const rewire = result.edges.filter(e => e.source === "text");
  assert.deepEqual(rewire.map(e => e.target).sort(), ["a", "b"], "both downstream nodes now hang off the upstream source");
  assert.deepEqual(result.edges.length, 2, "the mpw node's own edges are gone");
});

test("refs-in edges into the removed node are dropped, not re-wired", () => {
  const nodes = [node("text"), node("mpw"), node("image")];
  const edges = [edge("text", "mpw"), edge("mpw", "image"), edge("text", "mpw", "source-right", "refs-in")];
  const result = bypassPromptNode(nodes, edges, "mpw");
  assert.ok(result);
  assert.equal(result.edges.length, 1, "only the re-wired prompt edge survives");
  assert.equal(result.edges[0]!.targetHandle, "prompt-in");
});

test("0 prompt-in edges: the node and its edges are removed without rewiring", () => {
  const nodes = [node("mpw"), node("image")];
  const edges = [edge("mpw", "image")];
  const result = bypassPromptNode(nodes, edges, "mpw");
  assert.ok(result);
  assert.deepEqual(result.nodes.map(n => n.id), ["image"]);
  assert.deepEqual(result.edges, [], "no upstream to re-wire, so nothing survives");
});

test("2 prompt-in edges: refused with null", () => {
  const nodes = [node("a"), node("b"), node("mpw"), node("image")];
  const edges = [edge("a", "mpw"), edge("b", "mpw"), edge("mpw", "image")];
  assert.equal(bypassPromptNode(nodes, edges, "mpw"), null, "ambiguous upstream must not be guessed");
});

test("unknown id: refused with null", () => {
  assert.equal(bypassPromptNode([node("text")], [], "nope"), null);
});

test("an existing direct upstream→downstream edge is not duplicated", () => {
  const nodes = [node("text"), node("mpw"), node("image")];
  const edges = [edge("text", "mpw"), edge("mpw", "image"), edge("text", "image")];
  const result = bypassPromptNode(nodes, edges, "mpw");
  assert.ok(result);
  const textImage = result.edges.filter(e => e.source === "text" && e.target === "image");
  assert.equal(textImage.length, 1, "the pre-existing text→image edge is kept, no duplicate added");
  assert.equal(result.edges.length, 1);
});
