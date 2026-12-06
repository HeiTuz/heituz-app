import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import sharp from "sharp";

/**
 * A photo over the reference limit used to make the plan refuse the run (REF_TOO_LARGE). The engine now shrinks it before the
 * plan is made, and the plan says which stored photo the shrunk copy came from (`shrunkFrom`), so the CLI's delivery check can
 * still see that the attached photo reached every step that reads it.
 *
 * The harness is the one of tests/workflow-reference-plan.test.ts: the real server engine, a dry run, `lib/grokStatus.js`
 * module-mocked (the Grok account in this environment is not logged in and a dry run still probes it) and a loopback-only
 * fetch guard. Nothing is submitted, so no provider is contacted.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-workflow-ref-shrink-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const originalFetch = globalThis.fetch;
// Same guard as scripts/no-external-network.mjs, but loopback-aware: the engine under test talks to the fake upstream and the
// in-process API server on 127.0.0.1; anything else (e.g. a stray api.x.ai probe) throws.
globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(url)) {
    throw new Error(`Unexpected non-loopback fetch in workflow-reference-shrink fixture: ${url}`);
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
const { shrinkReferenceToLimit } = await import("../lib/referenceLimitShrink.ts");
const { sha256Base64 } = await import("../lib/engine/hash.ts");
const { checkReferenceDelivery } = await import("../bin/lib/workflowReferenceDelivery.ts");

let app: Server;
let base = "";

before(async () => {
  // Planning a grok lane runs the admission check (loadGrokCredentials), which refuses with 401 GROK_AUTH_REQUIRED without a
  // stored session - even on a dry run. A fake credential file satisfies it locally; the account probe itself is mocked above.
  saveGrokCredentials({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3_600_000 }, DIR);
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR,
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
  grokMock.restore();
  globalThis.fetch = originalFetch;
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const fresh = (label: string) => `${label} ${++counter} ${Date.now()}`;

/** A fixed PRNG (a plain LCG): the same seed always makes the same photo, so the plan is the same every run. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A smooth gradient with a little seeded noise. A solid colour would compress to almost nothing and never test the limit. */
async function photoBytes(width: number, height: number, amplitude: number, seed: number, compressionLevel: number): Promise<Buffer> {
  const random = prng(seed);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      raw[offset] = (x / width) * 255 + (random() * 2 - 1) * amplitude;
      raw[offset + 1] = (y / height) * 255 + (random() * 2 - 1) * amplitude;
      raw[offset + 2] = 128 + (random() * 2 - 1) * amplitude;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png({ compressionLevel }).toBuffer();
}

/** A real image file in the library, as an element's reference; returns its stored bytes. */
function libraryImage(name: string, bytes: Buffer): Buffer {
  writeFileSync(join(DIR, "generated", name), bytes);
  return bytes;
}

const elementAsset = (name: string, refs: string[]) =>
  assets.createAsset({ kind: "element", name, metadata: { elementKind: "scene", name, refs } }) as { id: string };

function save(nodes: Array<{ id: string; type?: string; data: Record<string, unknown> }>, edges: Array<{ id: string; source: string; target: string; data?: Record<string, unknown> }> = []) {
  const created = sessions.createSession({ title: "workflow reference shrink" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: nodes.map((node, index) => ({ id: node.id, x: index * 100, y: 0, ...(node.type ? { type: node.type } : {}), data: node.data })),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data ?? {} })) }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion };
}

/** An element-reference node carrying the asset, and the Grok generate node wired to it via the `img1` slot. */
function referenceGraph(refs: string[]) {
  const element = elementAsset(`Frontal ${++counter}`, refs);
  const nodes = [
    { id: "el", type: "elementReferenceNode", data: { nodeType: "element-reference", elementId: element.id, elementName: "Frontal", refCount: refs.length, missing: false } },
    { id: "gen", data: { provider: "grok", model: "grok-imagine-image-2.0", size: "grok:3:4:1k", n: 8, prompt: fresh("the same character waving"), status: "empty" } },
  ];
  const edges = [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }];
  return { element, graph: { nodes, edges }, sess: save(nodes, edges) };
}

const dryRun = (sess: { sessionId: string; graphVersion: number }) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["gen"], mode: "upstream",
    requestId: `ref-shrink-${++counter}`, dryRun: true }) }).then(async (res) => ({ status: res.status, body: await res.json() as any }));

type PlanInputView = { port: string; index: number; type: string; sha256?: string | null; shrunkFrom?: string | null };
type PlanStepView = { nodeId: string; nodeType: string; inputs: PlanInputView[] };

/** The photo the test attaches: 1536x2048, uncompressed PNG, ~9.4 MB - over the 7 MiB reference limit. */
const oversizedPhoto = () => photoBytes(1536, 2048, 5, 11, 0);
/** A small photo that already fits, made with the same PRNG. */
const smallPhoto = () => photoBytes(64, 64, 4, 3, 6);

describe("a photo over the reference limit", () => {
  it("is shrunk into the plan, the plan says which photo it came from, and the plan is stable across dry runs", async () => {
    const stored = libraryImage("wf-ref-huge.png", await oversizedPhoto());
    const storedB64 = stored.toString("base64");
    const limit = config.limits.maxRefB64Bytes;
    assert.ok(storedB64.length > limit, `the photo should be over the limit (${storedB64.length} > ${limit})`);
    const storedSha256 = sha256Base64(storedB64);

    const { graph, sess } = referenceGraph(["wf-ref-huge.png"]);
    const first = await dryRun(sess);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const plan = first.body as { planHash: string; summary: { run: number }; steps: PlanStepView[] };
    assert.equal(plan.summary.run, 8);

    const refs = plan.steps.flatMap((step) => step.inputs.filter((input) => input.port === "refs"));
    assert.equal(refs.length, 8, "every step of the grok generation carries the photo");
    // The shrink is deterministic: the plan's hash is the hash of the same function called here on the stored bytes.
    const shrunk = await shrinkReferenceToLimit(storedB64, limit);
    const expectedSha256 = sha256Base64(shrunk.b64);
    assert.notEqual(expectedSha256, storedSha256, "a shrunk photo is not the stored photo's bytes");
    for (const ref of refs) {
      assert.equal(ref.sha256, expectedSha256, "the refs input hashes the shrunk copy, not the stored photo");
      assert.equal(ref.shrunkFrom, storedSha256, "and it records the stored photo it was made from");
    }

    // The same graph, planned again: the same plan hash, and not one hash moves.
    const second = await dryRun(sess);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const again = second.body as { planHash: string; steps: PlanStepView[] };
    assert.equal(again.planHash, plan.planHash);
    assert.deepEqual(again.steps.flatMap((step) => step.inputs.filter((input) => input.port === "refs")), refs);

    // The CLI sees the photo as delivered, and knows the app sent a resized copy.
    const attached = { node: "template-node-2", nodeId: "el", elementId: "el-1", elementName: "Frontal", owned: true,
      images: [{ path: "/photos/front.png", filename: "front.png", sourceSha256: sha256Base64(stored.toString("base64")), storedSha256 }] };
    const delivery = checkReferenceDelivery(graph as never, plan.steps, [attached]);
    assert.equal(delivery.ok, true, delivery.ok === false ? delivery.message : "");
    assert.deepEqual(delivery.references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[8, 8]]);
    assert.deepEqual(delivery.references[0]!.resized, ["/photos/front.png"]);
  });

  it("a photo inside the limit is planned exactly as it is, with no shrunkFrom", async () => {
    const stored = libraryImage("wf-ref-small.png", await smallPhoto());
    const storedB64 = stored.toString("base64");
    assert.ok(storedB64.length <= config.limits.maxRefB64Bytes);
    const storedSha256 = sha256Base64(storedB64);

    const { graph, sess } = referenceGraph(["wf-ref-small.png"]);
    const res = await dryRun(sess);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const plan = res.body as { steps: PlanStepView[] };
    const refs = plan.steps.flatMap((step) => step.inputs.filter((input) => input.port === "refs"));
    assert.equal(refs.length, 8);
    for (const ref of refs) {
      assert.equal(ref.sha256, storedSha256, "a photo that fits keeps the hash it always had");
      assert.equal(Object.prototype.hasOwnProperty.call(ref, "shrunkFrom"), false, "and no shrink is recorded");
    }

    const attached = { node: "template-node-2", nodeId: "el", elementId: "el-1", elementName: "Frontal", owned: true,
      images: [{ path: "/photos/small.png", filename: "small.png", sourceSha256: storedSha256, storedSha256 }] };
    const delivery = checkReferenceDelivery(graph as never, plan.steps, [attached]);
    assert.equal(delivery.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(delivery.references[0]!, "resized"), false, "nothing was resized");
  });
});
