import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=";
const node: GraphNode = { id: "source", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "source", serverNodeId: null, parentServerNodeId: null, prompt: "",
    imageUrl: PNG, status: "ready", pendingRequestId: null, pendingPhase: null } };

async function reopen(f: JobTrackingUiFixture) {
  const store = f.runtime.useAppStore, saved = f.defer<SessionFull>();
  f.route("PUT", "/api/sessions/a/graph", ({ body }) => {
    saved.resolve(JSON.parse(JSON.stringify({ id: "a", title: "fixture", graphVersion: 2,
      createdAt: 1, updatedAt: 1, ...Object(body) })));
    return Response.json({ graphVersion: 2 });
  });
  await store.getState().flushGraphSave("manual");
  const session = await saved.promise;
  assert.ok(session.nodes.every((n) => !Object.hasOwn(n.data ?? {}, "referenceImages")));
  store.setState({ activeSessionId: "b", graphNodes: [], graphEdges: [] });
  store.setState({ activeSessionId: "a", ...f.runtime.mapSessionToGraph(session) });
}

test("CAN-03 branch references survive graph reload and late compression cannot revive removed nodes", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore, gate = f.defer<void>(), ready = f.defer<void>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
  class Reader {
    result: string | null = null;
    onload: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      f.track(blob.arrayBuffer().then(async (bytes) => {
        this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
        await gate.promise;
        this.onload?.();
      }));
    }
  }
  Object.defineProperty(globalThis, "FileReader", { configurable: true, value: Reader });
  const unsubscribe = store.subscribe((s) => {
    if (s.graphNodes.some((n) => n.id !== node.id && n.data.referenceImages?.length)) ready.resolve();
  });
  try {
    store.setState({ activeSessionId: "a", activeSessionGraphVersion: 1, graphNodes: [node] });
    const id = store.getState().duplicateBranchRoot(node.id);
    gate.resolve();
    await ready.promise;
    await reopen(f);
    assert.deepEqual(store.getState().graphNodes.find((n) => n.id === id)?.data.referenceImages, [PNG]);
    for (const action of ["undo", "switch"] as const) {
      const late = store.getState().duplicateBranchRoot(node.id);
      if (action === "undo") store.getState().undoGraph();
      else store.setState({ activeSessionId: "b" });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(f.runtime.loadNodeRefs("a", late), []);
      assert.deepEqual(f.runtime.loadNodeRefs("b", late), []);
      assert.equal(store.getState().graphNodes.find((n) => n.id === late)?.data.referenceImages, undefined);
    }
  } finally {
    unsubscribe();
    if (descriptor) Object.defineProperty(globalThis, "FileReader", descriptor);
    else Reflect.deleteProperty(globalThis, "FileReader");
  }
}));

test("CAN-04 deletion undo and redo keep restored references aligned with persisted graph reloads", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore;
  store.setState({ activeSessionId: "a", activeSessionGraphVersion: 1,
    graphNodes: [{ ...node, data: { ...node.data, referenceImages: [PNG] } }] });
  f.runtime.saveNodeRefs("a", node.id, [PNG]);
  store.getState().deleteNode(node.id);
  assert.deepEqual(f.runtime.loadNodeRefs("a", node.id), []);
  assert.equal(store.getState().undoGraph(), true);
  await reopen(f);
  assert.deepEqual(store.getState().graphNodes[0]?.data.referenceImages, [PNG]);
  assert.equal(store.getState().redoGraph(), true);
  assert.deepEqual(f.runtime.loadNodeRefs("a", node.id), []);
  await reopen(f);
  assert.deepEqual(store.getState().graphNodes, []);
  assert.equal(store.getState().undoGraph(), true);
  await reopen(f);
  assert.deepEqual(store.getState().graphNodes[0]?.data.referenceImages, [PNG]);
}));
