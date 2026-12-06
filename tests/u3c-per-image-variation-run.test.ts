import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * U3c, per image, run end to end against a fake prompt writer and a fake provider: one image node asked for two images under
 * a writer with a spread. The writer is asked twice, told "1 of 2" and "2 of 2", and each image is sent the text written for it.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-u3c-run-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { MpwService } = await import("../lib/mpw/service.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");

const directions: Array<{ index: number; count: number } | null> = [];
const renderedPrompts: string[] = [];
let provider: Server;
let app: Server;
let base = "";

before(async () => {
  const png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post("/v1/responses", (req, res) => {
    renderedPrompts.push(JSON.stringify(req.body));
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (req, res) => {
    renderedPrompts.push(JSON.stringify(req.body));
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const mpwService = new MpwService({
    codex: {
      async enhance({ input, direction }) {
        const variation = direction?.variation;
        directions.push(variation ? { index: variation.index, count: variation.count } : null);
        return { finalPrompt: `WRITTEN ${variation ? `${variation.index}/${variation.count}` : "plain"}: ${input}` };
      },
    },
  });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
    mpwService,
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "fake-writer", claude: "claude-x", grok: "grok-x" } } };
const edge = (source: string, target: string) => ({ id: `${source}:${target}`, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });
const graphOf = (n: number) => ({
  nodes: [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: `a harbour at dusk ${n} ${Date.now()}`, status: "empty" } },
    { id: "mpw", x: 360, y: 0, data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "fake-writer", prompt: "", status: "empty", mpwVariation: { spread: "wide" } } },
    { id: "a", x: 720, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty", n } },
  ],
  edges: [edge("text", "mpw"), edge("mpw", "a")],
});
const GRAPH = {
  nodes: [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: `a harbour at dusk ${Date.now()}`, status: "empty" } },
    { id: "mpw", x: 360, y: 0, data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "fake-writer", prompt: "", status: "empty", mpwVariation: { spread: "wide" } } },
    { id: "a", x: 720, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty", n: 2 } },
  ],
  edges: [edge("text", "mpw"), edge("mpw", "a")],
};

async function settled(requestId: string): Promise<any> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const view = await (await fetch(`${base}/api/runs/${requestId}`)).json() as any;
    if (view.state && !["planned", "running", "awaiting_user"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

test("each of the node's two images is written its own prompt and sent it", async () => {
  const created = sessions.createSession({ title: "u3c run" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: GRAPH.nodes as never, edges: GRAPH.edges as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["a"], mode: "upstream", requestId: "u3c-run", settings: SETTINGS }) });
  assert.equal(res.status, 202, await res.clone().text());
  const view = await settled("u3c-run");
  assert.equal(view.state, "succeeded", JSON.stringify(view.steps?.map((step: any) => [step.nodeType, step.state, step.error])));

  assert.deepEqual(directions.map((place) => place && `${place.index}/${place.count}`).sort(), ["1/2", "2/2"], "the writer is asked once per image, each told its place");
  const writers = view.steps.filter((step: any) => step.nodeType === "mpw.enhance");
  const images = view.steps.filter((step: any) => step.nodeType === "image.generate");
  assert.equal(writers.length, 2);
  assert.equal(images.length, 2);
  const sent = images.map((step: any) => step.clientSnapshot.request.prompt as string).sort();
  assert.match(sent[0]!, /^WRITTEN 1\/2: /);
  assert.match(sent[1]!, /^WRITTEN 2\/2: /);
  for (const place of ["1/2", "2/2"]) assert.ok(renderedPrompts.some((body) => body.includes(`WRITTEN ${place}`)), `the provider got prompt ${place}`);
});

test("twelve images come back in image order: the writer's steps run 1 to 12, not 1, 10, 11, 12, 2", async () => {
  const graph = graphOf(12);
  const created = sessions.createSession({ title: "u3c run 12" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    sessionId: created.id, graphVersion: saved.graphVersion, targets: ["a"], mode: "upstream", requestId: "u3c-run-12", settings: SETTINGS }) });
  assert.equal(res.status, 202, await res.clone().text());
  const view = await settled("u3c-run-12");
  assert.equal(view.state, "succeeded");
  const writers = view.steps.filter((step: any) => step.nodeType === "mpw.enhance").sort((a: any, b: any) => a.ordinal - b.ordinal);
  assert.deepEqual(writers.map((step: any) => /^WRITTEN (\d+)\/12:/.exec(step.resultText)?.[1]), Array.from({ length: 12 }, (_, index) => String(index + 1)));
  const images = view.steps.filter((step: any) => step.nodeType === "image.generate").sort((a: any, b: any) => a.ordinal - b.ordinal);
  assert.deepEqual(images.map((step: any) => /^WRITTEN (\d+)\/12:/.exec(step.clientSnapshot.request.prompt)?.[1]), Array.from({ length: 12 }, (_, index) => String(index + 1)));
});
