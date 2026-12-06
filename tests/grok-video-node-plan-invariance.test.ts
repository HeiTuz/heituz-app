import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { canvasGraphToWorkflow, validateWorkflow } from "../shared/index.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * A Grok Video node runs through the classic video request and is never an image run step. This pins that against the real engine:
 * the same workflow is saved with and without a video node, and the dry-run plan of the image node must be the same, step for step.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-video-node-plan-"));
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
const { stopEngineMaintenanceForTests } = await import("../lib/engine/service.ts");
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
  stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// The fixture in tests/dirty-preview-mpw.test.ts replaces fetch and the timers; here the run route is reached with node:http.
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

const json = async (method: string, path: string, headers: Record<string, string>, body: unknown) =>
  await (await call(method, path, headers, body)).json() as Record<string, any>;

const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

type CanvasNode = { id: string; x: number; y: number; type?: string; data: Record<string, unknown> };
type CanvasEdge = { id: string; source: string; target: string; data: Record<string, unknown> };
type CanvasGraph = { nodes: CanvasNode[]; edges: CanvasEdge[] };

const node = (id: string, type: string | undefined, data: Record<string, unknown>): CanvasNode => ({ id, x: 0, y: 0, ...(type === undefined ? {} : { type }), data });
const promptEdge = (id: string, source: string, target: string): CanvasEdge => ({ id, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });

/** The saved shape: text -> MPW -> image, the image carrying its lane and size, the MPW node switched on with the fake writer. */
const GRAPH_A: CanvasGraph = {
  nodes: [
    node("text", "textNode", { nodeType: "text-input", prompt: "a harbour at dusk" }),
    node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" }),
    node("image", "imageNode", { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low" }),
  ],
  edges: [promptEdge("e1", "text", "mpw"), promptEdge("e2", "mpw", "image")],
};
/** Saves a graph as the app does and returns the version the plan must name. */
async function saveGraph(graph: CanvasGraph): Promise<{ sessionId: string; graphVersion: number }> {
  const session = sessions.createSession({ title: "video node plan" });
  const saved = await json("PUT", `/api/sessions/${session.id}/graph`, { "content-type": "application/json", "If-Match": String(session.graphVersion) }, { nodes: graph.nodes, edges: graph.edges });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  return { sessionId: session.id, graphVersion: saved.graphVersion as number };
}

/** The dry run the node screen asks for the image node: the body routes/runs.ts and lib/engine/planning/source.ts define. */
async function planOf(session: { sessionId: string; graphVersion: number }, requestId: string) {
  const response = await call("POST", "/api/runs", { "content-type": "application/json" }, {
    sessionId: session.sessionId, graphVersion: session.graphVersion, targets: ["image"], mode: "upstream", dryRun: true, requestId,
    // The panel's values: the node's own provider/model/size win, these stand in for the image options the node does not carry.
    settings: { quality: "low", format: "png", moderation: "low" },
  });
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.dryRun, true);
  return body;
}

/**
 * The comparable content of a plan. Left out because they name the submission or the moment, never what will be made: the plan's
 * `requestId`/`sessionId`/`graphVersion`, each step's `stepId`, `attemptId` and own `jobRequestId`, and `provenance.workflowHash`
 * (the three graphs really are three different workflows - the sink node is in one of them - so their file hash must differ).
 * `dependsOn` is compared by the ordinal of the step each id points at, because the ids themselves are drawn per plan.
 */
function planContent(plan: Record<string, any>) {
  const byStepId = new Map(plan.steps.map((step: any) => [step.stepId, step] as const));
  return {
    planHash: plan.planHash,
    mode: plan.mode,
    summary: plan.summary,
    unchanged: plan.unchanged,
    steps: plan.steps.map((step: any) => ({
      ordinal: step.ordinal, nodeId: step.nodeId, nodeType: step.nodeType, disposition: step.disposition, inputsFinal: step.inputsFinal,
      inputHash: step.inputHash, requestHash: step.requestHash, intentHash: step.intentHash, estimate: step.estimate, lane: step.lane,
      reuse: { policy: step.reuse.policy, applied: step.reuse.applied },
      inputs: step.inputs.map((input: any) => ({ port: input.port, index: input.index, type: input.type, sha256: input.sha256, pendingFrom: input.pendingFrom, fromNode: input.fromNode, fromPort: input.fromPort })),
      dependsOn: (step.dependsOn as string[]).map((id) => (byStepId.get(id) as any).ordinal).sort((a: number, b: number) => a - b),
    })),
  };
}

describe("adding a Grok Video node changes no image run plan", () => {
  // The video node reads the image node and the text node, and carries settings the image rules would refuse (1080p with references).
  const VIDEO_NODE = node("vid", "videoNode", { nodeType: "video-generate", videoResolution: "1080p", videoImageRole: "reference", videoDuration: 9, video: { duration: 9 }, imageUrl: "/generated/x.mp4", serverNodeId: "x" });
  const GRAPH_V: CanvasGraph = { nodes: [...GRAPH_A.nodes, VIDEO_NODE],
    edges: [...GRAPH_A.edges, promptEdge("e3", "text", "vid"), { id: "e4", source: "image", target: "vid", data: { sourceHandle: "image-out", targetHandle: "img1" } }] };

  it("plans the image node the same with and without it, and a dry run touches neither the ledger nor a provider", async () => {
    const rows = ledgerRows();
    const calls = [renderCalls, enhanceCalls];
    const [a, v] = [await saveGraph(GRAPH_A), await saveGraph(GRAPH_V)];
    const [planA, planV] = [await planOf(a, "video-node-a"), await planOf(v, "video-node-v")];
    assert.deepEqual(planA.steps.map((step: any) => step.nodeType), ["mpw.enhance", "image.generate"]);
    assert.ok(planV.steps.every((step: any) => step.nodeId !== "vid"), "the video node is never a step");
    assert.equal(planV.planHash, planA.planHash);
    assert.deepEqual(planContent(planV), planContent(planA));
    assert.deepEqual(ledgerRows(), rows);
    assert.deepEqual([renderCalls, enhanceCalls], calls);
  });

  it("is a valid workflow whose images arrive as refs, and a bad video setting never blocks an image run", async () => {
    const v = await saveGraph(GRAPH_V);
    const workflow = canvasGraphToWorkflow(sessions.getSession(v.sessionId)!);
    assert.equal(workflow.nodes.find((n) => n.id === "vid")!.type, "video.generate");
    assert.deepEqual(workflow.edges.filter((edge) => edge.to.node === "vid").map((edge) => edge.to.port).sort(), ["prompt", "refs"]);
    assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
    assert.equal((await call("POST", "/api/runs", { "content-type": "application/json" }, {
      sessionId: v.sessionId, graphVersion: v.graphVersion, targets: ["image"], mode: "upstream", dryRun: true, requestId: "video-node-bad-setting",
      settings: { quality: "low", format: "png", moderation: "low" },
    })).status, 200);
  });

  it("refuses the video node as an image run target", async () => {
    const v = await saveGraph(GRAPH_V);
    const response = await call("POST", "/api/runs", { "content-type": "application/json" }, {
      sessionId: v.sessionId, graphVersion: v.graphVersion, targets: ["vid"], mode: "upstream", dryRun: true, requestId: "video-node-target",
    });
    const body = await response.json() as Record<string, any>;
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(body.error.code, "RUN_TARGET_INVALID");
  });
});
