import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiRequest } from "./_jobTrackingUiFixture.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * The Grok Video node's own run on the real app store: the request it sends, its cancel, the save that carries an open request
 * over a reload, and what "check result" may do when the earlier answer never came. Every request is answered by a route of the
 * fixture and the video stream is driven by hand, so nothing is generated.
 */

const LIMIT = { timeout: 20_000 };
const SID = "video-session";
const OLD = "vid_old";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = (request: UiRequest) => new URL(request.url).pathname;
const posts = (f: JobTrackingUiFixture) => f.requests.filter((r) => r.method === "POST" && pathOf(r) === "/api/video/generate");
const toasts = (f: JobTrackingUiFixture) => f.runtime.useAppStore.getState().toastLog.map((entry) => entry.message);
const nodeData = (f: JobTrackingUiFixture) => f.runtime.useAppStore.getState().graphNodes.find((node) => node.id === "v")!.data;
const requestIdOf = (request: UiRequest) => (request.body as { requestId: string }).requestId;

function videoNode(data: Record<string, unknown> = {}): GraphNode {
  return { id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: { clientId: "v", serverNodeId: null, parentServerNodeId: null,
    prompt: "a heron lifts off the water", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null, nodeType: "video-generate", ...data } } as unknown as GraphNode;
}
const unansweredNode = () => videoNode({ status: "error", error: "The answer never came.", recoveryRequestId: OLD });

interface Answers { history?: unknown[]; jobs?: unknown[]; terminalJobs?: unknown[]; historyFails?: boolean; inflightFails?: boolean; historyGate?: Promise<void> }
type Saved = { nodes: Array<{ id: string; data: Record<string, unknown> }>; edges: unknown[] };

function prepare(f: JobTrackingUiFixture, node: GraphNode, answers: Answers = {}): Saved[] {
  const saved: Saved[] = [];
  f.route("GET", "/api/history", async () => {
    await answers.historyGate;
    return answers.historyFails ? json({ error: "history unavailable" }, 500) : json({ items: answers.history ?? [] });
  });
  f.route("GET", "/api/inflight", () => answers.inflightFails ? json({ error: "inflight unavailable" }, 500)
    : json({ jobs: answers.jobs ?? [], terminalJobs: answers.terminalJobs ?? [] }));
  f.route("PUT", `/api/sessions/${SID}/graph`, (request) => { saved.push(request.body as Saved); return json({ graphVersion: saved.length + 1 }); });
  f.runtime.ensureConnected(); f.openStream();
  f.runtime.useAppStore.setState({ locale: "en", graphNodes: [node], graphEdges: [], activeSessionId: SID, activeSessionGraphVersion: 1 });
  return saved;
}
function admission(f: JobTrackingUiFixture): Promise<UiRequest> {
  const received = f.defer<UiRequest>();
  f.route("POST", "/api/video/generate", (request) => { received.resolve(request); return json({ requestId: requestIdOf(request) }, 202); });
  return received.promise;
}
async function runSaveTimer(f: JobTrackingUiFixture): Promise<void> {
  const timer = [...f.timers].find(([, entry]) => entry.delay === 800);
  assert.ok(timer, "a graph save is scheduled");
  await f.runTimer(timer[0]);
}
const clip = (requestId: string) => ({ requestId, filename: "clip.mp4", url: "/generated/clip.mp4", mediaType: "video",
  video: { duration: 6, resolution: "720p", aspectRatio: "16:9" } });
const finished = { filename: "old.mp4", url: "/generated/old.mp4", createdAt: 5, sessionId: SID, clientNodeId: "v", requestId: OLD,
  mediaType: "video", video: { duration: 6, resolution: "720p", aspectRatio: "16:9" } };
const terminal = (status: string, httpStatus?: number, errorCode?: string) => ({ requestId: OLD, kind: "video", status, startedAt: 1, finishedAt: 2,
  durationMs: 1, phase: "streaming", ...(httpStatus ? { httpStatus } : {}), ...(errorCode ? { errorCode } : {}) });

test("generate: one request with the node's settings, saved while open, and the clip lands on the node and in the saved graph", LIMIT, () => withJobTrackingUi(async (f) => {
  const saved = prepare(f, videoNode({ videoDuration: 8, videoResolution: "480p", videoAspectRatio: "9:16" }));
  const accepted = admission(f);
  const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const request = await accepted;
  const id = requestIdOf(request);
  assert.deepEqual(request.body, { prompt: "a heron lifts off the water", provider: "grok", model: "grok-imagine-video-1.5", mode: "text-to-video",
    duration: 8, resolution: "480p", aspectRatio: "9:16", sessionId: SID, clientNodeId: "v", requestId: id, async: true });
  assert.deepEqual([nodeData(f).status, nodeData(f).pendingRequestId], ["pending", id]);
  await runSaveTimer(f);
  const open = saved.at(-1)!.nodes.find((node) => node.id === "v")!.data;
  assert.deepEqual([open.status, open.pendingRequestId, open.recoveryRequestId], ["empty", null, id], "a reload finds the open request by its id");
  f.emit("done", clip(id));
  await run;
  const data = nodeData(f);
  assert.deepEqual([data.status, data.imageUrl, data.recoveryRequestId, data.pendingRequestId, data.video?.duration], ["ready", "/generated/clip.mp4", null, null, 6]);
  assert.equal(f.runtime.useAppStore.getState().history[0]?.url, "/generated/clip.mp4");
  const last = saved.at(-1)!;
  assert.deepEqual([last.nodes[0]!.data.imageUrl, last.nodes[0]!.data.nodeType], ["/generated/clip.mp4", "video-generate"]);
  const reopened = f.runtime.mapSessionToGraph({ id: SID, title: "t", createdAt: 1, updatedAt: 1, graphVersion: 3, ...last } as never).graphNodes[0]!;
  assert.deepEqual([reopened.type, reopened.data.imageUrl, reopened.data.status], ["videoNode", "/generated/clip.mp4", "ready"]);
  assert.equal(posts(f).length, 1);
}));

test("cancel: the server job is canceled, the node is empty again and the saved graph holds no open request", LIMIT, () => withJobTrackingUi(async (f) => {
  const saved = prepare(f, videoNode());
  const accepted = admission(f);
  const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const id = requestIdOf(await accepted);
  f.route("DELETE", `/api/inflight/${id}`, () => json({ requestId: id, active: true, aborted: true }));
  f.runtime.useAppStore.getState().cancelVideoNode("v");
  await run;
  assert.equal(f.requests.filter((r) => r.method === "DELETE" && pathOf(r) === `/api/inflight/${id}`).length, 1);
  const data = nodeData(f);
  assert.deepEqual([data.status, data.pendingRequestId, data.recoveryRequestId ?? null, data.error], ["empty", null, null, undefined]);
  await runSaveTimer(f);
  assert.equal(saved.at(-1)!.nodes[0]!.data.recoveryRequestId ?? null, null);
  assert.equal(posts(f).length, 1);
}));

test("an answer that never came keeps the request id, and nothing is sent again without the user's yes", LIMIT, () => withJobTrackingUi(async (f) => {
  const saved = prepare(f, videoNode());
  const accepted = admission(f);
  const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const first = requestIdOf(await accepted);
  f.emit("error", { requestId: first, code: "JOB_TRACKING_TIMEOUT", error: "Job tracking expired" });
  await run;
  assert.deepEqual([nodeData(f).status, nodeData(f).recoveryRequestId], ["error", first]);
  await runSaveTimer(f);
  assert.equal(saved.at(-1)!.nodes[0]!.data.recoveryRequestId, first, "the open request survives a reload");
  await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  assert.equal(posts(f).length, 1, "a request unknown to the history and to the job records is not a failure, so nothing is sent");
  assert.equal(nodeData(f).recoveryRequestId, first);
  assert.match(toasts(f).at(-1) ?? "", /could not be confirmed/);
  const detach = f.runtime.attachConfirmHost();
  const again = admission(f);
  const asked = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  for (let turn = 0; turn < 200 && f.runtime.currentConfirmId() === 0; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(f.runtime.currentConfirmId() > 0, "the app's dialog asks first");
  f.runtime.settleConfirm(true);
  const second = requestIdOf(await again);
  assert.notEqual(second, first);
  f.emit("done", clip(second));
  await asked;
  detach();
  assert.deepEqual([posts(f).length, nodeData(f).status, nodeData(f).recoveryRequestId], [2, "ready", null]);
}));

test("check result: a finished request is put on the node and nothing is sent", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, unansweredNode(), { history: [finished] });
  await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  assert.deepEqual([nodeData(f).status, nodeData(f).imageUrl, nodeData(f).recoveryRequestId], ["ready", "/generated/old.mp4", null]);
  assert.equal(posts(f).length, 0);
  assert.match(toasts(f).at(-1) ?? "", /finished/);
}));

for (const [name, answers, words] of [
  ["still running on the server", { jobs: [{ requestId: OLD, kind: "video", prompt: "", startedAt: 1 }] }, /still running/],
  ["the history cannot be read", { historyFails: true }, /Could not check/],
  ["the job records cannot be read", { inflightFails: true }, /Could not check/],
  ["the server finished it but the history does not show it", { terminalJobs: [terminal("completed")] }, /Could not check/],
  ["the tracking expired upstream", { terminalJobs: [terminal("error", 504, "JOB_TRACKING_TIMEOUT")] }, /could not be confirmed/],
  ["the provider failed after it had the job (502)", { terminalJobs: [terminal("error", 502, "GROK_VIDEO_FAILED")] }, /could not be confirmed/],
  ["the job was canceled after the provider had it", { terminalJobs: [terminal("canceled", 499, "GENERATION_CANCELED")] }, /could not be confirmed/],
  ["no record is left anywhere", {}, /could not be confirmed/],
] as const) {
  test(`check result: nothing is sent when ${name}`, LIMIT, () => withJobTrackingUi(async (f) => {
    prepare(f, unansweredNode(), answers as Answers);
    await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
    assert.equal(posts(f).length, 0);
    assert.equal(nodeData(f).recoveryRequestId, OLD, "the request stays open");
    assert.match(toasts(f).at(-1) ?? "", words);
  }));
}

for (const [name, record] of [["a sign-in refusal (401)", terminal("error", 401, "GROK_AUTH_REQUIRED")], ["an invalid-request refusal (400)", terminal("error", 400, "INVALID_REQUEST")]] as const) {
  test(`check result: ${name} the server recorded lets the node ask again under a new id`, LIMIT, () => withJobTrackingUi(async (f) => {
    prepare(f, unansweredNode(), { terminalJobs: [record] });
    const accepted = admission(f);
    const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
    const id = requestIdOf(await accepted);
    assert.notEqual(id, OLD);
    f.emit("done", clip(id));
    await run;
    assert.deepEqual([posts(f).length, nodeData(f).status, nodeData(f).recoveryRequestId], [1, "ready", null]);
  }));
}

test("check result: a second click while the first check is out sends nothing more", LIMIT, () => withJobTrackingUi(async (f) => {
  const gate = f.defer<void>();
  prepare(f, unansweredNode(), { terminalJobs: [terminal("error", 401, "GROK_AUTH_REQUIRED")], historyGate: gate.promise });
  const accepted = admission(f);
  const one = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const two = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  gate.resolve();
  const id = requestIdOf(await accepted);
  await two;
  f.emit("done", clip(id));
  await one;
  assert.equal(posts(f).length, 1);
}));

for (const [name, fail] of [
  ["the provider fails after it had the job (502 with a code)", (f: JobTrackingUiFixture, id: string) => { f.emit("error", { requestId: id, code: "GROK_VIDEO_FAILED", status: 502, error: "upstream video failed" }); }],
  ["the stream ends with a gateway timeout (504, no code)", (f: JobTrackingUiFixture, id: string) => { f.emit("error", { requestId: id, status: 504, error: "Gateway Timeout" }); }],
] as const) {
  test(`${name}: the request stays open and no second request goes out unchecked`, LIMIT, () => withJobTrackingUi(async (f) => {
    prepare(f, videoNode());
    const accepted = admission(f);
    const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
    const id = requestIdOf(await accepted);
    fail(f, id);
    await run;
    assert.deepEqual([nodeData(f).status, nodeData(f).recoveryRequestId], ["error", id]);
    await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
    assert.equal(posts(f).length, 1);
  }));
}

test("a submission the server answers with 500 keeps the id it was sent under", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, videoNode());
  f.route("POST", "/api/video/generate", () => json({ error: "internal error" }, 500));
  await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const sent = requestIdOf(posts(f)[0]!);
  assert.deepEqual([posts(f).length, nodeData(f).status, nodeData(f).recoveryRequestId], [1, "error", sent]);
  await f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  assert.equal(posts(f).length, 1);
}));

test("a refusal (4xx) is final: the node says why and the next click sends a new request", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, videoNode());
  const first = admission(f);
  const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const id = requestIdOf(await first);
  f.emit("error", { requestId: id, code: "INVALID_REQUEST", status: 400, error: "the prompt was refused" });
  await run;
  assert.deepEqual([nodeData(f).status, nodeData(f).recoveryRequestId ?? null, nodeData(f).error], ["error", null, "the prompt was refused"]);
  const second = admission(f);
  const again = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const next = requestIdOf(await second);
  assert.notEqual(next, id);
  f.emit("done", clip(next));
  await again;
  assert.equal(posts(f).length, 2);
}));

test("a clip that finishes after the user moved to another session goes to the history only", LIMIT, () => withJobTrackingUi(async (f) => {
  prepare(f, videoNode());
  const accepted = admission(f);
  const run = f.track(f.runtime.useAppStore.getState().runVideoNode("v"));
  const id = requestIdOf(await accepted);
  f.runtime.useAppStore.setState({ activeSessionId: "other-session", graphNodes: [videoNode({ prompt: "another graph" })] });
  f.emit("done", clip(id));
  await run;
  assert.deepEqual([nodeData(f).status, nodeData(f).imageUrl, nodeData(f).prompt], ["empty", null, "another graph"]);
  assert.equal(f.runtime.useAppStore.getState().history.some((item) => item.url === "/generated/clip.mp4"), true);
}));
