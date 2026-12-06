import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * The form is a template instance, planned and run by the same engine as a saved graph. These tests hold the two
 * together: the plan of a form and of the graph that says the same thing are the same plan (same hash), a form run
 * records where its result came from, and the stored result can be asked for those bindings and named by its hash.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-form-run-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerResultRoutes } = await import("../routes/results.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const { subscribe } = await import("../lib/eventBus.ts");
const dbModule = await import("../lib/db.ts");

let renderCalls = 0;
let provider: Server;
let app: Server;
let base = "";
let png: Buffer;
const events: Array<{ jobId: string; event: string; data: Record<string, unknown> }> = [];
let unsubscribe: (() => void) | undefined;

before(async () => {
  png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (_req, res) => {
    renderCalls++;
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  registerResultRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  unsubscribe = subscribe((entry) => events.push({ jobId: entry.jobId, event: entry.event, data: entry.data }));
});

after(async () => {
  unsubscribe?.();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => { renderCalls = 0; events.length = 0; });

const PANEL = { quality: "low", format: "png", moderation: "low" };
const FORM = { prompt: "a harbour at dusk", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", ...PANEL };

const post = (body: unknown) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = async (path: string) => {
  const res = await fetch(`${base}${path}`);
  const json = (res.headers.get("content-type") ?? "").includes("json");
  return { status: res.status, body: (json ? await res.json() : null) as any };
};
const formRun = (requestId: string, bindings: Record<string, unknown> = FORM, over: Record<string, unknown> = {}) =>
  ({ template: { id: "basic-image", bindings }, requestId, ...over });

function graphRun(requestId: string, over: Record<string, unknown> = {}) {
  const created = sessions.createSession({ title: "form parity" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [{ id: "n1", x: 0, y: 0, data: { prompt: FORM.prompt, provider: FORM.provider, model: FORM.model, size: FORM.size, status: "empty" } }], edges: [] }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node", requestId, settings: PANEL, ...over };
}

async function done(requestId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = events.find((entry) => entry.jobId === requestId && entry.event === "done");
    if (found) return found.data as { filename: string; runId?: string };
    const failed = events.find((entry) => entry.jobId === requestId && entry.event === "error");
    if (failed) throw new Error(`run failed: ${JSON.stringify(failed.data)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no done event for ${requestId}`);
}

describe("the form is the same plan as the graph", () => {
  it("a form and the saved graph that says the same thing have one plan hash", async () => {
    const form = await (await post(formRun("parity-form", FORM, { dryRun: true }))).json() as any;
    const graph = await (await post(graphRun("parity-graph", { dryRun: true }))).json() as any;
    assert.equal(form.dryRun, true);
    assert.equal(graph.dryRun, true);
    assert.equal(form.steps.length, 1);
    assert.equal(graph.steps.length, 1);
    assert.equal(form.steps[0].nodeType, "image.generate");
    assert.equal(form.planHash, graph.planHash);
    assert.equal(form.steps[0].inputHash, graph.steps[0].inputHash);
    assert.equal(renderCalls, 0, "a dry run calls no provider");
  });

  it("a different prompt is a different plan", async () => {
    const a = await (await post(formRun("parity-a", FORM, { dryRun: true }))).json() as any;
    const b = await (await post(formRun("parity-b", { ...FORM, prompt: "a quarry at noon" }, { dryRun: true }))).json() as any;
    assert.notEqual(a.planHash, b.planHash);
  });

  it("the plan names its provenance: workflow hash, template and the bindings", async () => {
    const plan = await (await post(formRun("parity-prov", FORM, { dryRun: true }))).json() as any;
    assert.match(plan.provenance.workflowHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(plan.provenance.template, { id: "basic-image", version: 1 });
    assert.equal(plan.provenance.bindings.prompt, FORM.prompt);
  });

  it("refuses a parameter the template does not expose, and a value of the wrong shape", async () => {
    const unknown = await post(formRun("bad-key", { ...FORM, nope: 1 }, { dryRun: true }));
    assert.ok(unknown.status >= 400 && unknown.status < 500);
    assert.equal(((await unknown.json()) as any).error.code, "TEMPLATE_BINDING_UNKNOWN");
    const wrong = await post(formRun("bad-value", { ...FORM, webSearchEnabled: "yes" }, { dryRun: true }));
    assert.ok(wrong.status >= 400 && wrong.status < 500);
    assert.equal(((await wrong.json()) as any).error.code, "TEMPLATE_BINDING_INVALID");
    const missing = await post({ template: { id: "no-such", bindings: {} }, requestId: "bad-template", dryRun: true });
    assert.equal(missing.status, 404);
    assert.equal(renderCalls, 0);
  });
});

describe("a result records where it came from", () => {
  it("a form run writes {runId, workflowHash, template@version, bindings} into the result's sidecar", async () => {
    const res = await post(formRun("origin-form"));
    assert.equal(res.status, 202);
    const accepted = await res.json() as any;
    const result = await done("origin-form");
    assert.equal(renderCalls, 1);
    const sidecar = JSON.parse(await readFile(join(DIR, "generated", `${result.filename}.json`), "utf8"));
    assert.equal(sidecar.run.runId, accepted.runId);
    assert.equal(sidecar.run.workflowHash, accepted.provenance.workflowHash);
    assert.equal(sidecar.run.template, "basic-image@1");
    assert.equal(sidecar.run.bindings.prompt, FORM.prompt);
    assert.equal(sidecar.run.bindings.size, FORM.size);
  });

  it("a graph run records its workflow hash and no template", async () => {
    const res = await post(graphRun("origin-graph"));
    const accepted = await res.json() as any;
    const result = await done("origin-graph");
    const sidecar = JSON.parse(await readFile(join(DIR, "generated", `${result.filename}.json`), "utf8"));
    assert.equal(sidecar.run.runId, accepted.runId);
    assert.match(sidecar.run.workflowHash, /^[0-9a-f]{64}$/);
    assert.equal(sidecar.run.template, null);
    assert.equal(sidecar.run.bindings, null);
  });

  it("reference images are recorded by digest, never as bytes", async () => {
    const reference = png.toString("base64");
    const res = await post(formRun("origin-refs", { ...FORM, references: [reference] }));
    assert.equal(res.status, 202);
    const result = await done("origin-refs");
    const raw = await readFile(join(DIR, "generated", `${result.filename}.json`), "utf8");
    assert.ok(!raw.includes(reference), "the sidecar holds no image bytes");
    const sidecar = JSON.parse(raw);
    assert.match(sidecar.run.bindings.references[0].sha256, /^[0-9a-f]{64}$/);
    assert.equal(sidecar.run.bindings.references[0].bytes, png.length);
  });
});

describe("GET /api/run-templates and /api/results", () => {
  it("lists the built-in templates with their exposed parameters", async () => {
    const { status, body } = await get("/api/run-templates");
    assert.equal(status, 200);
    const basic = body.templates.find((entry: any) => entry.id === "basic-image");
    assert.equal(basic.version, 1);
    const keys = basic.exposed.map((entry: any) => entry.key);
    for (const key of ["prompt", "mpwEnabled", "mpwEngine", "provider", "model", "size", "references"]) assert.ok(keys.includes(key), key);
    assert.equal(basic.workflow, undefined, "the workflow itself is not part of the listing");
  });

  it("returns the bindings of a form result, enough to fill the form again", async () => {
    await post(formRun("bindings-form", { ...FORM, prompt: "a lighthouse" }));
    const result = await done("bindings-form");
    const { status, body } = await get(`/api/results/${encodeURIComponent(result.filename)}/bindings`);
    assert.equal(status, 200);
    assert.equal(body.filename, result.filename);
    assert.equal(body.source, "sidecar");
    assert.equal(body.template, "basic-image@1");
    assert.equal(body.bindings.prompt, "a lighthouse");
    // The bindings are a valid submission: running them again is the same plan.
    const again = await (await post(formRun("bindings-again", body.bindings, { dryRun: true }))).json() as any;
    const first = await (await post(formRun("bindings-first", { ...FORM, prompt: "a lighthouse" }, { dryRun: true }))).json() as any;
    assert.equal(again.planHash, first.planHash);
  });

  it("answers from the ledger when the sidecar has no origin", async () => {
    await post(formRun("bindings-ledger", { ...FORM, prompt: "a windmill" }));
    const result = await done("bindings-ledger");
    const path = join(DIR, "generated", `${result.filename}.json`);
    const sidecar = JSON.parse(await readFile(path, "utf8"));
    delete sidecar.run;
    await writeFile(path, JSON.stringify(sidecar));
    const { status, body } = await get(`/api/results/${encodeURIComponent(result.filename)}/bindings`);
    assert.equal(status, 200);
    assert.equal(body.source, "ledger");
    assert.equal(body.template, "basic-image@1");
    assert.equal(body.bindings.prompt, "a windmill");
  });

  it("refuses a name that is not a plain result name, and reports a missing result", async () => {
    for (const bad of ["..", ".hidden", "a.png.json", "a%2F..%2Fb.png", "a%5Cb.png"]) {
      const { status, body } = await get(`/api/results/${bad}/bindings`);
      assert.ok(status === 400 || status === 404, `${bad}: ${status}`);
      if (status === 400) assert.equal(body?.error.code, "RESULT_NAME_UNSAFE");
    }
    const missing = await get("/api/results/never-made.png/bindings");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "RESULT_NOT_FOUND");
  });

  it("names a stored result by its content hash", async () => {
    await post(formRun("by-sha"));
    const result = await done("by-sha");
    const sidecarRun = await get(`/api/results/${encodeURIComponent(result.filename)}/bindings`);
    assert.equal(sidecarRun.status, 200);
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(await readFile(join(DIR, "generated", result.filename))).digest("hex");
    const found = await get(`/api/results/by-sha/${sha}`);
    assert.equal(found.status, 200);
    assert.equal(found.body.filename, result.filename);
    assert.equal(found.body.sha256, sha);
    assert.equal(found.body.url, `/generated/${encodeURIComponent(result.filename)}`);
    assert.equal((await get(`/api/results/by-sha/${"0".repeat(64)}`)).status, 404);
    assert.equal((await get("/api/results/by-sha/not-a-hash")).status, 400);
  });

  it("a stored result is accepted as a reference by its hash, and an unknown hash is refused before any provider call", async () => {
    await post(formRun("ref-source"));
    const source = await done("ref-source");
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(await readFile(join(DIR, "generated", source.filename))).digest("hex");
    renderCalls = 0;
    const ok = await post(formRun("ref-by-sha", { ...FORM, references: [{ result: sha }] }));
    assert.equal(ok.status, 202);
    await done("ref-by-sha");
    assert.equal(renderCalls, 1);
    const unknown = await post(formRun("ref-unknown", { ...FORM, references: [{ result: "f".repeat(64) }] }));
    assert.ok(unknown.status >= 400 && unknown.status < 500, String(unknown.status));
    assert.equal(renderCalls, 1, "an unknown reference calls no provider");
  });

  it("answers from the ledger when the sidecar cannot be read at all", async () => {
    await post(formRun("bindings-broken", { ...FORM, prompt: "a lantern" }));
    const result = await done("bindings-broken");
    await writeFile(join(DIR, "generated", `${result.filename}.json`), "{ this is not json");
    const { status, body } = await get(`/api/results/${encodeURIComponent(result.filename)}/bindings`);
    assert.equal(status, 200);
    assert.equal(body.source, "ledger");
    assert.equal(body.bindings.prompt, "a lantern");
  });

  it("serves a result whose name is not ASCII, and still refuses anything that is not one plain name", async () => {
    await post(formRun("bindings-unicode", { ...FORM, prompt: "한글 프롬프트" }));
    const result = await done("bindings-unicode");
    const name = "항구의 황혼 (final) 02.png";
    await copyFile(join(DIR, "generated", result.filename), join(DIR, "generated", name));
    await copyFile(join(DIR, "generated", `${result.filename}.json`), join(DIR, "generated", `${name}.json`));
    const found = await get(`/api/results/${encodeURIComponent(name)}/bindings`);
    assert.equal(found.status, 200);
    assert.equal(found.body.filename, name);
    assert.equal(found.body.bindings.prompt, "한글 프롬프트");
    for (const bad of ["a%00b.png", "x%0Ay.png", "%2E%2E%2Fsessions.db", "..%5Csessions.db", "sidecar.PNG.JSON", "a..b.png"]) {
      const refused = await get(`/api/results/${bad}/bindings`);
      assert.ok(refused.status === 400 || refused.status === 404, `${bad}: ${refused.status}`);
      assert.notEqual(refused.status, 200, bad);
    }
  });

  it("a reference recorded by digest is turned back into the stored result it was, and an upload is reported as missing", async () => {
    await post(formRun("restore-source", { ...FORM, prompt: "a source image" }));
    const source = await done("restore-source");
    const storedBytes = await readFile(join(DIR, "generated", source.filename));
    const upload = png.toString("base64");
    const withRefs = await post(formRun("restore-refs", { ...FORM, prompt: "with references", references: [storedBytes.toString("base64"), upload] }));
    assert.equal(withRefs.status, 202);
    const result = await done("restore-refs");
    const { status, body } = await get(`/api/results/${encodeURIComponent(result.filename)}/bindings`);
    assert.equal(status, 200);
    const { createHash } = await import("node:crypto");
    const storedSha = createHash("sha256").update(storedBytes).digest("hex");
    assert.deepEqual(body.bindings.references, [{ result: storedSha }]);
    assert.equal(body.unresolvedReferences.length, 1);
    assert.equal(body.unresolvedReferences[0].bytes, png.length);
    assert.ok(!JSON.stringify(body).includes(upload), "no image bytes in the answer");
    // What the form is filled with is a valid submission, and it asks for the same plan as the stored result's reference named by hand.
    const replay = await (await post(formRun("restore-replay", body.bindings, { dryRun: true }))).json() as any;
    const byHand = await (await post(formRun("restore-by-hand", { ...FORM, prompt: "with references", references: [{ result: storedSha }] }, { dryRun: true }))).json() as any;
    assert.equal(replay.planHash, byHand.planHash);
  });
});
