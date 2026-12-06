import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";

/**
 * The plans of the three shapes a prompt chain can have, pinned to the values they have today: a graph whose MPW node
 * carries no `mpwEnabled` at all, one that carries `false`, and one that carries `true` (and the graph a switched-off
 * MPW node is equivalent to, a text node wired straight into the image node).
 *
 * The new MPW node no longer uses `mpwEnabled`; the field is the old node's. An old graph that never wrote it and an old
 * node the user switched off must keep planning exactly as they do now, so that removing the checkbox does not quietly
 * add or drop a step of a plan the user already confirmed. Nothing here submits: every plan is a dry run.
 *
 * E bundle exception (MPW target recognition): an MPW step now
 * names the image model its text is written for (`target` in its params) and is sent the expression-strengthening direction,
 * so the request of every MPW step changed once. The shapes with an MPW step moved together (their equalities below still
 * hold); the switched-off shape has no MPW step and did not move. The pre-change values are kept in LEGACY_BEFORE_TARGET,
 * and a plan confirmed with one of them is refused with 409 PLAN_CHANGED before anything is written.
 *
 * GPT Image 2.6 exception (2026-11-05, user request): the OAuth render default moved from gpt-image-2 to gpt-image-2.6-sunburst, so the plans of OAuth image steps moved once; the step input hashes did not.
 *
 * MPW 4.1.4 exception (2026-11-22, user request): an MPW step's hash names the MPW version (`mpw.version`, lib/engine/mpw/spec.ts), so moving the embedded MPW from 3.3.13 to 4.1.4 moved every plan with an MPW step once, and the image steps that take its text. The switched-off and direct plans have no MPW step and did not move.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-mpw-plan-golden-"));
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

let app: Server;
let base = "";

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

/** The panel the app holds when it asks for this graph: every value named, none left to a default. */
const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

const textNode = { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk", status: "empty" } };
const imageNode = { id: "image", x: 720, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } };
const mpwNode = (over: Record<string, unknown> = {}) => ({ id: "mpw", x: 360, y: 0,
  data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "gpt-6-luna", prompt: "", status: "empty", ...over } });
const edge = (source: string, target: string) => ({ id: `${source}:${target}`, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });

/** The four graphs, as the canvas saves them: nodes with `{id,x,y,data}` and edges with the two logical handles. */
const GRAPHS = {
  none: { nodes: [textNode, mpwNode(), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
  on: { nodes: [textNode, mpwNode({ mpwEnabled: true }), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
  off: { nodes: [textNode, mpwNode({ mpwEnabled: false }), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
  direct: { nodes: [textNode, imageNode], edges: [edge("text", "image")] },
  // An account model node as the palette used to save it (the palette no longer offers one; MPW picks the account inside the node).
  account: { nodes: [textNode, mpwNode({ mpwEngine: "grok", mpwModel: "grok-x", authModelNode: true, mpwEnabled: true }), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
  accountOff: { nodes: [textNode, mpwNode({ mpwEngine: "grok", mpwModel: "grok-x", authModelNode: true, mpwEnabled: false }), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
  grok: { nodes: [textNode, mpwNode({ mpwEngine: "grok", mpwModel: "grok-x" }), imageNode], edges: [edge("text", "mpw"), edge("mpw", "image")] },
} as const;

const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

/** The plans of the two MPW shapes before the MPW step named its target model (planHash, then the MPW and image step input hashes). */
const LEGACY_BEFORE_TARGET = {
  none: { planHash: "c15b01ad03e6a5164feb349e478f1dd6b84fafc5317b38258c34f309afd522e7",
    inputHashes: ["f59e657b1b6fc66a2b25ee3e5be08621bb507cc1dbe12fc4196be585af5dc11c", "9053397fd4c2f40f26104402d3de46059e20df0cb5c09f3e5bd950076d6a9ffb"] },
  account: { planHash: "2c163122b9d555c6f00242eaa9a4218aa871590a90cab6b3d06c45a11327c5e4",
    inputHashes: ["4ae6a79f95f40cafb24442d55dfe2602da434af772f316abd623a10e50421de3", "c184ba849ce3071a09a938a5caf1e66aa41ae71202a6d3c05b33c593c1d8c9b6"] },
} as const;

let planCount = 0;
async function plan(graph: keyof typeof GRAPHS) {
  const created = sessions.createSession({ title: "mpw plan golden" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: GRAPHS[graph].nodes as never, edges: GRAPHS[graph].edges as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["image"], mode: "upstream", requestId: `mpw-golden-${graph}-${++planCount}`,
    settings: SETTINGS, dryRun: true }) });
  const body = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(body));
  return body as { planHash: string; steps: Array<{ nodeType: string; inputHash: string; estimate: { unit: string | null; amount: number; source: string } }> };
}

const planOf = async (graph: keyof typeof GRAPHS) => {
  const body = await plan(graph);
  return { planHash: body.planHash, steps: body.steps.map((step) => ({ nodeType: step.nodeType, inputHash: step.inputHash, estimate: step.estimate })) };
};

test("a graph whose MPW node carries no mpwEnabled at all keeps today's plan", async () => {
  const actual = await planOf("none");
  assert.equal(actual.planHash, "618afcf589755e708ff8c2612ee813c9606d3e7c8a18afffb6ad45be1e54673f");
  assert.deepEqual(actual.steps, [
    { nodeType: "mpw.enhance", inputHash: "b020f42d06587053bff687bfdfec7d124fc3ad72f4df4e254be6669426bfefe0",
      estimate: { unit: "text", amount: 1, source: "mpw-subscription-text-call" } },
    { nodeType: "image.generate", inputHash: "54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
      estimate: { unit: "images", amount: 1, source: "subscription-image-count" } },
  ]);
});

test("a graph whose MPW node is switched off keeps today's plan, which is the plan of no MPW node at all", async () => {
  const actual = await planOf("off");
  assert.equal(actual.planHash, "04496708ff9c7acfa0501de3ce29ff463a093bc4b3964d6c91edda2bc5d20e7e");
  assert.deepEqual(actual.steps, [
    { nodeType: "image.generate", inputHash: "656458905713dc4e031e6ffc39634fb800a7e83c68764e27e0a11b71be7c38e4",
      estimate: { unit: "images", amount: 1, source: "subscription-image-count" } },
  ]);
  assert.deepEqual(actual, await planOf("direct"), "a switched-off MPW node is the same plan as a graph without one");
});

test("the old field's absence and its true value are one plan", async () => {
  assert.deepEqual(await planOf("none"), await planOf("on"));
});

test("the MPW step is in the plan when the chain stands, and out of it when the node is switched off", async () => {
  assert.ok((await planOf("none")).steps.some((step) => step.nodeType === "mpw.enhance"), "the chain's prompt step is planned");
  assert.ok(!(await planOf("off")).steps.some((step) => step.nodeType === "mpw.enhance"), "a switched-off prompt step is not");
});

test("planning the same graph twice gives the same hash", async () => {
  assert.equal((await planOf("none")).planHash, (await planOf("none")).planHash);
});

test("a dry run writes nothing to the ledger", async () => {
  const before = ledgerRows();
  await planOf("none");
  await planOf("off");
  assert.deepEqual(ledgerRows(), before);
});

test("a saved account model node keeps today's plan, which is the plan of an MPW node on the same account and model", async () => {
  const actual = await planOf("account");
  assert.equal(actual.planHash, "04ae362f24cf64f23877828f31b621e7048fb13321b37e4e38e9f18f351bd00a");
  assert.deepEqual(actual.steps.map((step) => step.nodeType), ["mpw.enhance", "image.generate"]);
  assert.deepEqual(actual.steps.map((step) => step.inputHash), ["49c7fe5df115f13df2965a73916f7f674e6dbdaaf302d561d78f8b4576aa747f", "3409cf4eae0ead0d8e9033a07c1fae7f4c45005aefebc594b5470594ceca044f"]);
  // The account model node always ran, whatever its own switch said; that stays so.
  assert.deepEqual(await planOf("accountOff"), actual);
  assert.deepEqual(await planOf("grok"), actual);
});

test("the MPW target recognition moved the MPW plans once; a plan confirmed before it is refused with PLAN_CHANGED and writes nothing", async () => {
  for (const graph of ["none", "account"] as const) {
    const actual = await planOf(graph);
    const legacy = LEGACY_BEFORE_TARGET[graph];
    assert.notEqual(actual.planHash, legacy.planHash, `${graph}: the plan hash moved`);
    actual.steps.forEach((step, index) => assert.notEqual(step.inputHash, legacy.inputHashes[index], `${graph}: step ${index} moved`));
  }
  const created = sessions.createSession({ title: "mpw plan golden stale" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: GRAPHS.none.nodes as never, edges: GRAPHS.none.edges as never }) as { graphVersion: number };
  const before = ledgerRows();
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["image"], mode: "upstream", requestId: "mpw-golden-stale-plan",
    settings: SETTINGS, expectedPlanHash: LEGACY_BEFORE_TARGET.none.planHash }) });
  const body = await res.json() as { error?: { code?: string; details?: { planHash?: string; expectedPlanHash?: string } } };
  assert.equal(res.status, 409, JSON.stringify(body));
  assert.equal(body.error?.code, "PLAN_CHANGED");
  assert.equal(body.error?.details?.expectedPlanHash, LEGACY_BEFORE_TARGET.none.planHash);
  assert.equal(body.error?.details?.planHash, "618afcf589755e708ff8c2612ee813c9606d3e7c8a18afffb6ad45be1e54673f", "the server's plan is today's plan of the same graph");
  assert.deepEqual(ledgerRows(), before, "the stale plan stopped before a run, step or attempt was written");
});

const twoImages = (writer: Record<string, unknown>) => ({
  nodes: [textNode, mpwNode(writer), { ...imageNode, id: "a" }, { ...imageNode, id: "b", y: 240 }] as Array<{ id: string; x: number; y: number; data: Record<string, unknown> }>,
  edges: [edge("text", "mpw"), edge("mpw", "a"), edge("mpw", "b")],
});

async function writerHashFor(graph: ReturnType<typeof twoImages>, target: string): Promise<string> {
  const created = sessions.createSession({ title: "mpw spread" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: [target], mode: "upstream", requestId: `mpw-spread-${++planCount}`, settings: SETTINGS, dryRun: true }) });
  const body = await res.json() as { steps: Array<{ nodeType: string; inputHash: string }> };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.steps.find((step) => step.nodeType === "mpw.enhance")!.inputHash;
}

test("U3c: a writer's spread gives each image node it feeds its own place, the same whichever one node is run", async () => {
  const plain = twoImages({});
  const wide = twoImages({ mpwVariation: { spread: "wide" } });
  const plainA = await writerHashFor(plain, "a");
  assert.equal(await writerHashFor(plain, "b"), plainA, "without a spread both nodes ask the writer the same");
  const wideA = await writerHashFor(wide, "a"), wideB = await writerHashFor(wide, "b");
  assert.notEqual(wideA, plainA, "node a, run on its own, is still told it is prompt 1 of 2");
  assert.notEqual(wideB, plainA, "and node b that it is prompt 2 of 2");
  assert.notEqual(wideA, wideB, "each node has its own place");
  assert.equal(await writerHashFor(wide, "a"), wideA, "planning again gives the same place");
  const withSink = { nodes: [...wide.nodes, { id: "sink", x: 1080, y: 0, data: { nodeType: "text-save" } }], edges: [...wide.edges, edge("mpw", "sink")] };
  assert.equal(await writerHashFor(withSink, "a"), wideA, "a text-save node fed by the writer is not one of the images the spread varies");
});
