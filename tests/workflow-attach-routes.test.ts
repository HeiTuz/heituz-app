import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import sharp from "sharp";

/**
 * `heituz workflow plan --edits` puts photos on an image-load node through the app's own routes: `POST /api/history/import-local`,
 * the stored copy read back from `/generated`, and `POST /api/assets`. The CLI side (bin/lib/workflowAttach.ts) runs here against
 * those real routes, then the real planner is asked for a dry run of a graph that holds the element it made: the hash the CLI
 * recorded for the stored copy has to be the hash the plan lists for every step, which is the whole premise of the delivery check.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-attach-routes-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
mkdirSync(join(DIR, "generated"), { recursive: true });
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerImageImportRoutes } = await import("../routes/imageImport.ts");
const { registerAssetsRoutes } = await import("../routes/assets.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const assets = await import("../lib/assetsStore.ts");
const service = await import("../lib/engine/service.ts");
const dbModule = await import("../lib/db.ts");
const { attachReferenceFiles, WORKFLOW_ATTACH_TAG } = await import("../bin/lib/workflowAttach.ts");
const { readReferenceFiles } = await import("../bin/lib/workflowReferenceFiles.ts");
const { checkReferenceDelivery } = await import("../bin/lib/workflowReferenceDelivery.ts");
const { attachReference } = await import("../bin/lib/workflowGraph.ts");

let app: Server;
let base = "";

before(async () => {
  const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "8mb" }));
  server.use("/generated", express.static(join(DIR, "generated")));
  registerImageImportRoutes(server, ctx);
  registerAssetsRoutes(server, ctx);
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

const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function photo(name: string, color: string): Promise<string> {
  const path = join(DIR, name);
  writeFileSync(path, await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer());
  return path;
}

test("photos attached through the app's own routes are the hashes its plan lists for every step", async () => {
  const paths = [await photo("front.png", "#aa3355"), await photo("side.png", "#3355aa")];
  const read = await readReferenceFiles(paths, config.limits.maxRefB64Bytes);
  assert.equal(read.ok, true);
  if (read.ok !== true) return;
  const attached = await attachReferenceFiles(base, paths.map((path) => read.files.get(path)!));

  // The library holds the stored copies, in order, and the CLI recorded the hash of exactly those bytes.
  assert.equal(attached.refCount, 2);
  for (const [index, image] of attached.images.entries()) {
    assert.equal(image.sourceSha256, hex(readFileSync(paths[index]!)));
    assert.equal(image.storedSha256, hex(readFileSync(join(DIR, "generated", image.filename))), "the hash of what the library really holds");
    assert.match(image.filename, /^imported-.*\.png$/);
  }
  // The element is a scene element of those files, marked as made by this tool.
  const element = assets.getAsset(attached.elementId);
  assert.equal(element?.kind, "element");
  assert.deepEqual((element?.metadata as { refs: string[] }).refs, attached.images.map((image) => image.filename));
  assert.deepEqual(element?.tags, [WORKFLOW_ATTACH_TAG]);

  // The planner, asked about a graph that holds the element, lists those hashes on every step, as references.
  const graph = { nodes: [
    { id: "el", x: 0, y: 0, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "gen", x: 100, y: 0, data: { provider: "oauth", model: "gpt-6-luna", prompt: "the same character", n: 2, status: "empty" } },
  ], edges: [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }] };
  const filled = attachReference(graph as never, "el", { elementId: attached.elementId, elementName: attached.elementName, thumbnailUrl: attached.thumbnailUrl, refCount: attached.refCount });
  const created = sessions.createSession({ title: "attach routes" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: filled.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, ...(node.id === "el" ? { type: "elementReferenceNode" } : {}), data: node.data })),
    edges: filled.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number };
  const response = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["gen"], mode: "upstream", requestId: "attach-routes-plan", dryRun: true }) });
  assert.equal(response.status, 200);
  const plan = await response.json() as { steps: Array<{ nodeId: string; nodeType: string; inputs: Array<{ port: string; sha256: string | null }> }> };
  const steps = plan.steps.filter((step) => step.nodeType === "image.generate");
  assert.equal(steps.length, 2);
  for (const step of steps) {
    assert.deepEqual(step.inputs.filter((input) => input.port === "refs").map((input) => input.sha256), attached.images.map((image) => image.storedSha256));
  }
  // So the delivery check agrees, and it would not have agreed with the hashes of the files on the CLI's disk.
  const record = { node: "template-node-2", nodeId: "el", elementId: attached.elementId, elementName: attached.elementName, images: attached.images, owned: attached.owned };
  const delivery = checkReferenceDelivery(filled, plan.steps, [record]);
  assert.equal(delivery.ok, true);
  assert.deepEqual(delivery.references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[2, 2]]);
  const bySource = checkReferenceDelivery(filled, plan.steps, [{ ...record, images: attached.images.map((image) => ({ ...image, storedSha256: image.sourceSha256 })) }]);
  assert.equal(bySource.ok, false, "the app's copy carries metadata, so a plan never lists the hash of the original file");
});

test("an app that cannot be reached fails the attach with the stage and no half-made element", async () => {
  const path = await photo("lonely.png", "#223344");
  const read = await readReferenceFiles([path], config.limits.maxRefB64Bytes);
  assert.equal(read.ok, true);
  if (read.ok !== true) return;
  const before = assets.listAssets({ kind: "element" }).assets.length;
  await assert.rejects(attachReferenceFiles("http://127.0.0.1:1", [read.files.get(path)!]),
    (error: { code?: string; stage?: string }) => error.code === "WORKFLOW_REFERENCE_ATTACH_FAILED" && error.stage === "import");
  assert.equal(assets.listAssets({ kind: "element" }).assets.length, before);
});
