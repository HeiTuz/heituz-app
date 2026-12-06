import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graphContentKey, quietHolds, quietOf } from "../ui/src/lib/formBannerQuiet.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/useAppStore.ts";

/** U6-8: the "same as the form" banner stays quiet right after a built-in template opens, and only until the first edit. */

const node = (id: string, prompt: string, x = 0): GraphNode => ({
  id, type: id === "text" ? "textNode" : "imageNode", position: { x, y: 0 },
  data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt, imageUrl: null, status: "empty", pendingRequestId: null },
});
const edge: GraphEdge = { id: "text->image", source: "text", target: "image", sourceHandle: "prompt-output", targetHandle: "prompt-in" };
const opened = { nodes: [node("text", ""), node("image", "")], edges: [edge] };

describe("form banner quiet", () => {
  it("holds in the opened session while the graph is unchanged", () => {
    const quiet = quietOf("s1", opened);
    assert.equal(quietHolds(quiet, "s1", opened), true);
  });

  it("ignores moving, selecting or measuring a node, which are not edits", () => {
    const quiet = quietOf("s1", opened);
    const moved = { nodes: [{ ...node("text", "", 240), selected: true, measured: { width: 200, height: 90 } }, node("image", "")], edges: [edge] };
    assert.equal(quietHolds(quiet, "s1", moved), true);
  });

  it("ends at the first edit, even one that keeps the form's shape", () => {
    const quiet = quietOf("s1", opened);
    assert.equal(quietHolds(quiet, "s1", { nodes: [node("text", "a cat"), node("image", "")], edges: [edge] }), false);
    assert.equal(quietHolds(quiet, "s1", { nodes: opened.nodes, edges: [] }), false);
  });

  it("does not follow the user into another session", () => {
    const quiet = quietOf("s1", opened);
    assert.equal(quietHolds(quiet, "s2", opened), false);
    assert.equal(quietHolds(null, "s1", opened), false);
    assert.equal(quietOf(null, opened), null);
  });

  it("keys content apart from layout", () => {
    assert.equal(graphContentKey(opened), graphContentKey({ nodes: [node("text", "", 99), node("image", "", 7)], edges: [edge] }));
    assert.notEqual(graphContentKey(opened), graphContentKey({ nodes: [node("text", "x"), node("image", "")], edges: [edge] }));
  });
});
