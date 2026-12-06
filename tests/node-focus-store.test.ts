import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  FOLLOW_AFTER_PAN_MS, addRootNodeImpl, centeredViewport, createRootNodeFromHistoryItemImpl, selectOnly, shouldFollow, useNodeFocus,
} from "../ui/src/store/storeGraphNodeFocus.ts";
import type { AppState, GraphNode, ImageNodeData } from "../ui/src/store/storeTypes.ts";
import type { ClientNodeId } from "../ui/src/lib/graph.ts";

/** Where the workflow canvas looks (plan v2 M10, D.4): the clock and the sizes are handed in, so nothing here waits or needs a page. */

const data = (id: string): ImageNodeData => ({ clientId: id as ClientNodeId, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null });
const node = (id: string, selected = false): GraphNode => ({ id, type: "imageNode", position: { x: 0, y: 0 }, selected, data: data(id) });

beforeEach(() => useNodeFocus.setState({ request: null, lastPanAt: null, panning: false }));

describe("shouldFollow: a run's end does not pull the view away from a person who just moved it", () => {
  const NOW = 100_000;
  it("always follows a node the person just added", () => {
    assert.equal(shouldFollow("added", { now: NOW, lastPanAt: NOW - 10, panning: true }), true);
  });
  it("follows a finished or failed run when the canvas has been left alone", () => {
    assert.equal(shouldFollow("done", { now: NOW, lastPanAt: null, panning: false }), true);
    assert.equal(shouldFollow("error", { now: NOW, lastPanAt: NOW - FOLLOW_AFTER_PAN_MS, panning: false }), true, "the window is over exactly at its length");
  });
  it("does not follow while the person is moving the canvas, or within the window after", () => {
    assert.equal(shouldFollow("done", { now: NOW, lastPanAt: null, panning: true }), false);
    assert.equal(shouldFollow("error", { now: NOW, lastPanAt: NOW - FOLLOW_AFTER_PAN_MS + 1, panning: false }), false);
    assert.equal(shouldFollow("done", { now: NOW, lastPanAt: NOW - 1, panning: false }), false);
  });
  it("takes the window as an argument", () => {
    assert.equal(shouldFollow("done", { now: NOW, lastPanAt: NOW - 500, panning: false }, 400), true);
    assert.equal(shouldFollow("done", { now: NOW, lastPanAt: NOW - 300, panning: false }, 400), false);
  });
});

describe("the focus store", () => {
  it("keeps one request, takes it by its sequence and leaves a newer one", () => {
    const store = useNodeFocus.getState();
    store.ask("a", "added", 1);
    const first = useNodeFocus.getState().request!;
    store.ask("b", "done", 2);
    const second = useNodeFocus.getState().request!;
    assert.notEqual(first.seq, second.seq);
    useNodeFocus.getState().take(first.seq);
    assert.equal(useNodeFocus.getState().request?.clientId, "b", "an old take does not remove the newer request");
    useNodeFocus.getState().take(second.seq);
    assert.equal(useNodeFocus.getState().request, null);
  });
  it("records the end of the person's own move with the clock it is given", () => {
    useNodeFocus.getState().panStart();
    assert.equal(useNodeFocus.getState().panning, true);
    useNodeFocus.getState().panEnd(5_000);
    assert.deepEqual([useNodeFocus.getState().panning, useNodeFocus.getState().lastPanAt], [false, 5_000]);
  });
});

describe("centeredViewport", () => {
  const frame = { width: 1000, height: 700, clear: { left: 100, top: 80, right: 20, bottom: 60 } };
  it("puts the middle of the node in the middle of what the chrome leaves", () => {
    const viewport = centeredViewport({ x: 200, y: 100, width: 300, height: 200 }, 1, frame, 0.8);
    // Visible: x 100..980 (centre 540), y 80..640 (centre 360). The node's centre is (350, 200).
    assert.deepEqual(viewport, { zoom: 1, x: 540 - 350, y: 360 - 200 });
  });
  it("keeps the zoom at least at the floor", () => {
    assert.equal(centeredViewport({ x: 0, y: 0, width: 100, height: 100 }, 0.4, frame, 0.8).zoom, 0.8);
  });
  it("starts at the top-left of a node that is taller than the visible part", () => {
    const viewport = centeredViewport({ x: 50, y: 400, width: 300, height: 900 }, 1, frame, 0.8);
    assert.equal(viewport.y, 80 + 16 - 400, "its top is just under the run bar");
    assert.equal(viewport.x, 540 - 200, "and it is still centred sideways");
  });
});

describe("adding a root node selects it and asks for it to be shown", () => {
  function store(existing: GraphNode[]) {
    const state = { graphNodes: existing, provider: "openai", recordGraphHistory() {}, scheduleGraphSave() {} } as unknown as AppState;
    return { state, set: (patch: unknown) => Object.assign(state, patch), get: () => state };
  }
  it("addRootNodeImpl: the new node is the only one selected and the canvas is asked to go to it", () => {
    const s = store([node("old", true), node("older")]);
    const id = addRootNodeImpl(s.set, s.get);
    assert.deepEqual(s.state.graphNodes.filter((entry) => entry.selected).map((entry) => entry.id), [id]);
    assert.equal(s.state.graphNodes.length, 3);
    assert.deepEqual([useNodeFocus.getState().request?.clientId, useNodeFocus.getState().request?.reason], [id, "added"]);
  });
  it("a result opened as a node is selected and shown the same way", () => {
    const s = store([node("old", true)]);
    const id = createRootNodeFromHistoryItemImpl({ url: "/x.png", image: "/x.png", prompt: "p" } as never, s.set, s.get);
    assert.deepEqual(s.state.graphNodes.filter((entry) => entry.selected).map((entry) => entry.id), [id]);
    assert.equal(useNodeFocus.getState().request?.reason, "added");
  });
  it("selectOnly leaves a node that is already as asked as the same object", () => {
    const nodes = [node("a", true), node("b")];
    const next = selectOnly(nodes, "a");
    assert.equal(next[0], nodes[0]);
    assert.equal(next[1], nodes[1]);
    assert.deepEqual(selectOnly(nodes, "b").map((entry) => Boolean(entry.selected)), [false, true]);
  });
});
