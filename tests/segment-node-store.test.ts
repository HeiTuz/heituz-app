import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiDeferred, type UiRequest } from "./_jobTrackingUiFixture.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * A segment node's own run on the real app store against POST/GET /api/segments and POST /api/segments/promote: a segmentation is started only by a click and
 * only when the cloud has nothing for the picture, a graph that is opened on a saved open run only reads, and a cut-out becomes the node's output by a free copy
 * into the library. Every request is answered by a route of the fixture and every wait is a gate the test holds (the session's poll timer is the fixture's own
 * timer, run by hand), so nothing reaches the cloud and nothing waits on a clock.
 */

const LIMIT = { timeout: 20_000 };
const SID = "segment-session";
const HASH = "ab".repeat(32);
const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = (request: UiRequest) => new URL(request.url).pathname;
const sent = (f: JobTrackingUiFixture, method: string, path: string) => f.requests.filter((r) => r.method === method && pathOf(r) === path);
const posts = (f: JobTrackingUiFixture) => sent(f, "POST", "/api/segments");
const reads = (f: JobTrackingUiFixture) => sent(f, "GET", "/api/segments");
const promotes = (f: JobTrackingUiFixture) => sent(f, "POST", "/api/segments/promote");
const store = (f: JobTrackingUiFixture) => f.runtime.useAppStore.getState();
const node = (f: JobTrackingUiFixture, id = "seg") => store(f).graphNodes.find((entry) => entry.id === id)!;
const splitOf = (f: JobTrackingUiFixture, id = "seg") => node(f, id).data.split as unknown as Record<string, any>;
const toasts = (f: JobTrackingUiFixture) => store(f).toastLog.map((entry) => entry.message);
const tr = (f: JobTrackingUiFixture, key: string, vars?: Record<string, string | number>) => f.runtime.translate("en", key, vars);

const baseData = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const source = (data: Record<string, unknown> = {}): GraphNode => ({ id: "src", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "src", ...baseData, serverNodeId: "src", prompt: "a parrot on a branch", imageUrl: "/generated/src.png", status: "ready", ...data } }) as unknown as GraphNode;
const segment = (data: Record<string, unknown> = {}): GraphNode => ({ id: "seg", type: "segmentNode", position: { x: 300, y: 0 },
  data: { clientId: "seg", ...baseData, nodeType: "image-segment", ...data } }) as unknown as GraphNode;
const next = (): GraphNode => ({ id: "next", type: "imageNode", position: { x: 600, y: 0 }, data: { clientId: "next", ...baseData, prompt: "paint it blue" } }) as unknown as GraphNode;
const edges = (withNext = false) => [
  { id: "e1", source: "src", target: "seg", sourceHandle: "image-out", targetHandle: "source-in" },
  ...(withNext ? [{ id: "e2", source: "seg", target: "next", sourceHandle: "image-out", targetHandle: "img1" }] : []),
];

const piece = (index: number, name: string, extra: Record<string, unknown> = {}) =>
  ({ index, name, file: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png`, width: 40, height: 60, areaRatio: 0.2, ...extra });
/** Three cut-outs and a speck the segments panel does not show either (under a fifth of a percent of the picture). */
const READY = { state: "ready", sourceHash: HASH, items: [piece(1, "parrot"), piece(2, "branch"), piece(3, "leaf"), piece(4, "dust", { areaRatio: 0.0005 })] };
const promoted = (index: number, name: string) => ({ filename: `seg_${HASH}_${index}.png`, url: `/generated/seg_${HASH}_${index}.png`, stem: `seg_${HASH}_${index}`, index, name, created: true });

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
/** What the cloud answers to a read (GET) and to the one start (POST) of a picture. */
function cloud(f: JobTrackingUiFixture, view: { read: () => Response | Promise<Response>; start: () => Response | Promise<Response> }) {
  f.route("GET", "/api/segments", () => view.read());
  f.route("POST", "/api/segments", () => view.start());
}
const none = () => json({ state: "none", items: [] });
/** Resolves when the segments session next publishes a view: the gate for a poll's answer, which the timer's own callback does not wait for. */
const nextPublish = (f: JobTrackingUiFixture) => new Promise<void>((resolve) => { const off = f.runtime.segmentsSession.subscribe(() => { off(); resolve(); }); });
/** The session's poll of a running picture, which the fixture holds as a timer until the test runs it. */
const pollTimer = (f: JobTrackingUiFixture): number => {
  const found = [...f.timers].filter(([, timer]) => timer.delay === 1500).map(([id]) => id);
  assert.equal(found.length, 1, "one poll is waiting");
  return found[0]!;
};

test("a click reads first, starts once, and the answer's cut-outs land on the node without handing anything on yet", LIMIT, () => withJobTrackingUi(async (f) => {
  const log = prepare(f, [source(), segment(), next()], edges(true));
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual(reads(f).map((r) => new URL(r.url).searchParams.get("filename")), ["src.png"], "the cloud was asked what it has before anything was started");
  assert.deepEqual(posts(f).map((r) => r.body), [{ filename: "src.png" }]);
  assert.ok(f.requests.indexOf(reads(f)[0]!) < f.requests.indexOf(posts(f)[0]!));
  const data = node(f).data;
  assert.deepEqual([splitOf(f).state, splitOf(f).engine, splitOf(f).source, splitOf(f).sourceHash, splitOf(f).code, data.status],
    ["ready", "cloud-segment", { filename: "src.png" }, HASH, null, "ready"]);
  assert.deepEqual(splitOf(f).items.map((item: Record<string, unknown>) => [item.filename, item.role, item.index, item.name]),
    [1, 2, 3].map((n) => [`segments/${HASH}/${n}.png`, "segment", n, ["parrot", "branch", "leaf"][n - 1]]), "the count is the panel's: the speck is left out");
  assert.deepEqual([splitOf(f).pick, data.serverNodeId, data.imageUrl, node(f, "next").data.parentServerNodeId], [null, null, null, null],
    "a cut-out is in a folder: nothing is handed on until one is picked");
  assert.equal(data.pendingRequestId ?? null, null);
  assert.equal(data.recoveryRequestId ?? null, null);
  await f.track(store(f).flushGraphSave("manual"));
  assert.equal(log.saved.at(-1)!.nodes.find((entry) => entry.id === "seg")!.data.split.state, "ready", "the result is saved with the graph");
}));

test("while the run is open the graph that is saved says so, so a reopened graph knows to read and never to start", LIMIT, () => withJobTrackingUi(async (f) => {
  const log = prepare(f, [source(), segment()]);
  const open = f.defer<Response>(), received = f.defer<UiRequest>();
  f.route("GET", "/api/segments", none);
  f.route("POST", "/api/segments", (request) => { received.resolve(request); return open.promise; });
  const run = f.track(store(f).runSegmentNode("seg"));
  await received.promise;
  await f.track(store(f).flushGraphSave("manual"));
  const opened = log.saved.at(-1)!.nodes.find((entry) => entry.id === "seg")!.data;
  assert.deepEqual([opened.split.state, opened.split.source, opened.status, opened.pendingRequestId, opened.recoveryRequestId], ["running", { filename: "src.png" }, "empty", null, null]);
  open.resolve(json(READY));
  await run;
}));

test("the same picture is never segmented twice: running again after a result reads nothing new and sends nothing", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([posts(f).length, reads(f).length, splitOf(f).state, splitOf(f).items.length], [1, 1, "ready", 3]);
}));

test("a picture the cloud has a result for is read back without a start", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: () => json(READY), start: () => json({}, 500) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([posts(f).length, splitOf(f).state, splitOf(f).items.length], [0, "ready", 3]);
}));

test("a running answer is followed by the session's own poll, and the poll's result settles the node", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  let phase: "before" | "running" | "ready" = "before";
  cloud(f, { read: () => json(phase === "before" ? { state: "none", items: [] } : phase === "running" ? { state: "running", items: [] } : READY),
    start: () => { phase = "running"; return json({ state: "running", sourceHash: HASH, items: [] }, 202); } });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, node(f).data.status, posts(f).length], ["running", "pending", 1]);
  let published = nextPublish(f);
  await f.runTimer(pollTimer(f));
  await published;
  assert.deepEqual([splitOf(f).state, reads(f).length], ["running", 2], "still running after one poll: one more poll is waiting");
  phase = "ready";
  published = nextPublish(f);
  await f.runTimer(pollTimer(f));
  await published;
  assert.deepEqual([splitOf(f).state, node(f).data.status, splitOf(f).items.length, posts(f).length], ["ready", "ready", 3, 1], "the poll found it, and nothing was started again");
}));

test("the cloud's failures end the run with their own words, and a failed run is final until the next click", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json({ state: "failed", items: [], code: "CLOUD_SEGMENT_RATE_LIMITED" }, 429) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, splitOf(f).code, node(f).data.status], ["failed", "CLOUD_SEGMENT_RATE_LIMITED", "error"]);
  assert.equal(toasts(f).at(-1), tr(f, "segments.rateLimited"));
  // A failure is final until the user asks again: the next click is a new start, and it succeeds.
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, posts(f).length], ["ready", 2]);
}));

test("signed out maps to its own state: no result, no error toast, and the node waits for a sign-in", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: () => json({ state: "signedOut", items: [] }), start: () => json({ state: "signedOut", items: [] }) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, splitOf(f).code, node(f).data.status, node(f).data.serverNodeId, splitOf(f).items.length], ["signedOut", null, "error", null, 0]);
  assert.deepEqual(toasts(f), [], "being signed out is not a failure to announce");
  assert.deepEqual([reads(f).length, posts(f).length], [1, 0], "a read that found the page signed out is not followed by a start");
}));

test("a read that fails is not followed by a start: nothing is known about a job that may be running", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: () => json({ code: "SEGMENT_FAILED" }, 503), start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([reads(f).length, posts(f).length], [1, 0], "the cloud may have a job for this picture, so no second one is asked for");
  assert.deepEqual([splitOf(f).state, node(f).data.status], ["failed", "error"]);
  assert.equal(toasts(f).filter((message) => message === tr(f, "segments.failed")).length, 1, "the failure is announced once");
}));

test("two nodes of one picture clicked together send one start", LIMIT, () => withJobTrackingUi(async (f) => {
  const second = { ...segment(), id: "seg2", data: { ...segment().data, clientId: "seg2" } } as GraphNode;
  prepare(f, [source(), segment(), second], [...edges(), { id: "e3", source: "src", target: "seg2", sourceHandle: "image-out", targetHandle: "source-in" }]);
  const open = f.defer<Response>(), received = f.defer<UiRequest>();
  f.route("GET", "/api/segments", none);
  f.route("POST", "/api/segments", (request) => { received.resolve(request); return open.promise; });
  const runs = [f.track(store(f).runSegmentNode("seg")), f.track(store(f).runSegmentNode("seg2"))];
  await received.promise;
  open.resolve(json(READY));
  await Promise.all(runs);
  assert.deepEqual([posts(f).length, splitOf(f).state, splitOf(f, "seg2").state, splitOf(f, "seg2").items.length], [1, "ready", "ready", 3]);
}));

const openRun = (state: string, filename = "src.png") =>
  segment({ split: { engine: "cloud-segment", state, requestId: null, source: { filename }, items: [], pick: null }, status: "empty" });

test("a graph opened on a saved open run whose result is there settles it by reading: no start", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), openRun("running")]);
  cloud(f, { read: () => json(READY), start: () => json({}, 500) });
  await f.track(store(f).checkSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, splitOf(f).items.length, posts(f).length, reads(f).length], ["ready", 3, 0, 1]);
}));

test("a graph opened on a saved open run whose read fails ends the run without a start", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), openRun("running")]);
  cloud(f, { read: () => json({ code: "SEGMENT_FAILED" }, 503), start: () => json(READY) });
  await f.track(store(f).checkSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, posts(f).length], ["failed", 0]);
}));

test("a graph opened on a saved open run whose read finds the page signed out ends the run as signed out, without a start", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), openRun("submitting")]);
  cloud(f, { read: () => json({ state: "signedOut", items: [] }), start: () => json(READY) });
  await f.track(store(f).checkSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, posts(f).length], ["signedOut", 0]);
}));

test("a graph opened on a saved open run that is still running keeps following it by the session's poll: no start", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), openRun("submitting")]);
  cloud(f, { read: () => json({ state: "running", items: [] }), start: () => json({}, 500) });
  await f.track(store(f).checkSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, posts(f).length], ["running", 0]);
  const published = nextPublish(f);
  await f.runTimer(pollTimer(f));
  await published;
  assert.deepEqual([splitOf(f).state, posts(f).length, reads(f).length], ["running", 0, 2]);
}));

test("a saved open run the cloud knows nothing of (the server restarted) is lost, not started again; a click on an open node reads too", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), openRun("running")]);
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, splitOf(f).code, posts(f).length, reads(f).length], ["failed", "NODE_SEGMENT_LOST", 0, 1], "a click on an open run is a read, and a lost run is shown as lost");
  assert.equal(toasts(f).at(-1), tr(f, "segmentNode.fail.lost"));
  // Only a new click starts it again.
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, posts(f).length], ["ready", 1]);
}));

test("a run that is lost while it was being followed is lost too, and an open run saved with no picture is lost without a request", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  let phase = "start";
  cloud(f, { read: () => json(phase === "start" ? { state: "none", items: [] } : phase === "gone" ? { state: "none", items: [] } : READY), start: () => json({ state: "running", items: [] }, 202) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.equal(splitOf(f).state, "running");
  phase = "gone";
  const published = nextPublish(f);
  await f.runTimer(pollTimer(f));
  await published;
  assert.deepEqual([splitOf(f).state, splitOf(f).code, posts(f).length], ["failed", "NODE_SEGMENT_LOST", 1]);
  prepare(f, [source(), segment({ split: { engine: "cloud-segment", state: "running", requestId: null, source: null, items: [], pick: null }, status: "empty" })]);
  const before = f.requests.length;
  await f.track(store(f).checkSegmentNode("seg"));
  assert.deepEqual([splitOf(f).code, f.requests.length], ["NODE_SEGMENT_LOST", before]);
}));

test("a segmentation that finds nothing is a result of its picture: the node is ready, not in error, and another picture can be run again", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json({ state: "ready", sourceHash: HASH, items: [] }) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).state, splitOf(f).items.length, node(f).data.status, node(f).data.imageUrl], ["ready", 0, "ready", null]);
  f.runtime.useAppStore.setState({ graphNodes: store(f).graphNodes.map((entry) => entry.id === "src" ? { ...entry, data: { ...entry.data, imageUrl: "/generated/src2.png" } } : entry) as never });
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([splitOf(f).source, splitOf(f).items.length, posts(f).length], [{ filename: "src2.png" }, 3, 2]);
}));

test("picking a cut-out copies it into the library once and that flat file becomes the node's output", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment(), next()], edges(true));
  cloud(f, { read: none, start: () => json(READY) });
  f.route("POST", "/api/segments/promote", (request) => {
    const file = (request.body as { file: string }).file;
    const index = Number(/\/(\d+)\.png$/.exec(file)![1]);
    return json(promoted(index, ["", "parrot", "branch", "leaf"][index]!), 201);
  });
  await f.track(store(f).runSegmentNode("seg"));
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/2.png`));
  assert.deepEqual(promotes(f).map((r) => r.body), [{ source: "src.png", file: `segments/${HASH}/2.png`, sessionId: SID }]);
  assert.deepEqual([splitOf(f).pick, node(f).data.serverNodeId, node(f).data.imageUrl, node(f).data.status, node(f).data.pendingPhase],
    [{ filename: `seg_${HASH}_2.png` }, `seg_${HASH}_2`, `/generated/seg_${HASH}_2.png`, "ready", null]);
  assert.equal(node(f, "next").data.parentServerNodeId, `seg_${HASH}_2`, "the node after it reads the copy as it reads any node's result");
  assert.ok(store(f).history.some((item) => item.filename === `seg_${HASH}_2.png`), "the copy is in the history");
  // The cut-out that is the pick needs no second copy; another one is a copy of its own.
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/2.png`));
  assert.equal(promotes(f).length, 1);
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/3.png`));
  assert.deepEqual([promotes(f).length, node(f).data.serverNodeId, node(f, "next").data.parentServerNodeId], [2, `seg_${HASH}_3`, `seg_${HASH}_3`]);
  // A file that is not one of the result's cut-outs is not copied.
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/9.png`));
  assert.equal(toasts(f).at(-1), tr(f, "pickNode.toast.resultGone"));
  await f.track(store(f).pickSegmentItem("seg", "../src.png"));
  assert.equal(promotes(f).length, 2);
  assert.equal(posts(f).length, 1, "picking never reaches the cloud");
}));

test("picking a cut-out explains why it cannot be copied while the workflow is opening", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  f.runtime.useAppStore.setState({ activeSessionId: null, sessionLoading: true });
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/1.png`));
  assert.equal(toasts(f).at(-1), tr(f, "pickNode.toast.notReady"));
  assert.equal(promotes(f).length, 0);
}));

test("a copy that fails leaves the pick as it was; a second pick while one is being copied waits for nothing and is ignored", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json(READY) });
  await f.track(store(f).runSegmentNode("seg"));
  f.route("POST", "/api/segments/promote", () => json({ code: "SEGMENT_NOT_FOUND" }, 404));
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/1.png`));
  assert.deepEqual([splitOf(f).pick, node(f).data.serverNodeId, node(f).data.status, node(f).data.pendingPhase], [null, null, "ready", null]);
  assert.equal(toasts(f).at(-1), tr(f, "segmentNode.fail.promote"));
  // An answer that names no flat file is a failure too.
  f.route("POST", "/api/segments/promote", () => json({ filename: "segments/x/1.png", url: "/generated/segments/x/1.png" }, 200));
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/1.png`));
  assert.deepEqual([splitOf(f).pick, promotes(f).length], [null, 2]);
  // One copy at a time: the second pick, made while the first is under way, is not sent.
  const open: UiDeferred<Response> = f.defer<Response>();
  f.route("POST", "/api/segments/promote", () => open.promise);
  const first = f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/1.png`));
  assert.equal(node(f).data.pendingPhase, "promote");
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/2.png`));
  assert.equal(promotes(f).length, 3);
  open.resolve(json(promoted(1, "parrot"), 201));
  await first;
  assert.deepEqual([splitOf(f).pick, node(f).data.pendingPhase], [{ filename: `seg_${HASH}_1.png` }, null]);
}));

test("running again for another picture drops the old picture's cut-outs and pick at once; for the same picture they stay", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment(), next()], edges(true));
  cloud(f, { read: none, start: () => json(READY) });
  f.route("POST", "/api/segments/promote", () => json(promoted(1, "parrot"), 201));
  await f.track(store(f).runSegmentNode("seg"));
  await f.track(store(f).pickSegmentItem("seg", `segments/${HASH}/1.png`));
  assert.equal(node(f, "next").data.parentServerNodeId, `seg_${HASH}_1`);
  // The picture upstream is another one now: the next run is for it, and nothing of the old one stays on the node meanwhile.
  f.runtime.useAppStore.setState({ graphNodes: store(f).graphNodes.map((entry) => entry.id === "src" ? { ...entry, data: { ...entry.data, imageUrl: "/generated/src2.png" } } : entry) as never });
  const open = f.defer<Response>(), received = f.defer<UiRequest>();
  f.route("GET", "/api/segments", none);
  f.route("POST", "/api/segments", (request) => { received.resolve(request); return open.promise; });
  const run = f.track(store(f).runSegmentNode("seg"));
  await received.promise;
  assert.deepEqual([splitOf(f).state, splitOf(f).items.length, splitOf(f).pick, node(f).data.serverNodeId, node(f, "next").data.parentServerNodeId, splitOf(f).source],
    ["running", 0, null, null, null, { filename: "src2.png" }]);
  open.resolve(json({ ...READY, sourceHash: "cd".repeat(32), items: [{ ...piece(1, "cat"), file: `segments/${"cd".repeat(32)}/1.png`, url: `/generated/segments/${"cd".repeat(32)}/1.png` }] }));
  await run;
  assert.deepEqual([splitOf(f).state, splitOf(f).items.length, splitOf(f).pick, splitOf(f).sourceHash], ["ready", 1, null, "cd".repeat(32)]);
}));

test("with no source, an empty source or one that is not a library image, nothing is sent", LIMIT, () => withJobTrackingUi(async (f) => {
  const cases: Array<[string, GraphNode[], unknown[], string]> = [
    ["not wired", [segment()], [], "NODE_SOURCE_NONE"],
    ["no result upstream", [source({ imageUrl: null, serverNodeId: null, status: "empty" }), segment()], edges(), "NODE_SOURCE_EMPTY"],
    ["a clip", [source({ imageUrl: "/generated/clip.mp4" }), segment()], edges(), "NODE_SOURCE_UNSUPPORTED"],
  ];
  for (const [name, nodes, graphEdges, code] of cases) {
    prepare(f, nodes, graphEdges);
    cloud(f, { read: none, start: () => json(READY) });
    const before = f.requests.length;
    await f.track(store(f).runSegmentNode("seg"));
    assert.equal(f.requests.length, before, `${name}: not even a read`);
    assert.deepEqual([splitOf(f).state, splitOf(f).code], ["failed", code], name);
  }
}));

test("a graph that is being loaded starts nothing, and an answer for another graph is not put on this one", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, [source(), segment()]);
  cloud(f, { read: none, start: () => json(READY) });
  f.runtime.useAppStore.setState({ sessionLoading: true });
  await f.track(store(f).runSegmentNode("seg"));
  assert.deepEqual([f.requests.filter((r) => pathOf(r) === "/api/segments").length, splitOf(f)?.state ?? "idle"], [0, "idle"]);
  f.runtime.useAppStore.setState({ sessionLoading: false });
  const open = f.defer<Response>(), received = f.defer<UiRequest>();
  f.route("GET", "/api/segments", none);
  f.route("POST", "/api/segments", (request) => { received.resolve(request); return open.promise; });
  const run = f.track(store(f).runSegmentNode("seg"));
  await received.promise;
  f.runtime.useAppStore.setState({ activeSessionId: "another", graphNodes: [source(), segment()] });
  open.resolve(json(READY));
  await run;
  assert.deepEqual([splitOf(f)?.state ?? "idle", node(f).data.serverNodeId], ["idle", null], "the other graph's node is untouched");
}));
