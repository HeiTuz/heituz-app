/**
 * A Grok generate node whose workflow draft is in the direct prompt mode sends the user's own text: the planner chat call
 * (and the web search that rides on it) is never made, and the image POST carries the generation prompt as it is. While the
 * planner is switched on (`grokProvider.planner`, off by default), any other mode keeps it; with it off no mode plans. The run is the real `POST /api/runs` of the real engine against a fake `api.x.ai`, counted at the
 * fake upstream; nothing below the route is mocked.
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { ServerResponse, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import type { Express } from "express";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const ARTIFACT = "https://fixture.invalid/direct-planner.png";
const MODEL = "grok-imagine-image-2.0";
const PLANNED_PROMPT = "planned rewrite that the user never wrote";
const USER_PROMPT = "a woman in a linen shirt reading by the window";

function xaiUpstream(artifactBytes: Buffer) {
  return (call: UpstreamCall): Response | Promise<Response> => {
    if (call.method === "GET") {
      if (call.url === "https://api.x.ai/v1/models") return Response.json({ data: [{ id: MODEL }] });
      assert.equal(call.url, ARTIFACT, `unexpected pinned GET: ${call.url}`);
      return new Response(new Uint8Array(artifactBytes), { headers: { "content-type": "image/png" } });
    }
    const url = new URL(call.url);
    assert.equal(url.origin, "https://api.x.ai", `unexpected upstream host: ${call.url}`);
    if (url.pathname === "/v1/models") return Response.json({ data: [{ id: MODEL }] });
    if (url.pathname === "/v1/responses") {
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "brief: a window" }] }] });
    }
    if (url.pathname === "/v1/chat/completions") {
      return Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: {
        name: "generate_image", arguments: JSON.stringify({ prompt: PLANNED_PROMPT }) } }] } }] });
    }
    if (url.pathname === "/v1/images/edits" || url.pathname === "/v1/images/generations") {
      return Response.json({ data: [{ url: ARTIFACT }], usage: { cost_in_usd_ticks: 7 } });
    }
    return assert.fail(`unexpected upstream request: ${call.url}`);
  };
}

function inProcessGet(app: Express, path: string): Promise<{ status: number; body: string }> {
  const req = new Readable({ read() {} }) as unknown as IncomingMessage;
  const writable = req as unknown as { method: string; url: string; headers: Record<string, string>; push(chunk: null): void };
  writable.method = "GET";
  writable.url = path;
  writable.headers = { host: "127.0.0.1" };
  writable.push(null);
  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const shim = res as unknown as { write(chunk?: unknown): boolean; end(chunk?: unknown): void };
  return new Promise((resolve, reject) => {
    const collect = (chunk: unknown) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== "function") chunks.push(Buffer.from(chunk as Uint8Array));
    };
    shim.write = (chunk?: unknown) => { collect(chunk); return true; };
    shim.end = (chunk?: unknown) => { collect(chunk); resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }); };
    res.on("error", reject);
    (app as unknown as { handle(request: unknown, response: unknown): void }).handle(req, res);
  });
}

interface StepView { nodeType: string; state: string; attempts: Array<{ result: { filename: string } | null }> }
interface RunView { state: string; steps: StepView[] }

async function settledView(app: Express, requestId: string, timeoutMs = 20_000): Promise<RunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await inProcessGet(app, `/api/runs/${encodeURIComponent(requestId)}`);
    assert.equal(response.status, 200, response.body);
    const view = JSON.parse(response.body) as RunView;
    if (!["planned", "running"].includes(view.state)) return view;
    if (Date.now() > deadline) throw new Error(`run ${requestId} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface CaseOptions { n: number; requestId: string; promptMode?: "direct" | "auto"; reference?: boolean; webSearchEnabled?: boolean }
interface CaseResult { planHash: string; view: RunView }

/** One saved workflow: a Grok generate node (with a draft in `promptMode` when given) and, when asked, an element reference on it. */
async function runCase(f: RouteCase, app: Express, options: CaseOptions): Promise<CaseResult> {
  const sessions = await import("../lib/sessionStore.ts");
  const assets = await import("../lib/assetsStore.ts");
  const draft = options.promptMode
    ? { workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], requestOptions: {}, promptMode: options.promptMode } }
    : {};
  const nodes: Array<Record<string, unknown>> = [
    { id: "gen", x: 200, y: 0, data: { provider: "grok", model: MODEL, size: "1024x1024", n: options.n, prompt: USER_PROMPT, status: "empty", ...draft } },
  ];
  const edges: Array<Record<string, unknown>> = [];
  if (options.reference) {
    const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#2f6d3a" } }).png().toBuffer();
    await writeFile(join(f.generatedDir, "direct-reference.png"), bytes);
    const element = assets.createAsset({ kind: "element", name: "Frontal",
      metadata: { elementKind: "scene", name: "Frontal", refs: ["direct-reference.png"] } });
    nodes.unshift({ id: "el", x: 0, y: 0, type: "elementReferenceNode",
      data: { nodeType: "element-reference", elementId: element.id, elementName: "Frontal", refCount: 1, missing: false } });
    edges.push({ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } });
  }
  const created = sessions.createSession({ title: "grok direct planner" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes, edges } as never) as { graphVersion: number };
  const body = { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["gen"], mode: "upstream", requestId: options.requestId,
    settings: { quality: "low", format: "png", moderation: "low", webSearchEnabled: options.webSearchEnabled ?? false } };
  const dry = await f.postTo("/api/runs", { ...body, dryRun: true });
  assert.equal(dry.status, 200, await dry.clone().text());
  const { planHash } = await dry.json() as { planHash: string };
  const submitted = await f.postTo("/api/runs", { ...body, expectedPlanHash: planHash });
  assert.equal(submitted.status, 202, await submitted.clone().text());
  return { planHash, view: await settledView(app, options.requestId) };
}

const pathOf = (call: UpstreamCall) => new URL(call.url).pathname;
const countOf = (f: RouteCase, path: string) => f.calls.filter((call) => call.method === "POST" && pathOf(call) === path).length;
const imagePosts = (f: RouteCase) => f.calls.filter((call) => call.method === "POST"
  && (pathOf(call) === "/v1/images/edits" || pathOf(call) === "/v1/images/generations"));

async function sidecarsOf(f: RouteCase, view: RunView): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const step of view.steps.filter((entry) => entry.nodeType === "image.generate")) {
    const filename = step.attempts.find((attempt) => attempt.result)?.result?.filename;
    assert.ok(filename, "a stored result");
    out.push(JSON.parse(await readFile(join(f.generatedDir, `${filename!}.json`), "utf8")) as Record<string, unknown>);
  }
  return out;
}

if (executionTestProcess(import.meta.url)) describe("a direct Grok node skips the planner", { concurrency: false }, () => {
  let harness: RouteHarness;
  let artifactBytes: Buffer;
  let app: Express;
  before(async () => {
    harness = await openRouteHarness();
    artifactBytes = await sharp({ create: { width: 6, height: 6, channels: 3, background: "#c8a04a" } }).png().toBuffer();
  });
  after(async () => { await harness?.close(); });

  const run = (body: (f: RouteCase) => Promise<void>, grokPlanner = true) => harness.run("node", {
    grokPlanner,
    upstream: xaiUpstream(artifactBytes),
    configureApp: async (registered, ctx) => {
      app = registered;
      (await import("../routes/runs.ts")).registerRunRoutes(registered, ctx);
    },
  }, body);

  it("direct, eight images with a reference: no planner call, the user's sentence on every edit, no revised prompt", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 8, requestId: "direct-ref8", promptMode: "direct", reference: true });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 0, "no planner call");
      assert.equal(countOf(fixture, "/v1/responses"), 0, "no web search call");
      const posts = imagePosts(fixture);
      assert.equal(posts.length, 8);
      const wirePrompts = posts.map((call) => {
        assert.equal(pathOf(call), "/v1/images/edits");
        return (JSON.parse(call.body) as { prompt: string }).prompt;
      });
      for (const prompt of wirePrompts) {
        assert.equal(prompt, USER_PROMPT, "the wire carries the user's sentence as written");
      }
      const sidecars = await sidecarsOf(fixture, view);
      assert.equal(sidecars.length, 8);
      for (const sidecar of sidecars) {
        assert.equal(sidecar.promptMode, "direct");
        assert.equal(sidecar.revisedPrompt, null, "nothing rewrote the prompt");
        assert.equal(sidecar.prompt, USER_PROMPT);
        assert.equal(sidecar.webSearchCalls, 0);
      }
      await fixture.waitSettled();
    });
  });

  it("direct without a reference goes to generations with the user's sentence and no planner", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 2, requestId: "direct-plain2", promptMode: "direct" });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 0);
      const posts = imagePosts(fixture);
      assert.equal(posts.length, 2);
      for (const call of posts) {
        assert.equal(pathOf(call), "/v1/images/generations");
        assert.ok((JSON.parse(call.body) as { prompt: string }).prompt.includes(USER_PROMPT));
      }
      await fixture.waitSettled();
    });
  });

  it("direct with the node's web search switched on still makes no planner or search call", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 1, requestId: "direct-search", promptMode: "direct", webSearchEnabled: true });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 0);
      assert.equal(countOf(fixture, "/v1/responses"), 0);
      assert.equal(imagePosts(fixture).length, 1);
      await fixture.waitSettled();
    });
  });

  it("planner on, not direct: the planner runs once per image and its rewrite is what Grok draws", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 1, requestId: "auto-plan1" });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 1, "one planner call");
      const posts = imagePosts(fixture);
      assert.equal(posts.length, 1);
      assert.equal((JSON.parse(posts[0]!.body) as { prompt: string }).prompt, PLANNED_PROMPT);
      const [sidecar] = await sidecarsOf(fixture, view);
      assert.equal(sidecar!.revisedPrompt, PLANNED_PROMPT);
      await fixture.waitSettled();
    });
  });

  it("planner on, an explicit auto draft plans too, and the plan hash names the mode", async () => {
    await run(async (fixture) => {
      const auto = await runCase(fixture, app, { n: 1, requestId: "auto-draft", promptMode: "auto" });
      assert.equal(countOf(fixture, "/v1/chat/completions"), 1);
      await fixture.waitSettled();
      const direct = await runCase(fixture, app, { n: 1, requestId: "direct-hash", promptMode: "direct" });
      assert.notEqual(auto.planHash, direct.planHash, "the mode is part of what the plan names (nodeStepParams)");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 1, "the direct run added no planner call");
      await fixture.waitSettled();
    });
  });

  it("planner off (the default), auto mode: no planner or search call, the user's sentence on the wire, no revised prompt", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 2, requestId: "off-auto", promptMode: "auto", webSearchEnabled: true });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 0, "no planner call");
      assert.equal(countOf(fixture, "/v1/responses"), 0, "no web search call, whatever the saved toggle says");
      const posts = imagePosts(fixture);
      assert.equal(posts.length, 2);
      for (const call of posts) assert.equal((JSON.parse(call.body) as { prompt: string }).prompt, USER_PROMPT);
      for (const sidecar of await sidecarsOf(fixture, view)) {
        assert.equal(sidecar.revisedPrompt, null);
        assert.equal(sidecar.webSearchCalls, 0);
        assert.equal(sidecar.prompt, USER_PROMPT);
      }
      await fixture.waitSettled();
    }, false);
  });

  it("planner off with no draft at all, and with a reference: still the user's sentence through edits", async () => {
    await run(async (fixture) => {
      const { view } = await runCase(fixture, app, { n: 1, requestId: "off-nodraft-ref", reference: true });
      assert.equal(view.state, "succeeded");
      assert.equal(countOf(fixture, "/v1/chat/completions"), 0);
      assert.equal(countOf(fixture, "/v1/responses"), 0);
      const [post] = imagePosts(fixture);
      assert.equal(pathOf(post!), "/v1/images/edits");
      assert.equal((JSON.parse(post!.body) as { prompt: string }).prompt, USER_PROMPT);
      await fixture.waitSettled();
    }, false);
  });

  it("neither the planner switch nor qualityHigh moves a saved graph's plan hash, a saved web search value included", async () => {
    const hashes: string[] = [];
    for (const grokPlanner of [false, true]) {
      await run(async (fixture) => {
        fixture.ctx.config = { ...fixture.ctx.config, grokProvider: { ...fixture.ctx.config.grokProvider, qualityHigh: grokPlanner ? "high" : "auto" } };
        const sessions = await import("../lib/sessionStore.ts");
        const created = sessions.createSession({ title: "grok planner hash" });
        const nodes = [{ id: "gen", x: 200, y: 0, data: { provider: "grok", model: MODEL, size: "1024x1024", n: 1, prompt: USER_PROMPT, status: "empty",
          workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { webSearchEnabled: true, quality: "high" } } } }];
        const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes, edges: [] } as never) as { graphVersion: number };
        const dry = await fixture.postTo("/api/runs", { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["gen"], mode: "upstream",
          requestId: `hash-${grokPlanner}`, dryRun: true, settings: { quality: "low", format: "png", moderation: "low", webSearchEnabled: true } });
        assert.equal(dry.status, 200, await dry.clone().text());
        hashes.push(((await dry.json()) as { planHash: string }).planHash);
        assert.equal(countOf(fixture, "/v1/chat/completions"), 0, "a dry run calls nothing");
      }, grokPlanner);
    }
    assert.equal(hashes.length, 2);
    assert.equal(hashes[0], hashes[1], "the flags change the wire, never the plan");
  });
});
