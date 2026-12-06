import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * POST /api/runs end to end: a real Express app and the real engine, with a loopback server
 * standing in for the provider. The provider's counters are the paid-submission counts.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-run-api-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerNodeRoutes } = await import("../routes/nodes.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const { subscribe } = await import("../lib/eventBus.ts");
const inflight = await import("../lib/inflight.ts");
const dbModule = await import("../lib/db.ts");
const ledger = await import("../lib/engine/ledger.ts");
const { getRunCore } = await import("../lib/engine/service.ts");

type Mode = "success" | "reject" | "drop" | "hold";
let mode: Mode = "success";
let planCalls = 0;
let renderCalls = 0;
let releaseHeld: (() => void) | null = null;
let provider: Server;
let app: Server;
let base = "";
const events: Array<{ jobId: string; event: string; data: Record<string, unknown> }> = [];
let unsubscribe: (() => void) | undefined;
let png: Buffer;

function plannerSse(res: express.Response): void {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
  res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
  res.end();
}

before(async () => {
  png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "2mb" }));
  upstream.post("/v1/responses", (_req, res) => { planCalls++; plannerSse(res); });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], async (_req, res) => {
    renderCalls++;
    // Several requests may be held at once; releasing lets all of them go.
    if (mode === "hold") await new Promise<void>((resolve) => { const earlier = releaseHeld; releaseHeld = () => { earlier?.(); resolve(); }; });
    if (mode === "reject") { res.status(400).json({ error: { message: "bad request", code: "invalid_value" } }); return; }
    if (mode === "drop") { res.socket?.destroy(); return; }
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  registerNodeRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  unsubscribe = subscribe((entry) => events.push({ jobId: entry.jobId, event: entry.event, data: entry.data }));
});

after(async () => {
  unsubscribe?.();
  releaseHeld?.();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => { mode = "success"; planCalls = 0; renderCalls = 0; events.length = 0; });

/** A saved session with one node. What the user typed into the node (prompt, lane, model, size) is its data, as the app saves it. */
function newSession(nodeId = "n1", data: Record<string, unknown> = {}) {
  const created = sessions.createSession({ title: "run api" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [{ id: nodeId, x: 0, y: 0, data: { prompt: "a harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty", ...data } }], edges: [] }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion, nodeId };
}

/** The run request: the graph it names, and the panel the user was looking at. Nothing about the provider request itself. */
function submission(sess: ReturnType<typeof newSession>, requestId: string, over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  return { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node", requestId,
    settings: { quality: "low", format: "png", moderation: "low", ...settings }, ...over };
}

const post = (body: unknown) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;

async function waitFor(requestId: string, event: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = events.find((entry) => entry.jobId === requestId && entry.event === event);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no ${event} event for ${requestId}; saw ${events.filter((entry) => entry.jobId === requestId).map((entry) => entry.event).join(",")}`);
}

async function settled(requestId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const view = await get(`/api/runs/${requestId}`);
    if (!["planned", "running"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

describe("POST /api/runs", () => {
  it("accepts a run, executes it through the ledger and announces the result on the job events", async () => {
    const sess = newSession();
    const res = await post(submission(sess, "api-ok"));
    assert.equal(res.status, 202);
    const accepted = await res.json();
    assert.equal(accepted.requestId, "api-ok");
    assert.match(accepted.runId, /^run_/);
    assert.match(accepted.attemptId, /^att_/);
    assert.equal(accepted.state, "planned");

    const done = await waitFor("api-ok", "done");
    // The same payload the node route has always published, plus the ledger identity.
    for (const key of ["nodeId", "filename", "url", "image", "provider", "model", "size", "format", "requestId", "elapsed", "actualPrompt"]) {
      assert.ok(key in done.data, `done payload has ${key}`);
    }
    assert.equal(done.data.runId, accepted.runId);
    assert.equal(done.data.attemptId, accepted.attemptId);

    const view = await settled("api-ok");
    assert.equal(view.state, "succeeded");
    const attempt = view.steps[0].attempts[0];
    assert.equal(attempt.state, "succeeded");
    assert.equal(attempt.result.nodeId, done.data.nodeId);
    assert.equal(view.steps[0].reuse.applied, false);
    assert.equal(planCalls, 1);
    assert.equal(renderCalls, 1);
    const published = await readFile(join(DIR, "generated", attempt.result.filename));
    assert.equal(published.length, attempt.result.bytes);
    assert.ok((await readdir(join(DIR, "generated"))).every((name) => !name.startsWith(".staging-")));
  });

  it("carries the stored file's real pixels on every answer that shows the run: read, list, cancel and gate", async () => {
    const sess = newSession();
    assert.equal((await post(submission(sess, "api-pixels"))).status, 202);
    await waitFor("api-pixels", "done");
    const view = await settled("api-pixels");
    const sizeOf = (run: any) => [run.steps[0].attempts[0].result.width, run.steps[0].attempts[0].result.height];
    const jsonPost = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.deepEqual(sizeOf(view), [4, 4], "the fixture picture is 4x4");
    assert.deepEqual([view.steps[0].attempts[0].results[0].width, view.steps[0].attempts[0].results[0].height], [4, 4]);
    assert.deepEqual(sizeOf((await get("/api/runs?requestId=api-pixels")).runs[0]), [4, 4]);
    const canceled = await (await jsonPost("/api/runs/api-pixels/cancel", {})).json();
    assert.deepEqual([canceled.alreadyFinal, ...sizeOf(canceled.run)], [true, 4, 4]);
    const gate = await jsonPost("/api/runs/api-pixels/steps/" + view.steps[0].stepId + "/respond", { decision: "approve" });
    assert.deepEqual([gate.status, ...sizeOf((await gate.json()).run)], [409, 4, 4]);
    await rm(join(DIR, "generated", view.steps[0].attempts[0].result.filename));
    assert.equal("width" in (await get("/api/runs/api-pixels")).steps[0].attempts[0].result, false, "an unmeasurable file adds no size");
  });

  it("answers a provider rejection as failed, with the node route's error envelope on the events", async () => {
    mode = "reject";
    const sess = newSession();
    assert.equal((await post(submission(sess, "api-reject"))).status, 202);
    const error = await waitFor("api-reject", "error");
    assert.ok(error.data.code);
    const view = await settled("api-reject");
    assert.equal(view.state, "failed");
    assert.equal(view.steps[0].attempts[0].state, "failed");
    assert.equal(view.steps[0].attempts[0].result, null);
  });

  it("settles a dropped connection as unknown and says so on the error event; a plain new run is refused, an explicit one supersedes it and the first is kept", async () => {
    mode = "drop";
    const sess = newSession();
    assert.equal((await post(submission(sess, "api-drop"))).status, 202);
    const error = await waitFor("api-drop", "error");
    assert.equal(error.data.outcome, "unknown");
    const view = await settled("api-drop");
    assert.equal(view.state, "unknown");
    const unknownAttempt = view.steps[0].attempts[0];
    assert.equal(unknownAttempt.state, "unknown");
    const callsAfterUnknown = renderCalls;

    // Nothing resubmits it by itself ...
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(renderCalls, callsAfterUnknown);
    assert.equal(getRunCore().db.prepare("SELECT status FROM attempts WHERE id = ?").pluck().get(unknownAttempt.attemptId), "unknown");

    // ... and one more click of "generate" does not either: the first attempt may have been billed.
    mode = "success";
    const plain = await post(submission(sess, "api-drop-plain"));
    assert.equal(plain.status, 409);
    const refusal = await plain.json();
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.attemptId, unknownAttempt.attemptId);
    assert.equal(refusal.error.details.state, "unknown");
    assert.equal(renderCalls, callsAfterUnknown, "the refused request reached no provider");
    assert.equal(ledger.getRunByRequestId(getRunCore().db, "api-drop-plain"), null);
    const wrong = await post(submission(sess, "api-drop-wrong", { supersedesAttemptId: "att_other" }));
    assert.equal(wrong.status, 409, "the decision has to name the attempt that is in doubt");

    // The user's explicit decision does, as a new attempt that points back at the old one.
    const again = await (await post(submission(sess, "api-drop-2", { supersedesAttemptId: unknownAttempt.attemptId }))).json();
    assert.notEqual(again.attemptId, unknownAttempt.attemptId);
    await waitFor("api-drop-2", "done");
    const second = await settled("api-drop-2");
    assert.equal(second.steps[0].attempts[0].supersedes, unknownAttempt.attemptId);
    assert.equal((await get(`/api/runs/api-drop`)).steps[0].attempts[0].state, "unknown", "the evidence of the first attempt is intact");
    assert.equal((await post(submission(sess, "api-drop-3"))).status, 202, "the node is free again afterwards");
    await waitFor("api-drop-3", "done");
  });

  it("the same request twice dispatches once and replays the run", async () => {
    mode = "hold";
    const sess = newSession();
    const body = submission(sess, "api-dup");
    const first = await post(body);
    assert.equal(first.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await post(body);
    assert.equal(second.status, 200);
    const replay = await second.json();
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.requestId, "api-dup");
    assert.equal(replay.state, "running");
    releaseHeld?.();
    await waitFor("api-dup", "done");
    assert.equal(renderCalls, 1);
    assert.equal(planCalls, 1);
    const third = await (await post(body)).json();
    assert.equal(third.deduplicated, true);
    assert.equal(third.state, "succeeded");
    assert.equal(renderCalls, 1);
  });

  it("refuses a second run of a node that is still generating, and a reused request id with other content", async () => {
    mode = "hold";
    const sess = newSession();
    assert.equal((await post(submission(sess, "api-busy-1"))).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const busy = await post(submission(sess, "api-busy-2"));
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).error.code, "RUN_STEP_IN_PROGRESS");
    const conflict = await post(submission(sess, "api-busy-1", {}, { quality: "high" }));
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, "REQUEST_ID_CONFLICT");
    releaseHeld?.();
    await waitFor("api-busy-1", "done");
    assert.equal(renderCalls, 1);
  });

  it("explains a malformed request, a stale graph, a rule-breaking graph and a bad target instead of running", async () => {
    const sess = newSession();
    const malformed = await post({ ...submission(sess, "api-bad-1"), mode: "everything" });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "RUN_REQUEST_INVALID");
    const extra = await post({ ...submission(sess, "api-bad-2"), nodeInputs: { other: { references: ["AAAA"] } } });
    assert.equal(extra.status, 400);

    const stale = await post(submission(sess, "api-bad-3", { graphVersion: sess.graphVersion + 5 }));
    assert.equal(stale.status, 409);
    const staleBody = await stale.json();
    assert.equal(staleBody.error.code, "GRAPH_VERSION_MISMATCH");
    assert.equal(staleBody.error.details.currentVersion, sess.graphVersion);

    const noNode = await post(submission(sess, "api-bad-4", { targets: ["ghost"] }));
    assert.equal(noNode.status, 422);
    assert.equal((await noNode.json()).error.code, "RUN_TARGET_INVALID");

    const noSession = await post(submission({ ...sess, sessionId: "s_missing" }, "api-bad-5"));
    assert.equal(noSession.status, 404);

    const blank = newSession("n1", { prompt: "" });
    const empty = await post(submission(blank, "api-bad-6"));
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error.code, "INVALID_PROMPT");
    assert.equal(renderCalls, 0);
    assert.equal(ledger.getRunByRequestId(getRunCore().db, "api-bad-3"), null, "a refused request leaves no run behind");
  });

  it("reuse if-same-input takes the earlier result without a provider call and records that it did", async () => {
    // A prompt no earlier test used: identical inputs are reused across sessions too.
    const sess = newSession("n1", { prompt: "a lighthouse in fog" });
    assert.equal((await post(submission(sess, "api-reuse-1", { reuse: "if-same-input" }))).status, 202);
    await waitFor("api-reuse-1", "done");
    await settled("api-reuse-1");
    const before = renderCalls;
    const res = await post(submission(sess, "api-reuse-2", { reuse: "if-same-input" }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.reused, true);
    const done = await waitFor("api-reuse-2", "done");
    assert.equal(done.data.reused, true);
    assert.equal(done.data.requestId, "api-reuse-2");
    assert.equal(renderCalls, before);
    const view = await get("/api/runs/api-reuse-2");
    assert.equal(view.state, "succeeded");
    assert.equal(view.steps[0].reuse.applied, true);
    assert.equal(view.steps[0].reusedFromAttemptId, body.reusedFromAttemptId);
  });

  it("a cancel while the provider is working settles the attempt as unknown: the request was already sent", async () => {
    mode = "hold";
    const sess = newSession();
    assert.equal((await post(submission(sess, "api-cancel"))).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    inflight.abortJob("api-cancel");
    const view = await settled("api-cancel");
    assert.equal(view.state, "unknown");
    assert.equal(view.steps[0].attempts[0].reasonCode, "CANCELED_AFTER_SUBMIT");
    assert.notEqual(view.steps[0].attempts[0].submittedAt, null);
    releaseHeld?.();
  });

  it("lists runs by session and state", async () => {
    const sess = newSession();
    await post(submission(sess, "api-list-1"));
    await waitFor("api-list-1", "done");
    await settled("api-list-1");
    const all = await get(`/api/runs?sessionId=${sess.sessionId}`);
    assert.deepEqual(all.runs.map((run: { requestId: string }) => run.requestId), ["api-list-1"]);
    assert.equal((await get(`/api/runs?sessionId=${sess.sessionId}&state=failed,unknown`)).runs.length, 0);
    assert.equal((await get(`/api/runs?requestId=api-list-1&state=succeeded`)).runs.length, 1);
    assert.equal((await fetch(`${base}/api/runs/nope`)).status, 404);
  });
});

describe("one node, one provider call: the UI route and the CLI route share the lock", () => {
  const direct = (body: Record<string, unknown>) => fetch(`${base}/api/node/generate`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "a harbour", quality: "low", size: "1024x1024", format: "png", moderation: "low", provider: "oauth", model: "gpt-6-luna", async: true, ...body }) });

  it("a run from the UI and a direct run for the same node, sent together, reach the provider once", async () => {
    mode = "hold";
    const sess = newSession();
    const [ui, cli] = await Promise.all([
      post(submission(sess, "race-ui")),
      direct({ requestId: "race-cli", sessionId: sess.sessionId, clientNodeId: sess.nodeId }),
    ]);
    const statuses = [ui.status, cli.status].sort();
    assert.deepEqual(statuses, [202, 409], `exactly one is admitted: ${statuses}`);
    const refused = await (ui.status === 409 ? ui : cli).json();
    assert.equal(refused.error.code, "RUN_STEP_IN_PROGRESS");
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseHeld?.();
    const winner = ui.status === 202 ? "race-ui" : "race-cli";
    await waitFor(winner, "done");
    assert.equal(renderCalls, 1, "one paid submission");
    const runs = (await get(`/api/runs?sessionId=${sess.sessionId}`)).runs;
    assert.equal(runs.length, 1);
    assert.equal(runs[0].requestId, winner);
  });

  it("two direct runs for the same node: the second is refused while the first works, and allowed once it has finished", async () => {
    mode = "hold";
    const sess = newSession();
    assert.equal((await direct({ requestId: "dd-1", sessionId: sess.sessionId, clientNodeId: sess.nodeId })).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = await direct({ requestId: "dd-2", sessionId: sess.sessionId, clientNodeId: sess.nodeId });
    assert.equal(second.status, 409);
    assert.equal((await second.json()).error.code, "RUN_STEP_IN_PROGRESS");
    releaseHeld?.();
    await waitFor("dd-1", "done");
    await settled("dd-1");
    mode = "success";
    assert.equal((await direct({ requestId: "dd-3", sessionId: sess.sessionId, clientNodeId: sess.nodeId })).status, 202);
    await waitFor("dd-3", "done");
    assert.equal(renderCalls, 2);
  });

  it("a direct run is recorded against its session and node, and supersedes an unknown attempt only on explicit request", async () => {
    mode = "drop";
    const sess = newSession();
    assert.equal((await direct({ requestId: "du-1", sessionId: sess.sessionId, clientNodeId: sess.nodeId })).status, 202);
    await waitFor("du-1", "error");
    const view = await settled("du-1");
    assert.equal(view.source, "direct");
    assert.equal(view.sessionId, sess.sessionId, "a direct run is found by its session");
    assert.equal(view.steps[0].nodeId, sess.nodeId);
    assert.equal(view.state, "unknown");
    mode = "success";
    const calls = renderCalls;
    const plain = await direct({ requestId: "du-2", sessionId: sess.sessionId, clientNodeId: sess.nodeId });
    assert.equal(plain.status, 409);
    assert.equal((await plain.json()).error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(renderCalls, calls);
    const explicit = await direct({ requestId: "du-3", sessionId: sess.sessionId, clientNodeId: sess.nodeId, supersedesAttemptId: view.steps[0].attempts[0].attemptId });
    assert.equal(explicit.status, 202);
    await waitFor("du-3", "done");
    assert.equal((await settled("du-3")).steps[0].attempts[0].supersedes, view.steps[0].attempts[0].attemptId);
  });

  it("a direct run that names no session or node has nothing to lock on and runs as before", async () => {
    mode = "hold";
    assert.equal((await direct({ requestId: "free-1" })).status, 202);
    assert.equal((await direct({ requestId: "free-2" })).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseHeld?.();
    await waitFor("free-1", "done");
    await waitFor("free-2", "done");
    assert.equal(renderCalls, 2, "both were admitted");
  });
});

describe("GET /api/runs and the reconcile endpoint", () => {
  it("rejects a limit that is not a whole number in range instead of silently ignoring it", async () => {
    for (const bad of ["abc", "0", "-1", "1.5", "501", "", "1e3", "9999999"]) {
      const res = await fetch(`${base}/api/runs?limit=${encodeURIComponent(bad)}`);
      assert.equal(res.status, 400, `limit=${bad}`);
      assert.equal((await res.json()).error.code, "RUN_REQUEST_INVALID");
    }
    assert.equal((await fetch(`${base}/api/runs?limit=2`)).status, 200);
    assert.equal((await fetch(`${base}/api/runs?limit=500`)).status, 200);
    assert.equal((await fetch(`${base}/api/runs`)).status, 200);
  });

  it("looking again at a run that is not in doubt, or does not exist, changes nothing", async () => {
    const sess = newSession();
    assert.equal((await post(submission(sess, "rec-ok"))).status, 202);
    await waitFor("rec-ok", "done");
    await settled("rec-ok");
    const res = await fetch(`${base}/api/runs/rec-ok/reconcile`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.action, "already-final");
    assert.equal(body.run.state, "succeeded");
    assert.deepEqual([body.run.steps[0].attempts[0].result.width, body.run.steps[0].attempts[0].result.height], [4, 4], "reconcile answers with the real pixels");
    assert.equal((await fetch(`${base}/api/runs/nope/reconcile`, { method: "POST" })).status, 404);
    assert.equal(renderCalls, 1);
  });

  it("reading a run whose owning process has died settles it first instead of reporting 'running' for ever", async () => {
    mode = "hold";
    const sess = newSession();
    assert.equal((await post(submission(sess, "rec-dead-owner"))).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const attemptId = (await get("/api/runs/rec-dead-owner")).steps[0].attempts[0].attemptId as string;
    // The app that started this run is gone (its pid no longer exists); another app instance reads the ledger.
    ledger.patchAttempt(getRunCore().db, attemptId, ["submitting", "accepted"], { ownerPid: 0x3ffff0, ownerInstance: "app-that-exited", ownerStartedAt: 1 });
    const view = await get("/api/runs/rec-dead-owner");
    assert.equal(view.state, "unknown");
    assert.equal(view.steps[0].attempts[0].reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
    const listed = (await get(`/api/runs?sessionId=${sess.sessionId}`)).runs;
    assert.equal(listed[0].state, "unknown");
    releaseHeld?.();
  });

  it("looking again at an unknown run with no evidence says it is still unknown and never calls the provider", async () => {
    mode = "drop";
    const sess = newSession();
    await post(submission(sess, "rec-drop"));
    await waitFor("rec-drop", "error");
    await settled("rec-drop");
    const calls = renderCalls;
    const body = await (await fetch(`${base}/api/runs/rec-drop/reconcile`, { method: "POST" })).json();
    assert.equal(body.action, "still-unknown");
    assert.equal(body.run.state, "unknown");
    assert.equal(renderCalls, calls);
  });
});

describe("POST /api/node/generate (direct runs)", () => {
  it("is recorded in the ledger as a direct run with the same single dispatch", async () => {
    const res = await fetch(`${base}/api/node/generate`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "direct", requestId: "direct-1", sessionId: "s_direct", clientNodeId: "nc", quality: "low", size: "1024x1024", format: "png", moderation: "low" }) });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.ok(payload.nodeId && payload.filename);
    const view = await get("/api/runs/direct-1");
    assert.equal(view.source, "direct");
    assert.equal(view.state, "succeeded");
    assert.equal(view.steps[0].attempts[0].result.nodeId, payload.nodeId);
    assert.equal(renderCalls, 1);
    const repeat = await fetch(`${base}/api/node/generate`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "direct", requestId: "direct-1", quality: "low", size: "1024x1024", format: "png", moderation: "low" }) });
    assert.equal(repeat.status, 409);
    assert.equal(renderCalls, 1, "a reused request id never dispatches again");
  });
});
