import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { canvasGraphToWorkflow, validateWorkflow } from "../shared/index.ts";
import { NODE_TYPE_REGISTRY } from "../shared/workflow/nodeTypes.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * A text-save node is a local sink (it shows and files the sentence an upstream text or MPW node wrote); it is never planned, priced
 * or hashed. This test pins that as a baseline: the very same workflow is saved three times against the real engine - without a
 * text-save node, with one fed by the MPW node, and with one fed straight from the text node - and the dry-run plan of each must be
 * the plan of the others, step for step. Only a dry run is ever asked for, so the ledger, the provider and the fake prompt writer
 * must stay untouched, and wiring an image into the text sink must be refused by the same port rules every other node obeys.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-text-save-plan-"));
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
/** The sink fed by the prompt writer. */
const GRAPH_B: CanvasGraph = { nodes: [...GRAPH_A.nodes, node("txt", "textSaveNode", { nodeType: "text-save" })],
  edges: [...GRAPH_A.edges, promptEdge("e3", "mpw", "txt")] };
/** The sink fed straight from the text node. */
const GRAPH_C: CanvasGraph = { nodes: GRAPH_B.nodes, edges: [...GRAPH_A.edges, promptEdge("e3", "text", "txt")] };

/** Saves a graph as the app does and returns the version the plan must name. */
async function saveGraph(graph: CanvasGraph): Promise<{ sessionId: string; graphVersion: number }> {
  const session = sessions.createSession({ title: "text save plan" });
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

describe("adding a text-save node changes no run plan", () => {
  it("graphs with and without the sink plan identically, and a dry run touches neither the ledger nor a provider", async () => {
    const rows = ledgerRows();
    const calls = [renderCalls, enhanceCalls];
    const [a, b, c] = [await saveGraph(GRAPH_A), await saveGraph(GRAPH_B), await saveGraph(GRAPH_C)];
    const [planA, planB, planC] = [await planOf(a, "text-save-a"), await planOf(b, "text-save-b"), await planOf(c, "text-save-c")];

    // The sink makes no step of its own: the run is the prompt step and the image step, in every one of the three graphs.
    assert.deepEqual(planA.steps.map((step: any) => step.nodeType), ["mpw.enhance", "image.generate"]);
    assert.equal(planA.steps.length, 2);
    for (const plan of [planA, planB, planC]) {
      assert.ok(plan.steps.every((step: any) => step.nodeId !== "txt"), "the text sink is never a step");
    }

    assert.equal(planB.planHash, planA.planHash, "the sink fed by the prompt writer is not part of the plan");
    assert.equal(planC.planHash, planA.planHash, "nor is the sink fed by the text node");
    assert.deepEqual(planContent(planB), planContent(planA));
    assert.deepEqual(planContent(planC), planContent(planA));

    assert.deepEqual(ledgerRows(), rows, "a dry run writes nothing to the ledger");
    assert.deepEqual([renderCalls, enhanceCalls], calls, "and calls neither the provider nor the prompt writer");
  });
});

describe("the text-save node in the registry and in the workflow", () => {
  it("takes one text prompt, has no output, and converts to a valid workflow", async () => {
    assert.deepEqual(NODE_TYPE_REGISTRY["text.save"].inputs, { prompt: { type: "text", many: false } });
    assert.deepEqual(NODE_TYPE_REGISTRY["text.save"].outputs, {});

    const b = await saveGraph(GRAPH_B);
    const workflow = canvasGraphToWorkflow(sessions.getSession(b.sessionId)!);
    assert.equal(workflow.nodes.find((n) => n.id === "txt")!.type, "text.save");
    assert.deepEqual(workflow.edges.find((edge) => edge.to.node === "txt")!.to, { node: "txt", port: "prompt" });
    assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
  });

  it("refuses an image edge into the text sink: it is a type clash, not a missing port", () => {
    const wrong: CanvasGraph = { nodes: [...GRAPH_A.nodes, node("txt", "textSaveNode", { nodeType: "text-save" })],
      edges: [...GRAPH_A.edges, { id: "e3", source: "image", target: "txt", data: { sourceHandle: "image-out", targetHandle: "prompt-in" } }] };
    const result = validateWorkflow(canvasGraphToWorkflow(wrong));
    assert.equal(result.ok, false);
    // Both ports exist here (`image` on image.generate, `prompt` on text.save), so the rule this tripped is the type one:
    // an image output can never feed the text sink's single text input.
    assert.deepEqual(result.issues.map((issue) => issue.code), ["EDGE_TYPE_MISMATCH"]);
  });

  it("refuses the sink as a run target", async () => {
    const b = await saveGraph(GRAPH_B);
    const response = await call("POST", "/api/runs", { "content-type": "application/json" }, {
      sessionId: b.sessionId, graphVersion: b.graphVersion, targets: ["txt"], mode: "upstream", dryRun: true, requestId: "text-save-target",
    });
    const body = await response.json() as Record<string, any>;
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(body.error.code, "RUN_TARGET_INVALID");
  });
});
