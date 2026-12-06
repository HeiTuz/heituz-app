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
 * "Generate anew" over a node asked for several images. The user's decision names the node's attempt in doubt; it is a decision
 * over the node, so every image of the new run carries it, not only the first. Before the fix only the first copy did: when a
 * copy's prompt is written in the same run (an MPW step that runs again) its wish becomes final just before it is sent, the doubt
 * of that same wish is found, and the copy without the decision was refused with RUN_STEP_UNCERTAIN. That happens when the image
 * in doubt is a later one and its own wish comes again: with a prompt per image (U3c) always, with one prompt for both only when
 * the first image has not fulfilled the wish yet; the decision is recorded on every image either way.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-anew-copies-"));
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
const ledger = await import("../lib/engine/ledger.ts");

/** What the fake provider does with the next image requests; it succeeds when nothing is scripted. */
const script: Array<"drop" | "success" | "reject"> = [];
let renderCalls = 0;
let provider: Server;
let app: Server;
let base = "";

before(async () => {
  const png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (_req, res) => {
    renderCalls += 1;
    const action = script.shift() ?? "success";
    if (action === "drop") { res.socket?.destroy(); return; }
    if (action === "reject") { res.status(400).json({ error: { message: "bad request", code: "invalid_value" } }); return; }
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  // Like a real writer, a direction "prompt k of n" gives another text; with no direction every call writes the same.
  const mpwService = new MpwService({ codex: { async enhance({ input, direction }) {
    return { finalPrompt: `WRITTEN${direction?.variation ? ` ${direction.variation.index}` : ""}: ${input}` };
  } } });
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

function graph(writer: Record<string, unknown>) {
  const created = sessions.createSession({ title: "anew copies" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, edges: [edge("text", "mpw"), edge("mpw", "a")] as never, nodes: [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: `a harbour at dusk ${Date.now()} ${Math.random()}`, status: "empty" } },
    { id: "mpw", x: 360, y: 0, data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "fake-writer", prompt: "", status: "empty", ...writer } },
    { id: "a", x: 720, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty", n: 2 } },
  ] as never }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion };
}

const run = (target: { sessionId: string; graphVersion: number }, requestId: string, extra: Record<string, unknown> = {}) =>
  fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    ...target, targets: ["a"], mode: "upstream", requestId, settings: SETTINGS, ...extra }) });

async function settled(requestId: string): Promise<any> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const view = await (await fetch(`${base}/api/runs/${requestId}`)).json() as any;
    if (view.state && !["planned", "running", "awaiting_user"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

const imageAttempts = (view: any) => ledger.listAttempts(service.getRunCore().db, { runId: view.runId })
  .filter((attempt) => view.steps.some((step: any) => step.nodeType === "image.generate" && step.stepId === attempt.stepId));

for (const [slug, label, writer] of [["same", "one prompt for both images", {}], ["varied", "a prompt per image (U3c)", { mpwVariation: { spread: "wide" } }]] as const) {
  test(`generate anew over a node of two images: both images carry the decision, and the second is sent when the first fails (${label})`, async () => {
    const target = graph(writer);
    // The first image is made, the second is dropped: the node's attempt in doubt is its second image.
    script.push("success", "drop");
    const started = await run(target, `doubt-${slug}`);
    assert.equal(started.status, 202, await started.clone().text());
    const first = await settled(`doubt-${slug}`);
    assert.equal(first.state, "unknown");
    const doubt = imageAttempts(first).find((attempt) => attempt.status === "unknown");
    assert.ok(doubt, "the dropped image is in doubt");
    assert.equal(imageAttempts(first).filter((attempt) => attempt.status === "succeeded").length, 1);

    const before = renderCalls;
    // The new run's first image is refused by the provider, so the wish is still not fulfilled when the second image is checked.
    // The prompt step runs again (not taken from the first run), so each image's wish is final only just before it is sent.
    script.push("reject");
    const res = await run(target, `anew-${slug}`, { supersedesAttemptId: doubt.id, upstreamReuse: "never" });
    assert.equal(res.status, 202, await res.clone().text());
    const view = await settled(`anew-${slug}`);
    const images = view.steps.filter((step: any) => step.nodeType === "image.generate");
    assert.deepEqual(images.map((step: any) => step.state), ["failed", "succeeded"],
      `the second image is sent under the user's decision, not refused as uncertain: ${JSON.stringify(images.map((step: any) => step.attempts.at(-1)?.reasonCode ?? step.reasonCode))}`);
    assert.equal(renderCalls - before, 2, "both images reached the provider");
    assert.deepEqual(imageAttempts(view).map((attempt) => attempt.supersedes), [doubt.id, doubt.id], "every image of the node carries the user's decision");
  });
}
