/**
 * A saved workflow whose "이미지 불러오기" (element-reference) node feeds a Grok generate node: the character photo the
 * element names has to reach the *wire* of every one of the node's `n` calls, and the node's own `grok:3:4:1k` size has to
 * reach xAI as `aspect_ratio: "3:4"`.
 *
 * This runs the real `POST /api/runs` of the real engine (routes/runs.ts, the ledger, the planner, the run executor) with
 * the node surface registered on the same app, and the real Grok lane against a fake `api.x.ai`. Nothing here is mocked
 * below the route: the reference is read from the library file, hashed, planned, sent as a data URL and downloaded again
 * through the pinned image transport. The second half of the case is the idempotency contract: the same body under the same
 * `requestId` is answered from the ledger (200, `deduplicated: true`), with no new run and no new Grok call.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { ServerResponse, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import type { Express } from "express";
import sharp from "sharp";
import { GROK_FIXTURE_BEARER } from "./_grokAuthFixture.ts";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const ARTIFACT = "https://fixture.invalid/wire-reference.png";
const LIBRARY_NAME = "frontal-reference.png";
const MODEL = "grok-imagine-image-2.0";
const PLANNED_PROMPT = "planned wire fixture";
/** The node sizes this case pins, and the `aspect_ratio` xAI has to be asked for (lib/grokSizeMapper.ts). */
const GROK_SIZE = "grok:3:4:1k";
const PANEL_SIZE = "1024x1024";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The planner answer the Grok lane needs before its render; the same prompt for every call, so the eight bodies compare. */
function plannerReply(): Response {
  return Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: {
    name: "generate_image", arguments: JSON.stringify({ prompt: PLANNED_PROMPT }) } }] } }] });
}

function xaiUpstream(artifactBytes: Buffer) {
  return (call: UpstreamCall): Response | Promise<Response> => {
    if (call.method === "GET") {
      // The account-readiness probe reads the model list; the artifact download is pinned
      // (tests/_grokImageTransportFixture.ts) and carries no credential of ours.
      if (call.url === "https://api.x.ai/v1/models") return Response.json({ data: [{ id: MODEL }] });
      assert.equal(call.url, ARTIFACT, `unexpected pinned GET: ${call.url}`);
      assert.equal(call.headers.get("authorization"), null);
      return new Response(new Uint8Array(artifactBytes), { headers: { "content-type": "image/png" } });
    }
    const url = new URL(call.url);
    assert.equal(url.origin, "https://api.x.ai", `unexpected upstream host: ${call.url}`);
    if (url.pathname === "/v1/models") return Response.json({ data: [{ id: MODEL }] });
    if (url.pathname === "/v1/chat/completions") return plannerReply();
    if (url.pathname === "/v1/images/edits" || url.pathname === "/v1/images/generations") {
      return Response.json({ data: [{ url: ARTIFACT }], usage: { cost_in_usd_ticks: 7 } });
    }
    return assert.fail(`unexpected upstream request: ${call.url}`);
  };
}

/**
 * The image-url entries of a Grok images request. `imageEditPayload` sends one source image as `image` and several as
 * `images` (lib/grokImageCore.ts), so exactly one of the two is present.
 */
function imageInputs(wire: Record<string, unknown>): Array<{ type?: unknown; url?: unknown }> {
  if (Array.isArray(wire.images)) return wire.images as Array<{ type?: unknown; url?: unknown }>;
  return wire.image && typeof wire.image === "object" ? [wire.image as { type?: unknown; url?: unknown }] : [];
}

/** `GET /api/runs/:id` of the very app the harness serves, so the read model is the real route (no socket is opened). */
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

interface StepView {
  nodeId: string; nodeType: string; state: string;
  attempts: Array<{ result: { filename: string } | null }>;
}
interface RunView { state: string; runId: string; steps: StepView[] }

/** Polls the run read model at a short interval until it leaves the moving states; no fixed sleep is relied on. */
async function settledView(app: Express, requestId: string, timeoutMs = 20_000): Promise<RunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await inProcessGet(app, `/api/runs/${encodeURIComponent(requestId)}`);
    assert.equal(response.status, 200, response.body);
    const view = JSON.parse(response.body) as RunView;
    if (!["planned", "running"].includes(view.state)) return view;
    if (Date.now() > deadline) throw new Error(`run ${requestId} did not settle: ${JSON.stringify(view.steps.map((step) => [step.nodeId, step.state]))}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface WireCase {
  body: Record<string, unknown>;
  planHash: string;
  libraryBytes: Buffer;
  runId: string;
  view: RunView;
}

/**
 * One saved workflow of this case: the element-reference node the library photo hangs on, edge `refs` -> `img1`, and the
 * Grok generate node that reads it. The element, the library file and the session all belong to the harness's own database
 * and folder for this run, so the server reads exactly what the test wrote.
 */
async function runWireCase(f: RouteCase, app: Express, size: string, n: number, requestId: string): Promise<WireCase> {
  const sessions = await import("../lib/sessionStore.ts");
  const assets = await import("../lib/assetsStore.ts");
  const libraryBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#2f6d3a" } }).png().toBuffer();
  await writeFile(join(f.generatedDir, LIBRARY_NAME), libraryBytes);
  const element = assets.createAsset({ kind: "element", name: "Frontal",
    metadata: { elementKind: "scene", name: "Frontal", refs: [LIBRARY_NAME] } });
  const created = sessions.createSession({ title: "grok wire reference" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [
      { id: "el", x: 0, y: 0, type: "elementReferenceNode",
        data: { nodeType: "element-reference", elementId: element.id, elementName: "Frontal", refCount: 1, missing: false } },
      { id: "gen", x: 200, y: 0,
        data: { provider: "grok", model: MODEL, size, n, prompt: "a character portrait in the scene", status: "empty" } },
    ],
    edges: [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }],
  }) as { graphVersion: number };
  const body = { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["gen"], mode: "upstream", requestId,
    settings: { quality: "low", format: "png", moderation: "low", webSearchEnabled: false } };
  const dry = await f.postTo("/api/runs", { ...body, dryRun: true });
  assert.equal(dry.status, 200, await dry.clone().text());
  const { planHash } = await dry.json() as { planHash: string };
  const submitted = await f.postTo("/api/runs", { ...body, expectedPlanHash: planHash });
  assert.equal(submitted.status, 202, await submitted.clone().text());
  const { runId } = await submitted.json() as { runId: string };
  const view = await settledView(app, requestId);
  return { body, planHash, libraryBytes, runId, view };
}

/** The Grok calls that can be billed or planned: the render and its mandatory planner. */
const grokCallCount = (f: RouteCase) => f.calls.filter((call) =>
  ["/v1/chat/completions", "/v1/images/edits", "/v1/images/generations"].includes(new URL(call.url).pathname)).length;

if (executionTestProcess(import.meta.url)) describe("the reference of a saved workflow reaches every Grok call", { concurrency: false }, () => {
  let harness: RouteHarness;
  let artifactBytes: Buffer;
  let app: Express;
  before(async () => {
    harness = await openRouteHarness();
    artifactBytes = await sharp({ create: { width: 6, height: 6, channels: 3, background: "#c8a04a" } }).png().toBuffer();
  });
  after(async () => { await harness?.close(); });

  const run = (body: (f: RouteCase) => Promise<void>) => harness.run("node", {
    upstream: xaiUpstream(artifactBytes),
    configureApp: async (registered, ctx) => {
      app = registered;
      (await import("../routes/runs.ts")).registerRunRoutes(registered, ctx);
    },
  }, body);

  it("the element's photo rides on all eight edits with the node's ratio, and a repeat is answered from the ledger", async () => {
    await run(async (fixture) => {
      const wire = await runWireCase(fixture, app, GROK_SIZE, 8, "wire-main");
      const libraryDigest = sha256(wire.libraryBytes);
      assert.notEqual(libraryDigest, sha256(artifactBytes), "the library photo and the generated artifact are different images");

      // 1. A reference sends the request to the edit endpoint, once per image, and never to text-to-image.
      const edits = fixture.calls.filter((call) => new URL(call.url).pathname === "/v1/images/edits");
      const generations = fixture.calls.filter((call) => new URL(call.url).pathname === "/v1/images/generations");
      assert.equal(edits.length, 8, "one edits POST per image of the node's n");
      assert.equal(generations.length, 0, "a request with a reference never goes to generations");

      // 2/3. Every one of the eight carries the same library photo, and the node's size as xAI's ratio.
      const carried: string[] = [];
      for (const call of edits) {
        assert.equal(call.method, "POST");
        assert.equal(call.headers.get("authorization"), GROK_FIXTURE_BEARER, "the seeded grok OAuth bearer");
        const payload = JSON.parse(call.body) as Record<string, unknown>;
        assert.equal(payload.model, MODEL);
        assert.equal(payload.aspect_ratio, "3:4", "the node's grok:3:4:1k size");
        assert.equal(payload.resolution, "1k");
        assert.equal(payload.images, undefined, "one reference travels as the edit's `image`, not an `images` list");
        const entries = imageInputs(payload);
        assert.equal(entries.length, 1, `exactly one image on ${call.url}`);
        assert.equal(entries[0]!.type, "image_url");
        const url = entries[0]!.url as string;
        assert.ok(url.startsWith("data:image/png;base64,"), url.slice(0, 32));
        const b64 = url.slice("data:image/png;base64,".length);
        assert.equal(sha256(Buffer.from(b64, "base64")), libraryDigest, "the bytes are the library file the element names");
        carried.push(b64);
      }
      assert.equal(new Set(carried).size, 1, "all eight carry the same bytes");

      // 4. The run's eight image steps succeeded, each with its own stored file and a sidecar naming one reference.
      assert.equal(wire.view.state, "succeeded");
      const steps = wire.view.steps.filter((step) => step.nodeType === "image.generate");
      assert.equal(steps.length, 8);
      const filenames: string[] = [];
      for (const step of steps) {
        assert.equal(step.state, "succeeded", step.nodeId);
        const filename = step.attempts.find((attempt) => attempt.result)?.result?.filename;
        assert.ok(filename, `${step.nodeId} has a stored result`);
        filenames.push(filename!);
        assert.ok((await readFile(join(fixture.generatedDir, filename!))).length > 0);
        const sidecar = JSON.parse(await readFile(join(fixture.generatedDir, `${filename!}.json`), "utf8")) as Record<string, unknown>;
        assert.equal(sidecar.refsCount, 1, `${filename} records the one reference`);
        assert.equal(sidecar.provider, "grok");
        assert.equal(sidecar.kind, "generate");
      }
      assert.equal(new Set(filenames).size, 8, "eight distinct result files");

      // 5. The same body under the same request id is the same run: nothing is planned, submitted or billed again.
      const callsBefore = grokCallCount(fixture);
      const { getRunCore } = await import("../lib/engine/service.ts");
      const runsBefore = (getRunCore().db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n;
      assert.equal(runsBefore, 1);
      const repeat = await fixture.postTo("/api/runs", { ...wire.body, expectedPlanHash: wire.planHash });
      assert.equal(repeat.status, 200, await repeat.clone().text());
      const repeatBody = await repeat.json() as { deduplicated?: boolean; runId?: string };
      assert.equal(repeatBody.deduplicated, true);
      assert.equal(repeatBody.runId, wire.runId);
      assert.equal(grokCallCount(fixture), callsBefore, "a repeat sends nothing to Grok");
      assert.equal((getRunCore().db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n, runsBefore);
      await fixture.waitSettled();
    });
  });

  it("the same graph at 1024x1024 asks for 1:1, so the ratio really follows the node's size", async () => {
    await run(async (fixture) => {
      const wire = await runWireCase(fixture, app, PANEL_SIZE, 1, "wire-control");
      const edits = fixture.calls.filter((call) => new URL(call.url).pathname === "/v1/images/edits");
      assert.equal(edits.length, 1);
      assert.equal(fixture.calls.filter((call) => new URL(call.url).pathname === "/v1/images/generations").length, 0);
      const payload = JSON.parse(edits[0]!.body) as Record<string, unknown>;
      assert.equal(payload.model, MODEL);
      assert.equal(payload.aspect_ratio, "1:1");
      const entries = imageInputs(payload);
      assert.equal(entries.length, 1);
      assert.equal(sha256(Buffer.from((entries[0]!.url as string).slice("data:image/png;base64,".length), "base64")), sha256(wire.libraryBytes));
      assert.equal(wire.view.state, "succeeded");
      assert.equal(wire.view.steps.filter((step) => step.nodeType === "image.generate" && step.state === "succeeded").length, 1);
      await fixture.waitSettled();
    });
  });
});
