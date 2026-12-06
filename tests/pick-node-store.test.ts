import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiDeferred, type UiRequest } from "./_jobTrackingUiFixture.ts";
import { loadUiModule } from "./_renderUi.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * Choosing a result for a pick node (image.pick) on the real app store. A layers result is a flat library file: the click is a write and no request goes out.
 * A segment result is a cut-out in the library's `segments/` folder: the click copies it once (POST /api/segments/promote: free, local) and binds that copy.
 * Nothing else moves a pick node to another file, and an undo or a copy never binds one to a result it was not bound to. Every answer is a route of the fixture
 * and every wait a gate the test holds, so nothing reaches a provider and nothing waits on a clock.
 */

const LIMIT = { timeout: 20_000 };
const SID = "pick-session";
const HASH = "ab".repeat(32);
const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = (request: UiRequest) => new URL(request.url).pathname;
const store = (f: JobTrackingUiFixture) => f.runtime.useAppStore.getState();
const node = (f: JobTrackingUiFixture, id = "P") => store(f).graphNodes.find((entry) => entry.id === id)!;
const data = (f: JobTrackingUiFixture, id = "P") => node(f, id).data as unknown as Record<string, any>;
const toasts = (f: JobTrackingUiFixture) => store(f).toastLog.map((entry) => entry.message);
const tr = (f: JobTrackingUiFixture, key: string) => f.runtime.translate("en", key);
/** Every request that is not the graph's own save or a history read. */
const outbound = (f: JobTrackingUiFixture) => f.requests.filter((r) => !pathOf(r).startsWith("/api/sessions/") && pathOf(r) !== "/api/history" && pathOf(r) !== "/api/inflight");
const promotes = (f: JobTrackingUiFixture) => f.requests.filter((r) => r.method === "POST" && pathOf(r) === "/api/segments/promote");

const baseData = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const mk = (id: string, type: string, extra: Record<string, unknown>): GraphNode => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, ...baseData, ...extra } }) as unknown as GraphNode;

const LAYER_ITEMS = [
  { filename: "base_1.png", url: "/generated/base_1.png", role: "base", index: 1 },
  { filename: "layer_2.png", url: "/generated/layer_2.png", role: "layer", index: 2 },
  { filename: "layer_3.png", url: "/generated/layer_3.png", role: "layer", index: 3 },
];
const layers = (split: Record<string, unknown> | null = {}): GraphNode => mk("S", "layersNode", { nodeType: "image-layers",
  ...(split === null ? {} : { split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, pick: null, items: LAYER_ITEMS, ...split } }) });
const cut = (index: number, hash = HASH) => ({ filename: `segments/${hash}/${index}.png`, url: `/generated/segments/${hash}/${index}.png`, role: "segment", index, name: `piece ${index}` });
const segments = (extra: Record<string, unknown> = {}): GraphNode => mk("S", "segmentNode", { nodeType: "image-segment",
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "src.png" }, sourceHash: HASH, pick: null, items: [cut(1), cut(2), cut(3)], ...extra } });
const pick = (extra: Record<string, unknown> = {}): GraphNode => mk("P", "pickNode", { nodeType: "image-pick", pickIndex: null, ...extra });
const gen = (): GraphNode => mk("G", "imageNode", { prompt: "paint it blue" });
const WIRES = [
  { id: "l", source: "S", target: "P", sourceHandle: "images-out", targetHandle: "images-in" },
  { id: "g", source: "P", target: "G", sourceHandle: "image-out", targetHandle: "img1" },
];
const promoted = (index: number, hash = HASH) => ({ filename: `seg_${hash}_${index}.png`, url: `/generated/seg_${hash}_${index}.png`, stem: `seg_${hash}_${index}`, index, name: `piece ${index}`, created: true });
const answerPromote = (f: JobTrackingUiFixture) => f.route("POST", "/api/segments/promote", (request) => json(promoted(Number(/\/(\d+)\.png$/.exec((request.body as { file: string }).file)![1])), 201));

function prepare(f: JobTrackingUiFixture, nodes: GraphNode[], graphEdges: unknown[] = WIRES) {
  f.route("GET", "/api/history", () => json({ items: [] }));
  f.route("GET", "/api/inflight", () => json({ jobs: [], terminalJobs: [] }));
  f.route("PUT", "/api/sessions/" + SID + "/graph", () => json({ graphVersion: 2 }));
  f.runtime.ensureConnected(); f.openStream();
  f.runtime.useAppStore.setState({ locale: "en", graphNodes: nodes, graphEdges: graphEdges as never, activeSessionId: SID, activeSessionGraphVersion: 1, sessionLoading: false });
  // The canvas derives the output of every pick node when it loads a graph (and after every change); do the same for the one the test starts from.
  store(f).setGraphNodes(nodes);
}
const setUpstream = (f: JobTrackingUiFixture, replacement: GraphNode) => store(f).setGraphNodes(store(f).graphNodes.map((entry) => entry.id === replacement.id ? replacement : entry));

test("a layers result is chosen by a write: the criterion, the binding and the output together, the node after it follows, and no request goes out", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick(), gen()]);
  assert.deepEqual([data(f).serverNodeId, data(f).status, data(f, "G").parentServerNodeId], [null, "empty", null], "nothing is handed on until a result is chosen");
  const before = store(f).graphHistoryPast.length;
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual([data(f).pickIndex, data(f).pickBinding, data(f).serverNodeId, data(f).imageUrl, data(f).status, data(f).pendingPhase],
    [2, { filename: "layer_2.png", requestId: "r1" }, "layer_2", "/generated/layer_2.png", "ready", null]);
  assert.equal(data(f, "G").parentServerNodeId, "layer_2", "a node after it reads the file as it reads any node's result");
  assert.equal(store(f).graphHistoryPast.length, before + 1, "one step for undo");
  assert.deepEqual(outbound(f), [], "nothing was asked of anyone");
  // The same file again changes nothing, not even the undo history; another one is another choice.
  await f.track(store(f).choosePickItem("P", 2));
  assert.equal(store(f).graphHistoryPast.length, before + 1);
  await f.track(store(f).choosePickItem("P", 3));
  assert.deepEqual([data(f).pickIndex, data(f).serverNodeId, data(f, "G").parentServerNodeId, store(f).graphHistoryPast.length], [3, "layer_3", "layer_3", before + 2]);
  // An item the result does not have, and a node that is no pick node, are not choices.
  await f.track(store(f).choosePickItem("P", 9));
  await f.track(store(f).choosePickItem("G", 1));
  assert.deepEqual([data(f).pickIndex, store(f).graphHistoryPast.length, outbound(f).length], [3, before + 2, 0]);
}));

test("two pick nodes of one result hand on two different files, and each node after one reads its own", LIMIT, () => withJobTrackingUi(async (f) => {
  const second = { ...pick(), id: "P2", data: { ...pick().data, clientId: "P2" } } as GraphNode;
  const g2 = { ...gen(), id: "G2", data: { ...gen().data, clientId: "G2" } } as GraphNode;
  prepare(f, [layers(), pick(), second, gen(), g2], [...WIRES,
    { id: "l2", source: "S", target: "P2", sourceHandle: "images-out", targetHandle: "images-in" }, { id: "g2", source: "P2", target: "G2", sourceHandle: "image-out", targetHandle: "img1" }]);
  await f.track(store(f).choosePickItem("P", 2));
  await f.track(store(f).choosePickItem("P2", 3));
  assert.deepEqual([data(f, "G").parentServerNodeId, data(f, "G2").parentServerNodeId], ["layer_2", "layer_3"]);
  assert.equal(outbound(f).length, 0);
}));

test("a choice that cannot be made is dropped: no session, a graph being loaded, no upstream, a request still running", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick(), gen()]);
  const before = store(f).graphHistoryPast.length;
  f.runtime.useAppStore.setState({ sessionLoading: true });
  await f.track(store(f).choosePickItem("P", 2));
  f.runtime.useAppStore.setState({ sessionLoading: false, activeSessionId: null });
  await f.track(store(f).choosePickItem("P", 2));
  f.runtime.useAppStore.setState({ activeSessionId: SID });
  for (const state of ["submitting", "running"]) {
    setUpstream(f, layers({ state }));
    await f.track(store(f).choosePickItem("P", 2));
  }
  setUpstream(f, layers(null));
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId, store(f).graphHistoryPast.length, outbound(f).length], [null, null, before, 0]);
  // No edge: the node has no upstream.
  prepare(f, [layers(), pick()], []);
  await f.track(store(f).choosePickItem("P", 2));
  assert.equal(data(f).pickBinding ?? null, null);
}));

test("a segment result is copied into the library once and the copy is what the pick binds; the same cut-out again needs no copy", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [segments(), pick(), gen()]);
  answerPromote(f);
  const before = store(f).graphHistoryPast.length;
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual(promotes(f).map((r) => r.body), [{ source: "src.png", file: `segments/${HASH}/2.png`, sessionId: SID }]);
  assert.deepEqual([data(f).pickIndex, data(f).pickBinding, data(f).serverNodeId, data(f).imageUrl, data(f).status, data(f).pendingPhase],
    [2, { filename: `seg_${HASH}_2.png`, requestId: null }, `seg_${HASH}_2`, `/generated/seg_${HASH}_2.png`, "ready", null]);
  assert.equal(data(f, "G").parentServerNodeId, `seg_${HASH}_2`);
  assert.ok(store(f).history.some((item) => item.filename === `seg_${HASH}_2.png`), "the copy is in the history");
  assert.equal(store(f).graphHistoryPast.length, before + 1);
  await f.track(store(f).choosePickItem("P", 2));
  assert.equal(promotes(f).length, 1, "already the one handed on: no second copy");
  await f.track(store(f).choosePickItem("P", 3));
  assert.deepEqual([promotes(f).length, data(f, "G").parentServerNodeId], [2, `seg_${HASH}_3`]);
  assert.equal(f.requests.filter((r) => pathOf(r) === "/api/segments").length, 0, "choosing never reaches the cloud");
  assert.deepEqual(outbound(f).filter((r) => pathOf(r) !== "/api/segments/promote"), []);
}));

test("a copy that fails leaves the pick as it was; an answer that names no flat file is a failure; a second click while one is being copied is ignored", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [segments(), pick(), gen()]);
  f.route("POST", "/api/segments/promote", () => json({ code: "SEGMENT_NOT_FOUND" }, 404));
  await f.track(store(f).choosePickItem("P", 1));
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId, data(f).status, data(f).pendingPhase], [null, null, "empty", null]);
  assert.equal(toasts(f).at(-1), tr(f, "pickNode.fail.promote"));
  assert.notEqual(tr(f, "pickNode.fail.promote"), "pickNode.fail.promote", "the words exist");
  f.route("POST", "/api/segments/promote", () => json({ filename: "segments/x/1.png", url: "/generated/segments/x/1.png" }));
  await f.track(store(f).choosePickItem("P", 1));
  assert.deepEqual([data(f).pickBinding ?? null, promotes(f).length], [null, 2]);
  const open: UiDeferred<Response> = f.defer<Response>();
  f.route("POST", "/api/segments/promote", () => open.promise);
  const first = f.track(store(f).choosePickItem("P", 1));
  assert.deepEqual([data(f).pendingPhase, data(f).status], ["promote", "pending"], "a copy under way reads as pending");
  await f.track(store(f).choosePickItem("P", 2));
  assert.equal(promotes(f).length, 3, "the second click was not sent");
  open.resolve(json(promoted(1), 201));
  await first;
  assert.deepEqual([data(f).pickIndex, data(f).pickBinding, data(f).pendingPhase, data(f).status], [1, { filename: `seg_${HASH}_1.png`, requestId: null }, null, "ready"]);
}));

test("a copy's answer binds only the result it was asked for: a replaced result, a removed pick or another graph drops it", LIMIT, () => withJobTrackingUi(async (f) => {
  const gate = async (change: () => void) => {
    const open: UiDeferred<Response> = f.defer<Response>();
    f.route("POST", "/api/segments/promote", () => open.promise);
    const run = f.track(store(f).choosePickItem("P", 2));
    change();
    open.resolve(json(promoted(2), 201));
    await run;
  };
  prepare(f, [segments(), pick(), gen()]);
  const other = "cd".repeat(32);
  await gate(() => setUpstream(f, segments({ sourceHash: other, items: [cut(1, other), cut(2, other)] })));
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId, data(f).pendingPhase, data(f).status], [null, null, null, "empty"], "the result was replaced while the copy was made");
  prepare(f, [segments(), pick(), gen()]);
  await gate(() => store(f).setGraphNodes(store(f).graphNodes.filter((entry) => entry.id !== "P")));
  assert.equal(store(f).graphNodes.some((entry) => entry.id === "P"), false);
  prepare(f, [segments(), pick(), gen()]);
  await gate(() => store(f).setGraphEdges(store(f).graphEdges.filter((edge) => edge.id !== "l")));
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId], [null, null], "the pick was cut off from the result");
  prepare(f, [segments(), pick(), gen()]);
  await gate(() => f.runtime.useAppStore.setState({ activeSessionId: "another" }));
  assert.equal(toasts(f).includes(tr(f, "pickNode.fail.promote")), false, "an answer for another graph is dropped without a word");
  f.runtime.useAppStore.setState({ activeSessionId: SID });
  assert.equal(data(f).pickBinding ?? null, null);
}));

test("a segment result that is not finished has nothing to copy from: no request, no pick", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [segments({ state: "running" }), pick()], WIRES.slice(0, 1));
  answerPromote(f);
  await f.track(store(f).choosePickItem("P", 2));
  prepare(f, [segments({ source: null }), pick()], WIRES.slice(0, 1));
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual([promotes(f).length, data(f).pickBinding ?? null], [0, null]);
}));

test("undo and redo take the choice back and forth, and an undo never binds a pick to a result it was not made for", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick({ pickIndex: 2 }), gen()]);
  assert.equal(data(f).serverNodeId, null, "an authored criterion with no binding hands nothing on");
  await f.track(store(f).choosePickItem("P", 2));
  assert.equal(data(f, "G").parentServerNodeId, "layer_2");
  assert.equal(store(f).undoGraph(), true);
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId, data(f, "G").parentServerNodeId, data(f).pickIndex], [null, null, null, 2], "the choice is taken back");
  assert.equal(store(f).redoGraph(), true);
  assert.deepEqual([data(f).pickBinding, data(f).serverNodeId, data(f, "G").parentServerNodeId], [{ filename: "layer_2.png", requestId: "r1" }, "layer_2", "layer_2"]);
  // The upstream ran again meanwhile (new request, new files): the old choice is out of date and stays empty, and an undo to before the choice does not bind it to the new result.
  setUpstream(f, layers({ requestId: "r2", items: LAYER_ITEMS.map((item) => ({ ...item, filename: item.filename.replace(".png", "_b.png") })) }));
  assert.deepEqual([data(f).serverNodeId, data(f, "G").parentServerNodeId], [null, null], "out of date: nothing is handed on");
  assert.equal(store(f).undoGraph(), true);
  assert.deepEqual([data(f).pickBinding ?? null, data(f).serverNodeId, data(f, "G").parentServerNodeId], [null, null, null], "an undo to before the choice binds nothing to the new result");
  assert.equal(outbound(f).length, 0);
}));

test("undo and redo after a segment choice leave the pick ready: the copy that was under way is never part of a snapshot", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [segments(), pick(), gen()]);
  answerPromote(f);
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual([data(f).status, data(f).pendingPhase], ["ready", null]);
  assert.equal(store(f).undoGraph(), true);
  assert.deepEqual([data(f).status, data(f).pendingPhase, data(f).pendingStartedAt ?? null, data(f).pickBinding ?? null, data(f).serverNodeId], ["empty", null, null, null, null], "the choice is taken back and nothing waits");
  assert.equal(store(f).redoGraph(), true);
  assert.deepEqual([data(f).status, data(f).pendingPhase, data(f).pendingStartedAt ?? null, data(f).serverNodeId, data(f, "G").parentServerNodeId], ["ready", null, null, `seg_${HASH}_2`, `seg_${HASH}_2`]);
  // Free to choose again after either step: the grid is not held by a phase that is over.
  assert.equal(store(f).undoGraph(), true);
  await f.track(store(f).choosePickItem("P", 3));
  assert.deepEqual([data(f).pickIndex, data(f).status, data(f).serverNodeId], [3, "ready", `seg_${HASH}_3`]);
}));

test("a pick that is out of date is bound again by the same click on its own number, and only by a click", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick(), gen()]);
  await f.track(store(f).choosePickItem("P", 2));
  const second = LAYER_ITEMS.map((item) => ({ ...item, filename: item.filename.replace(".png", "_b.png"), url: item.url.replace(".png", "_b.png") }));
  setUpstream(f, layers({ requestId: "r2", items: second }));
  assert.deepEqual([data(f).pickIndex, data(f).pickBinding.filename, data(f).serverNodeId], [2, "layer_2.png", null], "the criterion stays, the old file is no longer the result's, nothing is handed on");
  await f.track(store(f).choosePickItem("P", data(f).pickIndex));
  assert.deepEqual([data(f).pickBinding, data(f).serverNodeId, data(f, "G").parentServerNodeId], [{ filename: "layer_2_b.png", requestId: "r2" }, "layer_2_b", "layer_2_b"]);
  assert.equal(outbound(f).length, 0, "again: free");
}));

test("a request that fails keeps the old result, and a pick bound to it keeps handing it on", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick(), gen()]);
  await f.track(store(f).choosePickItem("P", 3));
  setUpstream(f, layers({ state: "failed", requestId: null, code: "KIE_FAILED" }));
  assert.deepEqual([data(f).serverNodeId, data(f, "G").parentServerNodeId], ["layer_3", "layer_3"]);
  setUpstream(f, layers({ state: "running", requestId: "r2" }));
  assert.equal(data(f).serverNodeId, "layer_3", "while the next request runs, the old result is still the one the pick was made from");
}));

interface Clip {
  copy(nodes: unknown[], edges: unknown[]): { nodes: any[]; edges: any[] } | null;
  paste(graph: { nodes: unknown[]; edges: unknown[] }, clip: unknown): { nodes: any[]; edges: any[] };
}
const loadClip = () => loadUiModule<Clip>(`
  import { copySelection, buildPaste } from "./ui/src/lib/nodeClipboard";
  export const copy = (nodes, edges) => copySelection({ nodes, edges });
  export const paste = (graph, clip) => { let n = 0; return buildPaste(graph, clip, () => "copy" + (++n), { x: 40, y: 40 }); };`);

test("a copied pick node keeps its criterion and loses its binding and its output; wired to the result again it needs one click", LIMIT, () => withJobTrackingUi(async (f) => {
  const clip = await loadClip();
  prepare(f, [layers(), pick(), gen()]);
  await f.track(store(f).choosePickItem("P", 2));
  const selected = store(f).graphNodes.map((entry) => entry.id === "P" ? { ...entry, selected: true } : entry);
  const copied = clip.copy(selected, store(f).graphEdges)!;
  const pasted = clip.paste({ nodes: store(f).graphNodes, edges: store(f).graphEdges }, copied);
  const made = pasted.nodes.at(-1)!;
  assert.deepEqual([made.data.pickIndex, made.data.pickBinding ?? null, made.data.serverNodeId, made.data.imageUrl, made.data.status], [2, null, null, null, "empty"]);
  assert.equal(pasted.edges.length, store(f).graphEdges.length, "the copy came without its edges");
  const wired = [...pasted.edges, { id: "l3", source: "S", target: made.id, sourceHandle: "images-out", targetHandle: "images-in" }];
  f.runtime.useAppStore.setState({ graphNodes: pasted.nodes, graphEdges: wired });
  store(f).setGraphNodes(pasted.nodes);
  assert.equal(data(f, made.id).serverNodeId, null, "wired to the same result it still hands nothing on: it was never bound");
  await f.track(store(f).choosePickItem(made.id, 2));
  assert.deepEqual([data(f, made.id).serverNodeId, data(f, made.id).pickBinding], ["layer_2", { filename: "layer_2.png", requestId: "r1" }]);
  assert.equal(outbound(f).length, 0, "no new bill: the file was made already");
}));

const second = (id: string, extra: Record<string, unknown> = {}): GraphNode => ({ ...pick(extra), id, data: { ...pick(extra).data, clientId: id } }) as GraphNode;
const wireTo = (id: string) => ({ id: `w-${id}`, source: "S", target: id, sourceHandle: "images-out", targetHandle: "images-in" });
const renewed = (state: Record<string, unknown> = {}) => layers({ requestId: "r2", items: LAYER_ITEMS.map((item) => ({ ...item, filename: item.filename.replace(".png", "_b.png"), url: item.url.replace(".png", "_b.png") })), ...state });

test("a choice that is dropped without the user having a way to know says why; one dropped because the node is busy says nothing", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [layers(), pick(), gen()]);
  const seen = () => toasts(f).length;
  let mark = seen();
  // The workflow is still opening, or there is none yet: the click cannot be acted on.
  f.runtime.useAppStore.setState({ sessionLoading: true });
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual(toasts(f).slice(mark), [tr(f, "pickNode.toast.notReady")]);
  f.runtime.useAppStore.setState({ sessionLoading: false, activeSessionId: null });
  mark = seen();
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual(toasts(f).slice(mark), [tr(f, "pickNode.toast.notReady")]);
  f.runtime.useAppStore.setState({ activeSessionId: SID });
  // The result no longer lists that item.
  mark = seen();
  await f.track(store(f).choosePickItem("P", 9));
  assert.deepEqual(toasts(f).slice(mark), [tr(f, "pickNode.toast.resultGone")]);
  // A cut-out whose result remembers no source picture cannot be copied.
  prepare(f, [segments({ source: null }), pick()], WIRES.slice(0, 1));
  answerPromote(f);
  mark = seen();
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual([toasts(f).slice(mark), promotes(f).length], [[tr(f, "pickNode.toast.noSourcePicture")], 0]);
  for (const key of ["notReady", "resultGone", "noSourcePicture"]) assert.notEqual(tr(f, `pickNode.toast.${key}`), `pickNode.toast.${key}`, "the words exist");
  // Busy: the request is running, nothing is said (the node's own line says it), and no request goes out.
  prepare(f, [layers({ state: "running" }), pick()], WIRES.slice(0, 1));
  mark = seen();
  await f.track(store(f).choosePickItem("P", 2));
  assert.deepEqual(toasts(f).slice(mark), []);
}));

test("use the earlier picks again: every stale pick of a layers result is chosen again on its own number, in one undo step, and the others are left alone", LIMIT, () => withJobTrackingUi(async (f) => {
  const picks = [pick(), second("P2"), second("P3"), second("P4")];
  prepare(f, [layers(), ...picks, gen()], [WIRES[0]!, wireTo("P2"), wireTo("P3"), wireTo("P4"), WIRES[1]!]);
  await f.track(store(f).choosePickItem("P", 2));
  await f.track(store(f).choosePickItem("P2", 3));
  // P3 was set to a number and never chosen on this result (unbound), P4 to a number the new result will not have.
  store(f).setGraphNodes(store(f).graphNodes.map((entry) => entry.id === "P3" ? { ...entry, data: { ...entry.data, pickIndex: 2 } } : entry.id === "P4" ? { ...entry, data: { ...entry.data, pickIndex: 3 } } : entry));
  setUpstream(f, renewed({ items: LAYER_ITEMS.slice(0, 2).map((item) => ({ ...item, filename: item.filename.replace(".png", "_b.png"), url: item.url.replace(".png", "_b.png") })) }));
  assert.deepEqual(["P", "P2", "P3", "P4"].map((id) => [data(f, id).serverNodeId]), [[null], [null], [null], [null]], "after the new run none of them hands anything on");
  const before = store(f).graphHistoryPast.length, mark = toasts(f).length;
  await f.track(store(f).rebindStalePicks("S"));
  // P (2) and P3 (2) are chosen again; P2 was on 3, which the new result lacks, and P4 likewise: they need the user's own choice.
  assert.deepEqual(["P", "P2", "P3", "P4"].map((id) => data(f, id).serverNodeId), ["layer_2_b", null, "layer_2_b", null]);
  assert.equal(data(f, "G").parentServerNodeId, "layer_2_b", "the node after one follows");
  assert.equal(store(f).graphHistoryPast.length, before + 1, "one undo step for the whole group");
  assert.deepEqual(toasts(f).slice(mark), [f.runtime.translate("en", "pickNode.toast.reboundAll", { count: 2 })]);
  assert.equal(outbound(f).length, 0, "free: no request");
  assert.equal(store(f).undoGraph(), true);
  assert.deepEqual(["P", "P3"].map((id) => data(f, id).serverNodeId), [null, null], "one undo takes both back");
  // Nothing left to choose again: no step, no word.
  await f.track(store(f).rebindStalePicks("S"));
  await f.track(store(f).rebindStalePicks("S"));
  const quiet = store(f).graphHistoryPast.length, said = toasts(f).length;
  await f.track(store(f).rebindStalePicks("S"));
  assert.deepEqual([store(f).graphHistoryPast.length, toasts(f).length], [quiet, said]);
}));

test("use the earlier picks again on a segment result copies each cut-out one after the other, and is not offered while the node runs", LIMIT, () => withJobTrackingUi(async (f) => {
  const picks = [pick(), second("P2")];
  prepare(f, [segments(), ...picks, gen()], [WIRES[0]!, wireTo("P2"), WIRES[1]!]);
  // The copy's name carries the hash of the picture's result, as the server's does.
  f.route("POST", "/api/segments/promote", (request) => {
    const [, hash, index] = /^segments\/([0-9a-f]+)\/(\d+)\.png$/.exec((request.body as { file: string }).file)!;
    return json(promoted(Number(index), hash), 201);
  });
  await f.track(store(f).choosePickItem("P", 1));
  await f.track(store(f).choosePickItem("P2", 3));
  const other = "cd".repeat(32);
  setUpstream(f, segments({ sourceHash: other, items: [cut(1, other), cut(2, other), cut(3, other)] }));
  const ui = await loadUiModule<{ stale(nodes: unknown[], edges: unknown[], id: string): Array<{ id: string; index: number }> }>(`
    import { stalePicksOf } from "./ui/src/lib/pickRebind";
    export const stale = (nodes, edges, id) => stalePicksOf(nodes, edges, id);`);
  assert.deepEqual(ui.stale(store(f).graphNodes, store(f).graphEdges, "S"), [{ id: "P", index: 1 }, { id: "P2", index: 3 }]);
  setUpstream(f, segments({ state: "running", sourceHash: other, items: [cut(1, other)] }));
  assert.deepEqual(ui.stale(store(f).graphNodes, store(f).graphEdges, "S"), [], "a running request lists its old result: nothing is offered");
  setUpstream(f, segments({ sourceHash: other, items: [cut(1, other), cut(2, other), cut(3, other)] }));
  const promotedBefore = promotes(f).length;
  await f.track(store(f).rebindStalePicks("S"));
  assert.deepEqual(promotes(f).slice(promotedBefore).map((r) => (r.body as { file: string }).file), [`segments/${other}/1.png`, `segments/${other}/3.png`], "one copy per pick, in the order of the nodes");
  assert.deepEqual([data(f).serverNodeId, data(f, "P2").serverNodeId, data(f).pendingPhase, data(f, "P2").pendingPhase], [`seg_${other}_1`, `seg_${other}_3`, null, null]);
}));
