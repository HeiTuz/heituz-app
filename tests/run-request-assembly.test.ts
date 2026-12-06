import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import sharp from "sharp";

/**
 * The provider request is built by the server from the saved graph, the panel (`settings`) and the images the app holds
 * (`nodeInputs`). What it was built from is read back from the run's step view (`clientSnapshot`), the same record a result
 * is made with, and from the requests the provider actually received.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-assembly-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
mkdirSync(join(DIR, "generated"), { recursive: true });
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const assets = await import("../lib/assetsStore.ts");
const dbModule = await import("../lib/db.ts");

let provider: Server;
let app: Server;
let base = "";
let renderCalls = 0;
const wire: Array<{ path: string; body: Record<string, any> }> = [];

before(async () => {
  const upstream = express();
  upstream.use(express.json({ limit: "16mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], async (req, res) => {
    renderCalls++;
    wire.push({ path: req.path, body: req.body });
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#336699" } }).png().toBuffer();
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "32mb" }));
  registerRunRoutes(server, ctx);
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

beforeEach(() => { renderCalls = 0; wire.length = 0; });

const PANEL = { quality: "low", format: "png", moderation: "low", size: "1024x1024" };
let counter = 0;
const fresh = (label: string) => `${label} ${++counter} ${Date.now()}`;
const post = (body: unknown) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function settled(requestId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const view = await get(`/api/runs/${requestId}`);
    if (view.state && !["planned", "running"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

/** A saved session; `nodes` are canvas nodes, `edges` canvas edges. */
function save(nodes: Array<{ id: string; type?: string; data: Record<string, unknown> }>, edges: Array<{ id: string; source: string; target: string; data?: Record<string, unknown> }> = []) {
  const created = sessions.createSession({ title: "assembly" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: nodes.map((node, index) => ({ id: node.id, x: index * 100, y: 0, ...(node.type ? { type: node.type } : {}), data: node.data })),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data ?? {} })) }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion };
}
const run = (sess: { sessionId: string; graphVersion: number }, target: string, requestId: string, over: Record<string, unknown> = {}) =>
  ({ sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [target], mode: "node", requestId, settings: PANEL, ...over });
const imageNode = (id: string, data: Record<string, unknown> = {}) => ({ id, data: { prompt: fresh("a quay"), provider: "oauth", model: "gpt-6-luna", status: "empty", ...data } });

/** A real image file in the library, as an element's reference. */
async function libraryImage(name: string, color: string): Promise<{ name: string; b64: string }> {
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: color } }).png().toBuffer();
  writeFileSync(join(DIR, "generated", name), bytes);
  return { name, b64: bytes.toString("base64") };
}

describe("the node's own options and the panel", () => {
  it("a node's own size and request options win over the panel; a node without them takes the panel's", async () => {
    const own = save([imageNode("own", { size: "1536x1024", workflowDraft: { requestOptions: { quality: "high", format: "png", moderation: "auto" } } }), imageNode("plain")]);
    assert.equal((await post(run(own, "own", "asm-own"))).status, 202);
    const ownView = await settled("asm-own");
    assert.equal(ownView.state, "succeeded");
    const ownRequest = ownView.steps[0].clientSnapshot.request;
    assert.equal(ownRequest.size, "1536x1024", "the node's size, not the panel's 1024x1024");
    assert.equal(ownRequest.quality, "high", "the node's draft options, not the panel's low");
    assert.equal(ownRequest.moderation, "auto");

    assert.equal((await post(run(own, "plain", "asm-plain"))).status, 202);
    const plainRequest = (await settled("asm-plain")).steps[0].clientSnapshot.request;
    assert.equal(plainRequest.size, "1024x1024");
    assert.equal(plainRequest.quality, "low");
    assert.equal(plainRequest.moderation, "low");
  });

  it("an option a lane does not take is not sent, and the model the lane does not know falls back to its default", async () => {
    const sess = save([imageNode("odd", { model: "a-model-nobody-has" })]);
    assert.equal((await post(run(sess, "odd", "asm-odd", { settings: { ...PANEL, quality: "ultra", reasoningEffort: "extreme" } }))).status, 202);
    const request = (await settled("asm-odd")).steps[0].clientSnapshot.request;
    assert.equal(request.model, "gpt-6.2-sol");
    assert.equal(request.quality, "medium", "an unknown quality is not sent as it is");
    assert.equal(request.reasoningEffort, undefined);
  });
});

describe("elements", () => {
  it("an element that was deleted blocks the run with its name, before anything is sent", async () => {
    const sess = save([{ id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: "a_deleted_long_ago", elementName: "The heroine" } }, imageNode("n")],
      [{ id: "e1", source: "el", target: "n", data: { sourceHandle: "refs", toPort: "refs", toIndex: 0, targetHandle: "refs" } }]);
    const res = await post(run(sess, "n", "asm-deleted"));
    const body = await res.json() as any;
    assert.equal(res.status, 422);
    assert.equal(body.error.code, "ELEMENT_MISSING");
    assert.match(JSON.stringify(body), /The heroine/);
    assert.equal(renderCalls, 0);
  });

  it("an element the canvas already knows is gone (missing) blocks the run too", async () => {
    const sess = save([{ id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: null, elementName: "Lost one", missing: true } }, imageNode("n")],
      [{ id: "e1", source: "el", target: "n", data: { sourceHandle: "refs", toPort: "refs", toIndex: 0, targetHandle: "refs" } }]);
    const res = await post(run(sess, "n", "asm-missing"));
    assert.equal(res.status, 422);
    assert.equal(((await res.json()) as any).error.code, "ELEMENT_MISSING");
  });

  it("an element's references and notes are read as they are now and travel with the request", async () => {
    const image = await libraryImage("assembly-element.png", "#aa3355");
    const element = assets.createAsset({ kind: "element", name: "Quay", notes: "weathered stone", metadata: { elementKind: "scene", name: "Quay", refs: [image.name], notes: "weathered stone" } });
    const sess = save([{ id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: element.id, elementName: "Quay" } }, imageNode("n")],
      [{ id: "e1", source: "el", target: "n", data: { sourceHandle: "refs", toPort: "refs", toIndex: 0, targetHandle: "refs" } }]);
    const res = await post(run(sess, "n", "asm-element"));
    assert.equal(res.status, 202, JSON.stringify(await res.clone().json()));
    const view = await settled("asm-element");
    assert.equal(view.state, "succeeded");
    const snapshot = view.steps[0].clientSnapshot;
    assert.deepEqual(snapshot.referenceDigests, [sha(image.b64)]);
    assert.deepEqual(snapshot.request.elementIds, [element.id]);
    assert.ok(JSON.stringify(snapshot.request.elementNotes).includes("weathered stone"));
    assert.equal(wire[0]!.path, "/v1/images/edits", "a request with a reference goes to the edit endpoint");
  });
});

describe("reference images", () => {
  const distinct = async (count: number) => Promise.all(Array.from({ length: count }, async (_, index) =>
    (await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 10 + (index % 8) * 30, g: 40 + Math.floor(index / 8) * 60, b: 90 } } }).png().toBuffer()).toString("base64")));

  it("the node's own references come first, the same image is counted once, and an element's follow", async () => {
    const [a, b] = await distinct(2);
    const image = await libraryImage("assembly-merge.png", "#118899");
    const element = assets.createAsset({ kind: "element", name: "Merge", metadata: { elementKind: "style", name: "Merge", refs: [image.name] } });
    const sess = save([{ id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: element.id, elementName: "Merge" } }, imageNode("n")],
      [{ id: "e1", source: "el", target: "n", data: { sourceHandle: "refs", toPort: "refs", toIndex: 0, targetHandle: "refs" } }]);
    const res = await post(run(sess, "n", "asm-merge", { nodeInputs: { n: { references: [`data:image/png;base64,${a}`, b, a, image.b64] } } }));
    assert.equal(res.status, 202, JSON.stringify(await res.clone().json()));
    const view = await settled("asm-merge");
    assert.deepEqual(view.steps[0].clientSnapshot.referenceDigests, [sha(a!), sha(b!), sha(image.b64)], "own references in order (a data: prefix is not part of the image), duplicates dropped, then the element's");
  });

  it("no more references go out than the lane and the server take", async () => {
    const refs = await distinct(config.limits.maxRefCount + 3);
    const sess = save([imageNode("n")]);
    const res = await post(run(sess, "n", "asm-limit", { nodeInputs: { n: { references: refs } } }));
    assert.equal(res.status, 202);
    const view = await settled("asm-limit");
    const sent = view.steps[0].clientSnapshot.referenceDigests;
    assert.equal(sent.length, config.limits.maxRefCount);
    assert.deepEqual(sent, refs.slice(0, config.limits.maxRefCount).map(sha), "the first ones are kept");
  });

  it("a submission that names more than the contract allows is refused before anything is read", async () => {
    const sess = save([imageNode("n")]);
    const res = await post(run(sess, "n", "asm-too-many", { nodeInputs: { n: { references: Array.from({ length: 33 }, () => "AAAA") } } }));
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as any).error.code, "RUN_REQUEST_INVALID");
    assert.equal(renderCalls, 0);
  });

  it("a key of nodeInputs that is not a node of the graph is refused", async () => {
    const sess = save([imageNode("n")]);
    const res = await post(run(sess, "n", "asm-stray", { nodeInputs: { ghost: { references: ["AAAA"] } } }));
    assert.equal(res.status, 400);
    assert.equal(renderCalls, 0);
  });
});
