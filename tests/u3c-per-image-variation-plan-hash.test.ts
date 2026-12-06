import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";

/**
 * U3c, per image: a prompt writer's spread varies every image its batch makes,
 * not every image node. The plans of the five shapes the design names were read on claude/beginner-studio-20261025 at
 * 39738978, before the change, and are written down here:
 *
 * - H1 no spread (one node asked for 3 images) and H2 a spread over two single-image nodes must keep exactly those plans.
 * - H3 a spread over one node asked for 3 images, and H4 a spread over a 2-image node and a 1-image node, move: the batch is
 *   counted in images, the writer gets one step per image, and every copy of a node gets its own prompt (H5).
 *
 * Nothing is sent: every plan is a dry run.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-u3c-plan-hash-"));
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

const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

type Node = { id: string; x: number; y: number; data: Record<string, unknown> };
const textNode: Node = { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk", status: "empty" } };
const writer = (over: Record<string, unknown> = {}): Node => ({ id: "mpw", x: 360, y: 0,
  data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "gpt-6-luna", prompt: "", status: "empty", ...over } });
const image = (id: string, y: number, n?: number): Node => ({ id, x: 720, y,
  data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty", ...(n ? { n } : {}) } });
const edge = (source: string, target: string) => ({ id: `${source}:${target}`, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });
const WIDE = { mpwVariation: { spread: "wide" } };

const GRAPHS = {
  H1: { nodes: [textNode, writer(), image("a", 0, 3)], edges: [edge("text", "mpw"), edge("mpw", "a")] },
  H2: { nodes: [textNode, writer(WIDE), image("a", 0), image("b", 240)], edges: [edge("text", "mpw"), edge("mpw", "a"), edge("mpw", "b")] },
  H3: { nodes: [textNode, writer(WIDE), image("a", 0, 3)], edges: [edge("text", "mpw"), edge("mpw", "a")] },
  H4: { nodes: [textNode, writer(WIDE), image("a", 0, 2), image("b", 240)], edges: [edge("text", "mpw"), edge("mpw", "a"), edge("mpw", "b")] },
} as const;
type Shape = keyof typeof GRAPHS;

type Step = { nodeId: string; nodeType: string; inputHash: string; inputs: Array<{ port: string; fromNode: string | null; sha256: string | null }> };

let planCount = 0;
async function plan(shape: Shape, extra: Record<string, unknown> = {}): Promise<{ planHash: string; steps: Step[] }> {
  const graph = GRAPHS[shape];
  const created = sessions.createSession({ title: `u3c ${shape}` });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
  const targets = graph.nodes.filter((node) => node.id !== "text" && node.id !== "mpw").map((node) => node.id);
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets, mode: "upstream", requestId: `u3c-${shape}-${++planCount}`,
    settings: SETTINGS, dryRun: true, ...extra }) });
  const body = await res.json() as { planHash: string; steps: Step[] };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body;
}

const shapeOf = (body: { planHash: string; steps: Step[] }) =>
  ({ planHash: body.planHash, steps: body.steps.map((step) => `${step.nodeType}:${step.nodeId}:${step.inputHash}`) });

/** The plans before the change (read at 39738978). GPT Image 2.6 exception (2026-11-05, user request): the OAuth render default moved from gpt-image-2 to gpt-image-2.6-sunburst, so the plans of OAuth image steps moved once; the step input hashes did not. H4 keeps its pre-2.6 plan hash: it only asserts that the plan moved.
 * MPW 4.1.4 exception (2026-11-22, user request): the writer step's hash names the MPW version, so the embedded MPW moving from 3.3.13 to 4.1.4 moved every value here once. The step hashes of H1-H4 are the 4.1.4 values of the shapes they stand for (H3 as H1, H4 as H2), so the "moved" assertions below still measure the spread and not the version. */
const BEFORE: Record<Shape, { planHash: string; steps: string[] }> = {
  H1: { planHash: "ddf04873a4ce30724005e2fc050b8427ee42494295cf7cec276c22c2ee2bb9cb",
    steps: [
      "mpw.enhance:mpw:b020f42d06587053bff687bfdfec7d124fc3ad72f4df4e254be6669426bfefe0",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
    ] },
  H2: { planHash: "bcbb72e195dffa118c8b580daf0e6d7efd6016c065c846b03cc9e77e3a8d02d8",
    steps: [
      "mpw.enhance:mpw:6aa8878606b0de5fd7cc1f6c42f4f0e226ec04485a2a48b197f3c907fad2bc8b",
      "image.generate:a:588f4d5e444a4779a126285120a9051d986635b6785cbdc28927639de86314b8",
      "mpw.enhance:mpw:636695792d2421cd59548c6343be6bc9c52ba007fd0475bf76e7b16975c35d25",
      "image.generate:b:dacd3cab25fa638c44c01839c7bd3410b591bf34dfc9605d7e4b2397d753df5d",
    ] },
  H3: { planHash: "ddf04873a4ce30724005e2fc050b8427ee42494295cf7cec276c22c2ee2bb9cb",
    steps: [
      "mpw.enhance:mpw:b020f42d06587053bff687bfdfec7d124fc3ad72f4df4e254be6669426bfefe0",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
      "image.generate:a:54d9ea99fda81c99fc2adf320a8532191ad5b537dcc6f14c0f87c3f8e7fed34f",
    ] },
  H4: { planHash: "d1acc8c43de0ad091e564db28de878d9c42c617689bdd824f605cbdaa979329e",
    steps: [
      "mpw.enhance:mpw:6aa8878606b0de5fd7cc1f6c42f4f0e226ec04485a2a48b197f3c907fad2bc8b",
      "image.generate:a:588f4d5e444a4779a126285120a9051d986635b6785cbdc28927639de86314b8",
      "image.generate:a:588f4d5e444a4779a126285120a9051d986635b6785cbdc28927639de86314b8",
      "mpw.enhance:mpw:636695792d2421cd59548c6343be6bc9c52ba007fd0475bf76e7b16975c35d25",
      "image.generate:b:dacd3cab25fa638c44c01839c7bd3410b591bf34dfc9605d7e4b2397d753df5d",
    ] },
};

const mpwSteps = (body: { steps: Step[] }) => body.steps.filter((step) => step.nodeType === "mpw.enhance");
const imageSteps = (body: { steps: Step[] }, nodeId: string) => body.steps.filter((step) => step.nodeType === "image.generate" && step.nodeId === nodeId);

for (const shape of ["H1", "H2"] as const) {
  test(`${shape}: keeps the plan it had before the batch was counted in images`, async () => {
    assert.deepEqual(shapeOf(await plan(shape)), BEFORE[shape]);
  });
}

test("H3: one node asked for 3 images under a spread gets three writer steps and three different prompts", async () => {
  const body = await plan("H3");
  assert.notEqual(body.planHash, BEFORE.H3.planHash);
  const writers = mpwSteps(body);
  assert.equal(writers.length, 3, "one writer step per image");
  assert.equal(new Set(writers.map((step) => step.inputHash)).size, 3, "each told its own place (1, 2, 3 of 3)");
  const copies = imageSteps(body, "a");
  assert.equal(copies.length, 3);
  assert.equal(new Set(copies.map((step) => step.inputHash)).size, 3, "no two copies share a wish");
  for (const copy of copies) assert.equal(copy.inputs.find((input) => input.port === "prompt")?.fromNode, "mpw");
});

test("H4: a 2-image node and a 1-image node under one spread are counted as three images, so both nodes move", async () => {
  const body = await plan("H4");
  assert.notEqual(body.planHash, BEFORE.H4.planHash);
  assert.equal(mpwSteps(body).length, 3);
  assert.equal(new Set(mpwSteps(body).map((step) => step.inputHash)).size, 3);
  const before = new Map(BEFORE.H4.steps.map((line) => [line.split(":").slice(0, 2).join(":"), line.split(":")[2]]));
  const b = imageSteps(body, "b");
  assert.equal(b.length, 1);
  assert.notEqual(b[0]!.inputHash, before.get("image.generate:b"), "the single-image sibling is now prompt 3 of 3, not 2 of 2");
  assert.equal(new Set(imageSteps(body, "a").map((step) => step.inputHash)).size, 2);
});

test("planning the same graph twice gives the same plan", async () => {
  for (const shape of ["H3", "H4"] as const) assert.deepEqual(shapeOf(await plan(shape)), shapeOf(await plan(shape)));
});

test("running failed cells again tells each image the place it had: cells 2 and 3 of three ask the writer what images 2 and 3 asked", async () => {
  const full = mpwSteps(await plan("H3")).map((step) => step.inputHash);
  const again = mpwSteps(await plan("H3", { count: 2, slots: [1, 2] })).map((step) => step.inputHash);
  assert.deepEqual(again, full.slice(1), "not images 1 and 2");
  const one = mpwSteps(await plan("H3", { count: 1, slots: [2] })).map((step) => step.inputHash);
  assert.deepEqual(one, [full[2]], "a single failed cell keeps its place too");
});

test("slots must name each image of count once, inside the node's images", async () => {
  const created = sessions.createSession({ title: "u3c slots" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: GRAPHS.H3.nodes as never, edges: GRAPHS.H3.edges as never }) as { graphVersion: number };
  const ask = (extra: Record<string, unknown>) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["a"], mode: "upstream", requestId: `u3c-slots-${++planCount}`, settings: SETTINGS, dryRun: true, ...extra }) });
  assert.equal((await ask({ slots: [1] })).status, 400, "slots without count");
  assert.equal((await ask({ count: 2, slots: [1] })).status, 400, "one place per image");
  assert.equal((await ask({ count: 2, slots: [1, 1] })).status, 400, "each place once");
  assert.equal((await ask({ count: 1, slots: [3] })).status, 422, "a place beyond the node's three images");
});
