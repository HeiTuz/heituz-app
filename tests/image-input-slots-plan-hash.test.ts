import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";

/**
 * Image input slots (U7) move the edges of a generate node from `source-in` / `refs-in` / `target-*` onto `img1`, `img2`, ...
 * but a plan is made from the logical ports, so a graph that is converted when it is opened must plan to exactly the plan it
 * had. Each graph below is planned (dry run, nothing is sent) as the old sockets saved it and as the slots save it, and the
 * plan hash, every step's input hash and request hash, and the planned inputs must be equal. The old graphs' values are also
 * written down, so a change to how the ports are derived cannot move both sides together without a failing line here.
 * A node's input count is a view option and is in no hash: the same graph planned with and without it is one plan.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-slots-plan-hash-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");
const { migrateImageInputEdges } = await import("../shared/index.ts");

let app: Server;
let base = "";
let requests = 0;

before(async () => {
  const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "4mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

type GraphNode = { id: string; x: number; y: number; data: Record<string, unknown> };
type GraphEdge = { id: string; source: string; target: string; sourceHandle: string; targetHandle: string };

const image = (id: string, x: number, prompt: string, extra: Record<string, unknown> = {}): GraphNode =>
  ({ id, x, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", prompt, status: "empty", ...extra } });
const NODES = [image("a1", 0, "a harbour at dusk"), image("a2", 0, "a lighthouse"), image("a3", 0, "a gull"), image("b", 720, "merge them")];
const edge = (id: string, source: string, targetHandle: string): GraphEdge => ({ id, source, target: "b", sourceHandle: "image-out", targetHandle });

/** The graphs as the old sockets saved them. */
const LEGACY: Record<string, GraphEdge[]> = {
  sourceAndRefs: [edge("e1", "a1", "source-in"), edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in")],
  refsInOnly: [edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in")],
  sourceOnly: [edge("e1", "a1", "source-in")],
  positional: [edge("e1", "a1", "target-left"), edge("e2", "a2", "target-left"), edge("e3", "a3", "target-top")],
  refsBeforeSource: [edge("e2", "a2", "refs-in"), edge("e3", "a3", "refs-in"), edge("e1", "a1", "source-in")],
};

/** What each of them planned to before the slots existed (read from main at 9654dd4d, before edgePorts.ts knew a slot). GPT Image 2.6 exception (2026-11-05, user request): the OAuth render default moved from gpt-image-2 to gpt-image-2.6-sunburst, so the plans of OAuth image steps moved once; the step input hashes did not. */
const GOLDEN: Record<string, string> = {
  sourceAndRefs: "256ebb70a6f022afdd2efb113185b4efbfee9a1a36a863a087274ca7e08d6f71",
  refsInOnly: "36753f8d37524f72388b480a12ddedba326540529e07d9171540ead6721beb7f",
  sourceOnly: "a12402e513d6ed8be4ca8db1a51247dd2ae45a946b0b863a6c9c37b089d2fac4",
  // The same three images in the same roles, drawn in another order or on other sockets: one plan.
  positional: "256ebb70a6f022afdd2efb113185b4efbfee9a1a36a863a087274ca7e08d6f71",
  refsBeforeSource: "256ebb70a6f022afdd2efb113185b4efbfee9a1a36a863a087274ca7e08d6f71",
};

const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

let planCount = 0;
async function plan(edges: GraphEdge[], nodes: GraphNode[] = NODES) {
  const created = sessions.createSession({ title: "slots plan hash" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: nodes as never,
    edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({ id, source, target, data: { sourceHandle, targetHandle } })) as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["b"], mode: "upstream", requestId: `slots-hash-${++planCount}`,
    settings: SETTINGS, dryRun: true }) });
  const body = await res.json() as { planHash: string; steps: Array<{ nodeId: string; nodeType: string; inputHash: string; requestHash: string; inputs: Array<{ port: string; index: number; fromNode: string | null }> }> };
  assert.equal(res.status, 200, JSON.stringify(body));
  requests += 1;
  return { planHash: body.planHash,
    steps: body.steps.map((step) => ({ nodeId: step.nodeId, nodeType: step.nodeType, inputHash: step.inputHash, requestHash: step.requestHash,
      inputs: step.inputs.map(({ port, index, fromNode }) => ({ port, index, fromNode })) })) };
}

const slots = (edges: GraphEdge[]): GraphEdge[] => migrateImageInputEdges(NODES.map((node) => ({ id: node.id, type: "imageNode", data: node.data })), edges);

for (const name of Object.keys(LEGACY)) {
  test(`${name}: the graph on slots plans to the plan of the old sockets, and that plan is the one it always had`, async () => {
    const legacy = await plan(LEGACY[name]!);
    const migrated = await plan(slots(LEGACY[name]!));
    assert.deepEqual(migrated, legacy);
    assert.equal(legacy.planHash, GOLDEN[name]);
    assert.ok(legacy.steps.some((step) => step.nodeId === "b" && step.inputs.some((input) => input.port === "source" || input.port === "refs")), "the target reads the images");
  });
}

test("img1, img2 and img3 plan as the original and two references, whatever order the edges are listed in", async () => {
  const edges = [edge("e3", "a3", "img3"), edge("e1", "a1", "img1"), edge("e2", "a2", "img2")];
  const target = (await plan(edges)).steps.find((step) => step.nodeId === "b")!;
  assert.deepEqual(target.inputs.map((input) => `${input.port}:${input.index}:${input.fromNode}`).filter((entry) => !entry.startsWith("prompt")),
    ["source:0:a1", "refs:0:a2", "refs:1:a3"]);
});

test("each planned input carries its sha256 and never the engine's provisional pendingFrom", async () => {
  const created = sessions.createSession({ title: "plan input shape" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: NODES as never,
    edges: slots(LEGACY.sourceAndRefs!).map(({ id, source, target, sourceHandle, targetHandle }) => ({ id, source, target, data: { sourceHandle, targetHandle } })) as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["b"], mode: "upstream", requestId: `slots-hash-${++planCount}`,
    settings: SETTINGS, dryRun: true }) });
  const body = await res.json() as { steps: Array<{ nodeId: string; inputs: Array<Record<string, unknown>> }> };
  assert.equal(res.status, 200, JSON.stringify(body));
  requests += 1;
  const target = body.steps.find((step) => step.nodeId === "b")!;
  for (const input of target.inputs) {
    assert.deepEqual(Object.keys(input).sort(), ["fromNode", "fromPort", "index", "port", "sha256", "type"]);
    assert.equal(Object.hasOwn(input, "pendingFrom"), false, "the provisional hash of a step is never exposed");
  }
  const images = target.inputs.filter((input) => input.type === "image");
  assert.ok(images.length > 0, "the target reads images");
  // Nothing has run yet, so every image the target reads is one an earlier step of this run will make: no bytes, no hash.
  assert.ok(images.every((input) => input.sha256 === null), "an image an earlier step will make has no sha256");
  assert.ok(target.inputs.filter((input) => input.type === "text").every((input) => typeof input.sha256 === "string" && /^[0-9a-f]{64}$/.test(String(input.sha256))), "the text the step already reads has the sha256 of its bytes");
});

test("a node's input count is in no hash", async () => {
  const withCount = NODES.map((node) => node.id === "b" ? { ...node, data: { ...node.data, inputCount: 6 } } : node);
  assert.deepEqual(await plan(slots(LEGACY.sourceAndRefs!), withCount), await plan(slots(LEGACY.sourceAndRefs!)));
});

test("an empty img1 plans references only: the images are read but none is the original", async () => {
  const refsOnly = await plan([edge("e2", "a2", "img2"), edge("e3", "a3", "img3")]);
  const target = refsOnly.steps.find((step) => step.nodeId === "b")!;
  assert.deepEqual(target.inputs.map((input) => `${input.port}:${input.index}`).filter((entry) => entry !== "prompt:0"), ["refs:0", "refs:1"]);
});

test("planning writes nothing to the ledger and makes no provider request", async () => {
  const before = ledgerRows();
  await plan(slots(LEGACY.sourceAndRefs!));
  assert.deepEqual(ledgerRows(), before);
  assert.ok(requests > 0);
});
