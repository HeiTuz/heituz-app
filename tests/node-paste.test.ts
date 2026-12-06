import assert from "node:assert/strict";
import { it } from "node:test";
import { commitNodePaste, type PasteDeps } from "../ui/src/lib/nodeClipboard.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

const node = (id: string, referenceImages?: string[]) => ({
  id, type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "p", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null, ...(referenceImages ? { referenceImages } : {}) },
}) as GraphNode;

function deps(over: Partial<PasteDeps> = {}) {
  const calls: string[] = [];
  const value: PasteDeps = {
    sessionLoading: false,
    sessionId: "s1",
    saveRefs: (sessionId, clientId, refs) => { calls.push(`save:${sessionId}:${clientId}:${refs.join(",")}`); },
    clearRefs: (sessionId, clientId) => { calls.push(`clear:${sessionId}:${clientId}`); },
    commit: (input) => { calls.push(`commit:${input.reason}:${input.nodes.map((n) => n.id).join(",")}`); return true; },
    ...over,
  };
  return { value, calls };
}

const next = { nodes: [node("old", ["old.png"]), node("n1", ["r.png"]), node("n2")], edges: [] as GraphEdge[] };

it("commits a paste once and stores reference images under the pasted ids only", () => {
  const { value, calls } = deps();
  assert.equal(commitNodePaste(next, ["n1", "n2"], value), "pasted");
  assert.deepEqual(calls, ["save:s1:n1:r.png", "commit:paste:old,n1,n2"]);
});

it("does nothing while a session is loading", () => {
  const { value, calls } = deps({ sessionLoading: true });
  assert.equal(commitNodePaste(next, ["n1", "n2"], value), "busy");
  assert.deepEqual(calls, []);
});

it("drops the stored references when the graph is rejected", () => {
  const { value, calls } = deps({ commit: (input) => { calls.push(`commit:${input.reason}`); return false; } });
  assert.equal(commitNodePaste(next, ["n1", "n2"], value), "invalid");
  assert.deepEqual(calls, ["save:s1:n1:r.png", "commit:paste", "clear:s1:n1"]);
});
