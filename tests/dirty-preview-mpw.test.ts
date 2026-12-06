import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiRequest } from "./_jobTrackingUiFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { fireIdleTimer } from "./_dirtyPreviewWait.ts";

/**
 * The "changed" marks against the real engine (P5b S12): a text -> MPW -> image graph is run once with a scripted provider and a
 * fake prompt writer, then the app's own preview is asked about it. Nothing changed: no mark. Only the MPW setting changed: the mpw
 * node and the image node are both marked. The preview is a dry run, so the ledger, the provider and the prompt writer are not
 * touched by it, and it is never asked twice at once.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-dirty-preview-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerSessionRoutes } = await import("../routes/sessions.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { MpwService } = await import("../lib/mpw/service.ts");
const multiRun = await import("../lib/engine/multiRun.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");

let renderCalls = 0;
let enhanceCalls = 0;
let provider: Server;
let app: Server;
let base = "";

before(async () => {
  const png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (_req, res) => {
    renderCalls += 1;
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const s = upstream.listen(0, "127.0.0.1", () => resolve(s)); });
  const mpwService = new MpwService({
    codex: { async enhance({ input }) { enhanceCalls += 1; return { finalPrompt: `ENHANCED#${enhanceCalls}: ${input}` }; } },
  });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } }, mpwService,
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  registerSessionRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// The fixture replaces fetch and the timer functions while a test runs: this test reaches its own server with node:http.
function call(method: string, path: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  return new Promise((resolve, reject) => {
    const payload = body === null || body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest(`${base}${path}`, { method, headers: { ...headers, ...(payload === undefined ? {} : { "content-length": String(Buffer.byteLength(payload)) }) } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500, headers: { "content-type": "application/json" } })));
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

let open = 0;
let most = 0;
const forward = async (request: UiRequest): Promise<Response> => {
  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => { headers[key] = value; });
  const dry = (request.body as { dryRun?: boolean } | null)?.dryRun === true;
  if (dry) { open += 1; most = Math.max(most, open); }
  try { return await call(request.method, `${url.pathname}${url.search}`, headers, request.body); }
  finally { if (dry) open -= 1; }
};
const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
const dryRuns = (f: JobTrackingUiFixture) => f.requests.filter((r) => r.method === "POST" && new URL(r.url).pathname === "/api/runs" && (r.body as { dryRun?: boolean }).dryRun);

const idleTimers = (f: JobTrackingUiFixture) => [...f.timers].filter(([, timer]) => timer.delay === f.runtime.PREVIEW_IDLE_MS);

/**
 * A graph save leaves one question scheduled (that is the app's own hook after the save, not something this test calls). The timer is
 * fired the way the clock would, and the question it starts is waited for: the marks object is replaced when the answer is published.
 */
async function askFromSave(f: JobTrackingUiFixture) {
  assert.equal(idleTimers(f).length, 1, "the save scheduled one question");
  await fireIdleTimer(f, { answered: true });
}

type RunView = { state?: string; steps: Array<{ nodeId: string; attempts: Array<{ result?: { nodeId: string; filename: string } }> }> };
/** The run is in this process, so its end is the executor's own: no polling of the ledger. */
async function settled(requestId: string): Promise<RunView> {
  await multiRun.settleRunExecutorsForTests();
  return await (await call("GET", `/api/runs/${requestId}`, {}, null)).json() as RunView;
}

const BINDINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" };

/** The form's run first, on the real clock and the real fetch (the engine calls the scripted provider): it leaves the ledger with the results of the prompt step and the image step. */
async function runFormOnce() {
  const bindings = { ...BINDINGS, prompt: `a harbour at dusk ${Date.now()}` };
  const started = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ template: { id: "basic-image", bindings }, requestId: "dirty-first" }) });
  assert.equal(started.status, 202);
  const view = await settled("dirty-first");
  assert.equal(view.state, "succeeded");
  assert.deepEqual([renderCalls, enhanceCalls], [1, 1]);
  return { bindings, imageResult: view.steps.find((step) => step.nodeId === "image")!.attempts.at(-1)!.result! };
}

/** The graph of the same workflow, judged against those results: the image node shows the result, the prompt writer keeps none across a reload. */
async function openSavedGraph(f: JobTrackingUiFixture, bindings: Record<string, unknown>, imageResult: { nodeId: string; filename: string }) {
  const store = f.runtime.useAppStore;
  f.runtime.resetDirtyPreviewForTests();
  f.route("POST", "/api/runs", forward);
  const session = sessions.createSession({ title: "dirty preview" });
  f.route("PUT", `/api/sessions/${session.id}/graph`, forward);
  f.runtime.useMpwStore.setState({ enabled: true, engine: "codex", models: { codex: "fake-writer", claude: "claude-x", grok: "grok-x" } });
  const graph = f.runtime.toCanvasGraph(bindings);
  const nodes = graph.nodes.map((node) => node.id === "image"
    ? { ...node, data: { ...node.data, serverNodeId: imageResult.nodeId, imageUrl: `/generated/${imageResult.filename}`, status: "ready" as const } } : node);
  store.setState({ locale: "en", uiMode: "node", graphNodes: nodes, graphEdges: graph.edges, activeSessionId: session.id, activeSessionGraphVersion: 0, sessionLoading: false,
    provider: "oauth", imageModel: "gpt-6-luna", quality: "low", format: "png", moderation: "low", imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
    promptMode: "direct", selectedElementIds: [], storyboardActive: false, nodeRunPlan: null, nodeBatchRunning: false,
    getResolvedSize() { return "1024x1024"; }, recordGraphHistory() {}, showToast() {} });
  const save = async () => { store.getState().scheduleGraphSave(); await f.track(store.getState().flushGraphSave("manual")); };
  const setWriter = (mpwModel: string) => store.setState({ graphNodes: store.getState().graphNodes.map((node) => node.id === "mpw" ? { ...node, data: { ...node.data, mpwModel } } : node) });
  await save();
  assert.equal(store.getState().activeSessionGraphVersion, 1, "the graph is saved on the real server");
  assert.equal(idleTimers(f).length, 1, "the save itself schedules the question");
  return { session, save, setWriter, marks: () => f.runtime.useDirtyPreviewStore.getState().marks };
}

describe("the changed marks against the engine", () => {
  it("nothing changed: no mark. Only the MPW setting changed: the mpw node and the image node both wear one, and the preview wrote nothing", async () => {
    const { bindings, imageResult } = await runFormOnce();
    await withJobTrackingUi(async (f) => {
      const { session, save, setWriter, marks } = await openSavedGraph(f, bindings, imageResult);
      const rows = ledgerRows();
      const provided = [renderCalls, enhanceCalls];

      // Nothing changed since the run.
      await askFromSave(f);
      assert.equal(dryRuns(f).length, 1);
      assert.deepEqual(marks(), {}, "the graph is what its results were made from");

      // Only the MPW setting changed (another prompt-writer model), saved as the app saves it.
      setWriter("other-writer");
      await save();
      await askFromSave(f);
      assert.equal(dryRuns(f).length, 2);
      assert.deepEqual(marks(), { mpw: "changed", image: "changed" }, "the writer's setting is part of the image's input too");
      assert.equal(f.runtime.useDirtyPreviewStore.getState().sessionId, session.id);

      // Back to the first setting: the marks go away.
      setWriter("fake-writer");
      await save();
      await askFromSave(f);
      assert.deepEqual(marks(), {});

      assert.deepEqual(ledgerRows(), rows, "a dry run writes nothing to the ledger");
      assert.deepEqual([renderCalls, enhanceCalls], provided, "and calls neither the provider nor the prompt writer");
      assert.equal(most, 1, "never two dry runs at once");
    });
  });
});
