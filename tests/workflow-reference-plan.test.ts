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
 * A saved workflow (node template) pins a character photo on an "element-reference" node and wires that node into a
 * Grok generate node's `img1` slot. Everything here runs against the real server engine; the only fakes are the
 * element rows, the library files they point at, and (for the one executed run) the OAuth upstream. All planning is
 * a dry run, so no provider is ever contacted by these tests.
 *
 * Dry-run note: a dry run never starts a run, but `runAccountReadiness` still probes the Grok account for the plan
 * response's `accounts` field. The Grok account in this environment is not logged in, so `grokLiveStatus` would make
 * a real network call to api.x.ai — the no-external-network preload refuses it. `lib/grokStatus.js` is therefore
 * module-mocked (the same trick `tests/_runAccountReadinessFixture.ts` uses) to answer "ready" locally; dry runs
 * return 200 either way and only surface the status through `accounts`.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-workflow-ref-plan-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const originalFetch = globalThis.fetch;
// Same guard as scripts/no-external-network.mjs, but loopback-aware: the engine under test talks to the fake
// upstream and the in-process API server on 127.0.0.1; anything else (e.g. a stray api.x.ai probe) throws.
globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(url)) {
    throw new Error(`Unexpected non-loopback fetch in workflow-reference-plan fixture: ${url}`);
  }
  return originalFetch(input as string, init);
};

const { mock } = await import("node:test");
const grokExports = { grokLiveStatus: async () => ({ status: "ready" as const }) };
const grokMock = mock.module(new URL("../lib/grokStatus.js", import.meta.url).href, { namedExports: grokExports });

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
mkdirSync(join(DIR, "generated"), { recursive: true });
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const assets = await import("../lib/assetsStore.ts");
const service = await import("../lib/engine/service.ts");
const dbModule = await import("../lib/db.ts");
const { saveGrokCredentials } = await import("../lib/xaiCredentialStore.ts");


let provider: Server;
let app: Server;
let base = "";
let renderCalls = 0;

before(async () => {
  // Planning a grok lane runs the admission check (loadGrokCredentials), which refuses with 401
  // GROK_AUTH_REQUIRED without a stored session — even on a dry run. A fake credential file in the
  // fixture dir satisfies that check locally; the account probe itself is mocked above, so no grok
  // network request is sent.
  saveGrokCredentials({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3_600_000 }, DIR);
  const upstream = express();
  upstream.use(express.json({ limit: "16mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], async (_req, res) => {
    renderCalls++;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#336699" } }).png().toBuffer();
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "8mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  grokMock.restore();
  globalThis.fetch = originalFetch;
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => { renderCalls = 0; });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** Plan-input `sha256` hashes the decoded image bytes (engine `sha256Base64`); client-snapshot digests hash the base64 text. */
const shaBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
let counter = 0;
const fresh = (label: string) => `${label} ${++counter} ${Date.now()}`;

const post = async (body: unknown) => {
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};
const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;

async function settled(requestId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const view = await get(`/api/runs/${requestId}`);
    if (view.state && !["planned", "running"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

/** A real image file in the library (a solid 4x4 PNG), as an element's reference. */
async function libraryImage(name: string, color: string): Promise<{ name: string; bytes: Buffer }> {
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: color } }).png().toBuffer();
  writeFileSync(join(DIR, "generated", name), bytes);
  return { name, bytes };
}

/** A saved session; `nodes` are canvas nodes, `edges` canvas edges. */
function save(nodes: Array<{ id: string; type?: string; data: Record<string, unknown> }>, edges: Array<{ id: string; source: string; target: string; data?: Record<string, unknown> }> = []) {
  const created = sessions.createSession({ title: "workflow reference plan" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: nodes.map((node, index) => ({ id: node.id, x: index * 100, y: 0, ...(node.type ? { type: node.type } : {}), data: node.data })),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data ?? {} })) }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion };
}

const elementAsset = (name: string, refs: string[]) =>
  assets.createAsset({ kind: "element", name, metadata: { elementKind: "scene", name, refs } }) as { id: string };

/** An element-reference node carrying the asset, and the Grok generate node wired to it via the `img1` slot. */
function referenceGraph(refs: string[], size = "grok:3:4:1k", existing?: { id: string }, prompt = fresh("the same character waving")) {
  const element = existing ?? elementAsset(`Frontal ${++counter}`, refs);
  const nodes = [
    { id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: element.id, elementName: "Frontal", refCount: refs.length, missing: false } },
    { id: "gen", data: { provider: "grok", model: "grok-imagine-image-2.0", size, n: 8, prompt, status: "empty" } },
  ];
  const edges = [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }];
  return { element, sess: save(nodes, edges) };
}

const dryRun = (sess: { sessionId: string; graphVersion: number }, over: Record<string, unknown> = {}) => post({
  sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["gen"], mode: "upstream",
  requestId: `ref-plan-${++counter}`, dryRun: true, ...over,
});

type PlanStepView = { nodeId: string; nodeType: string; lane: { provider: string; model: string; billing: string };
  inputs: Array<{ port: string; index: number; type: string; fromNode: string | null; fromPort: string | null; sha256?: string | null }> };

describe("an element reference wired into a Grok img1 slot", () => {
  it("all 8 steps of the grok generation carry the element photo as their single refs input, not an edit source", async () => {
    const image = await libraryImage("wf-ref-one.png", "#aa3355");
    const { element, sess } = referenceGraph([image.name]);
    const res = await dryRun(sess);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const plan = res.body;
    assert.equal(plan.summary.run, 8);
    const steps = plan.steps as PlanStepView[];
    assert.equal(steps.filter((step) => step.nodeType === "image.generate").length, 8);
    for (const step of steps) {
      assert.equal(step.nodeType, "image.generate");
      assert.equal(step.lane.provider, "grok");
      assert.equal(step.lane.billing, "subscription");
      const refs = step.inputs.filter((input) => input.port === "refs");
      assert.equal(refs.length, 1, `step ${step.nodeId}: exactly one refs input`);
      assert.equal(refs[0]!.index, 0);
      assert.equal(refs[0]!.type, "image");
      // Note: the engine sets fromNode only for parent/extra-parent edges; element references
      // carry null fromNode by design (element provenance travels via elementIds instead).
      assert.equal(refs[0]!.sha256, shaBytes(image.bytes), "the refs input hashes the decoded photo bytes (engine sha256Base64)");
      assert.equal(step.inputs.some((input) => input.port === "source"), false,
        "img1 fed by an element is a reference, not the edit source (U7)");
      assert.ok(step.inputs.some((input) => input.port === "prompt"));
    }
    assert.ok(plan.accounts.some((account: { account: string; ready: boolean }) => account.account === "grok" && account.ready));
    assert.equal(element.id.length > 0, true);
  });

  it("three references on one element ride along in metadata.refs order", async () => {
    const images = await Promise.all([libraryImage("wf-ref-a.png", "#ff0000"), libraryImage("wf-ref-b.png", "#00ff00"), libraryImage("wf-ref-c.png", "#0000ff")]);
    const { sess } = referenceGraph(images.map((image) => image.name));
    const res = await dryRun(sess);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const steps = (res.body as { steps: PlanStepView[] }).steps;
    assert.ok(steps.length > 0);
    for (const step of steps) {
      const refs = step.inputs.filter((input) => input.port === "refs");
      assert.equal(refs.length, 3, `step ${step.nodeId}: all three photos ride along`);
      assert.deepEqual(refs.map((ref) => ref.index), [0, 1, 2]);
      assert.deepEqual(refs.map((ref) => ref.sha256), images.map((image) => shaBytes(image.bytes)),
        "the sha256 order matches the element's metadata.refs order");
    }
  });

  it("overwriting the photo changes the planHash and the input hashes, and the old hash is refused with 409 PLAN_CHANGED", async () => {
    const image = await libraryImage("wf-ref-mutate.png", "#112233");
    const { sess } = referenceGraph([image.name]);
    const before = await (await dryRun(sess)).body as { planHash: string; steps: PlanStepView[] };
    const oldSha = shaBytes(image.bytes);
    assert.ok(before.steps.every((step) => step.inputs.some((input) => input.port === "refs" && input.sha256 === oldSha)));

    // The element points at a file name, so rewriting the file is all it takes to change the photo.
    const recolored = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#445566" } }).png().toBuffer();
    writeFileSync(join(DIR, "generated", image.name), recolored);
    const after = await (await dryRun(sess)).body as { planHash: string; steps: PlanStepView[] };
    const newSha = shaBytes(recolored);
    assert.notEqual(after.planHash, before.planHash, "the photo is part of the plan");
    assert.ok(after.steps.every((step) => step.inputs.some((input) => input.port === "refs" && input.sha256 === newSha)));
    assert.ok(after.steps.every((step) => !step.inputs.some((input) => input.port === "refs" && input.sha256 === oldSha)));

    // Never submit the run with the CURRENT hash: the grok run would actually start. The stale hash is refused in planning.
    const conflict = await dryRun(sess, { dryRun: false, expectedPlanHash: before.planHash });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(conflict.body.error.code, "PLAN_CHANGED");
    assert.equal(conflict.body.error.details.expectedPlanHash, before.planHash);
    assert.equal(conflict.body.error.details.planHash, after.planHash);
  });

  it("the size is part of the plan hash: grok:3:4:1k and 1024x1024 plan differently", async () => {
    const image = await libraryImage("wf-ref-size.png", "#778899");
    const prompt = fresh("one prompt, two sizes");
    const { element, sess: ratioSession } = referenceGraph([image.name], "grok:3:4:1k", undefined, prompt);
    // The same element and prompt, only the node's own size differs.
    const pixelSession = referenceGraph([image.name], "1024x1024", element, prompt).sess;
    const ratio = await (await dryRun(ratioSession)).body as { planHash: string };
    const pixels = await (await dryRun(pixelSession)).body as { planHash: string };
    assert.notEqual(ratio.planHash, pixels.planHash);
  });

  it("the classic flow without an element still plans with no refs input", async () => {
    const sess = save([{ id: "gen", data: { provider: "grok", model: "grok-imagine-image-2.0", size: "grok:3:4:1k", n: 8, prompt: fresh("no photo here"), status: "empty" } }]);
    const res = await dryRun(sess);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const steps = (res.body as { steps: PlanStepView[] }).steps;
    assert.equal(steps.length, 8);
    for (const step of steps) {
      assert.equal(step.inputs.some((input) => input.port === "refs"), false, `step ${step.nodeId}: no refs input without an element`);
    }
  });
});

describe("executing the run once (oauth fake upstream), then asking for it again", () => {
  it("the same request id is deduplicated without a second provider call, and the run is retrievable afterwards", async () => {
    const image = await libraryImage("wf-ref-exec.png", "#99aabb");
    const element = elementAsset(`Frontal ${++counter}`, [image.name]);
    const gptNode = (id: string, data: Record<string, unknown> = {}): Array<{ id: string; type?: string; data: Record<string, unknown> }> =>
      [{ id, data: { prompt: fresh("gpt run with the element photo"), provider: "oauth", model: "gpt-6-luna", n: 2, status: "empty", ...data } }];
    const gptSess = save([...gptNode("gen"), { id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: element.id, elementName: "Frontal", refCount: 1, missing: false } }],
      [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }]);
    const requestId = `ref-plan-exec-${++counter}`;
    const planned = await post({ sessionId: gptSess.sessionId, graphVersion: gptSess.graphVersion, targets: ["gen"], mode: "upstream", requestId, dryRun: true });
    assert.equal(planned.status, 200, JSON.stringify(planned.body));
    const expectedPlanHash = (planned.body as { planHash: string }).planHash;

    const submission = { sessionId: gptSess.sessionId, graphVersion: gptSess.graphVersion, targets: ["gen"], mode: "upstream", requestId, expectedPlanHash };
    const first = await post(submission);
    assert.equal(first.status, 202, JSON.stringify(first.body));
    const firstBody = first.body as { runId: string };
    const runId = firstBody.runId;
    const view = await settled(requestId);
    assert.equal(view.state, "succeeded");
    assert.equal(renderCalls, 2, "n=2 makes exactly two provider calls");

    const second = await post(submission);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal((second.body as { deduplicated: boolean; runId: string }).deduplicated, true);
    assert.equal((second.body as { runId: string }).runId, runId, "the same request id answers with the same run");
    assert.equal(renderCalls, 2, "the deduplicated retry made no new provider call");
    const ledgerRuns = await get(`/api/runs?requestId=${requestId}`);
    assert.equal((ledgerRuns as { runs: unknown[] }).runs.length, 1, "one run in the ledger");

    // The lost-response recovery: GET by request id returns the same run, now succeeded.
    const lookup = await get(`/api/runs/${requestId}`);
    assert.equal(lookup.runId, runId);
    assert.equal(lookup.state, "succeeded");
    assert.equal(lookup.steps.length, 2, "n=2: two steps");
    const digests = lookup.steps.map((step: { clientSnapshot: { referenceDigests: string[] } | null }) => step.clientSnapshot?.referenceDigests);
    assert.deepEqual(digests, [[sha(image.bytes.toString("base64"))], [sha(image.bytes.toString("base64"))]],  // clientSnapshot digests hash the base64 text
      "both steps carried exactly the element photo");
    assert.equal(lookup.summary.run, 2);
  });
});
