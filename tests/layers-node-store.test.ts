import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiRequest } from "./_jobTrackingUiFixture.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * A layers node saved by an earlier version, on the real app store: the lane is closed, so the store has no run. What is left is reading an open request
 * back (reads only), stopping it, choosing a file of the result, and the copy of the node. Every request is answered by a route of the fixture.
 */

const LIMIT = { timeout: 20_000 };
const SID = "layers-session";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = (request: UiRequest) => new URL(request.url).pathname;
const sent = (f: JobTrackingUiFixture, method: string, path: string) => f.requests.filter((r) => r.method === method && pathOf(r) === path);
/** Requests to a layers route: none is ever made. */
const posts = (f: JobTrackingUiFixture) => f.requests.filter((r) => r.method === "POST" && pathOf(r).startsWith("/api/layers"));
const store = (f: JobTrackingUiFixture) => f.runtime.useAppStore.getState();
const node = (f: JobTrackingUiFixture, id = "layers") => store(f).graphNodes.find((entry) => entry.id === id)!;
const splitOf = (f: JobTrackingUiFixture, id = "layers") => node(f, id).data.split as unknown as Record<string, any>;

const baseData = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const source = (data: Record<string, unknown> = {}): GraphNode => ({ id: "src", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "src", ...baseData, serverNodeId: "src", prompt: "a parrot on a branch", imageUrl: "/generated/src.png", status: "ready", ...data } }) as unknown as GraphNode;
const layers = (data: Record<string, unknown> = {}): GraphNode => ({ id: "layers", type: "layersNode", position: { x: 300, y: 0 },
  data: { clientId: "layers", ...baseData, nodeType: "image-layers", ...data } }) as unknown as GraphNode;
const next = (): GraphNode => ({ id: "next", type: "imageNode", position: { x: 600, y: 0 }, data: { clientId: "next", ...baseData, prompt: "paint it blue" } }) as unknown as GraphNode;
const edges = (withNext = false) => [
  { id: "e1", source: "src", target: "layers", sourceHandle: "image-out", targetHandle: "source-in" },
  ...(withNext ? [{ id: "e2", source: "layers", target: "next", sourceHandle: "image-out", targetHandle: "img1" }] : []),
];

/** The history rows the server lists for a request, in the shape the layers lookup reads back. */
function rowsOf(requestId: string, prefix: string) {
  const images = [{ suffix: "base", role: "base", index: 1 }, { suffix: "l1", role: "layer", index: 2, name: "Title" }, { suffix: "l2", role: "layer", index: 3 }];
  return images.map((image) => ({ filename: `${prefix}-${image.suffix}.png`, url: `/generated/${prefix}-${image.suffix}.png`, thumb: `/generated/.thumbs/${prefix}-${image.suffix}.jpg`,
    provider: "fal", model: "seedream-5-5-layers", createdAt: 5, sessionId: SID, requestId, sequenceId: `lyr_${prefix}`, sequenceIndex: image.index,
    sequenceTotalRequested: 3, sequenceTotalReturned: 3, sequenceStatus: "complete",
    layer: { role: image.role, zIndex: image.index - 1, sourceFilename: "src.png", maxImages: 10, requestedSize: "auto", textRecognition: false, ...(image.name ? { name: image.name } : {}) } }));
}

type Saved = { nodes: Array<{ id: string; data: Record<string, any> }>; edges: unknown[] };
function prepare(f: JobTrackingUiFixture, nodes: GraphNode[], graphEdges: unknown[] = edges()) {
  const saved: Saved[] = [];
  f.route("GET", "/api/history", () => json({ items: [] }));
  f.route("GET", "/api/inflight", () => json({ jobs: [], terminalJobs: [] }));
  f.route("PUT", "/api/sessions/" + SID + "/graph", (request) => {
    saved.push(request.body as Saved);
    return json({ graphVersion: saved.length + 1 });
  });
  f.runtime.ensureConnected(); f.openStream();
  f.runtime.useAppStore.setState({ locale: "en", graphNodes: nodes, graphEdges: graphEdges as never, activeSessionId: SID, activeSessionGraphVersion: 1, sessionLoading: false });
  return { saved };
}

test("cancel asks the server to stop the request a saved node left open; nothing is sent to any layers route", LIMIT, () => withJobTrackingUi(async (f) => {
  const open = { engine: "kie-layers", state: "running", requestId: "layers_open", source: { filename: "src.png" }, items: [], pick: null };
  prepare(f, [source(), layers({ split: open, status: "pending" })]);
  f.route("DELETE", "/api/inflight/layers_open", () => json({ ok: true, canceled: true }));
  await f.track(store(f).cancelLayersNode("layers"));
  assert.equal(sent(f, "DELETE", "/api/inflight/layers_open").length, 1);
  assert.equal(posts(f).length, 0);
}));

test("a reopened graph whose request was open reads it back (reads only): found, it settles; not found, it is in doubt and nothing is sent", LIMIT, () => withJobTrackingUi(async (f) => {
  const open = { engine: "kie-layers", state: "submitting", requestId: "layers_open", source: { filename: "src.png" }, items: [], pick: null };
  prepare(f, [source(), layers({ split: open, status: "empty" })]);
  f.route("POST", "/api/inflight/layers_open/resume", () => json({ ok: true }));
  f.route("GET", "/api/history", () => json({ items: [] }));
  await f.track(store(f).checkLayersNode("layers"));
  assert.deepEqual([splitOf(f).state, splitOf(f).requestId, node(f).data.status], ["doubt", "layers_open", "error"]);
  assert.equal(posts(f).length, 0);
  // Back to "running": what the server finished meanwhile is found by the same request id.
  f.runtime.useAppStore.setState({ graphNodes: [source(), layers({ split: { ...open, state: "running" } })] as never });
  f.route("GET", "/api/history", () => json({ items: rowsOf("layers_open", "o") }));
  await f.track(store(f).checkLayersNode("layers"));
  assert.deepEqual([splitOf(f).state, node(f).data.serverNodeId, node(f).data.status, posts(f).length], ["ready", "o-base", "ready", 0]);
  assert.deepEqual(sent(f, "POST", "/api/inflight/layers_open/resume").length, 2);
}));

test("choosing a file hands that file on: its stem and URL together, the nodes after it follow; a file the result does not list is refused", LIMIT, () => withJobTrackingUi(async (f) => {
  const items = ["base", "l1"].map((suffix, index) => ({ filename: `a-${suffix}.png`, url: `/generated/a-${suffix}.png`, role: index === 0 ? "base" : "layer", index: index + 1 }));
  prepare(f, [source(), layers({ split: { engine: "kie-layers", state: "ready", requestId: "r", source: { filename: "src.png" }, items, pick: { filename: "a-base.png" } }, serverNodeId: "a-base", imageUrl: "/generated/a-base.png", status: "ready" }), next()], edges(true));
  store(f).pickSplitItem("layers", "a-l1.png");
  assert.deepEqual([node(f).data.serverNodeId, node(f).data.imageUrl, splitOf(f).pick, node(f, "next").data.parentServerNodeId], ["a-l1", "/generated/a-l1.png", { filename: "a-l1.png" }, "a-l1"]);
  for (const refused of ["other.png", "segments/abc/1.png", "../a-base.png", ""]) {
    store(f).pickSplitItem("layers", refused);
    assert.deepEqual([splitOf(f).pick, node(f).data.serverNodeId], [{ filename: "a-l1.png" }, "a-l1"], `refused: ${refused || "(empty)"}`);
  }
  // While the request is open the node hands on what it had; choosing is not allowed.
  f.runtime.useAppStore.setState({ graphNodes: store(f).graphNodes.map((entry) => entry.id === "layers" ? { ...entry, data: { ...entry.data, split: { ...splitOf(f), state: "running" } } } : entry) as never });
  store(f).pickSplitItem("layers", "a-base.png");
  assert.equal(splitOf(f).pick.filename, "a-l1.png");
  assert.equal(f.requests.filter((r) => r.method !== "GET").length, 0, "choosing is free: nothing is asked of any server");
}));

test("a result found after the user opened another session goes to the history and touches nothing of the new graph", LIMIT, () => withJobTrackingUi(async (f) => {
  const open = { engine: "kie-layers", state: "running", requestId: "layers_open", source: { filename: "src.png" }, items: [], pick: null };
  prepare(f, [source(), layers({ split: open, status: "pending" })]);
  f.route("POST", "/api/inflight/layers_open/resume", () => json({ ok: true }));
  const reading = f.defer<Response>();
  f.route("GET", "/api/history", () => reading.promise);
  const check = f.track(store(f).checkLayersNode("layers"));
  const other = layers();
  f.runtime.useAppStore.setState({ activeSessionId: "other", graphNodes: [other] as never, graphEdges: [] });
  reading.resolve(json({ items: rowsOf("layers_open", "x") }));
  await check;
  assert.deepEqual(node(f).data, other.data);
  assert.deepEqual(store(f).history.slice(0, 3).map((item) => item.filename), ["x-base.png", "x-l1.png", "x-l2.png"]);
}));

test("the copy of a split node carries no request and no result", LIMIT, async () => {
  const done = { engine: "kie-layers", state: "ready", requestId: "r", source: { filename: "src.png" }, items: [{ filename: "a-base.png", url: "/generated/a-base.png", role: "base", index: 1 }], pick: { filename: "a-base.png" } };
  const original = layers({ split: done, serverNodeId: "a-base", imageUrl: "/generated/a-base.png", status: "ready", maxImages: 20 });
  const { sanitizeNodeData } = await import("../ui/src/lib/nodeClipboard.ts");
  const copy = sanitizeNodeData(original.data);
  assert.deepEqual([copy.split, copy.serverNodeId, copy.imageUrl, copy.maxImages], [undefined, null, null, 20], "the settings are kept, the run is not");
});
