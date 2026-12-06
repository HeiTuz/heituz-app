import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import sharp from "sharp";
import type { SessionGraph } from "../bin/lib/workflowGraph.ts";

/**
 * Committing an attach element is an update of the asset, and the engine reads \`updatedAt\` as the element's revision (references.ts).
 * The plan hash is the engine's own (nodeStepParams leaves revision stamps out), so a plan made before the commit has to stay the
 * plan a run can be confirmed with: this runs the real planner to hold that, instead of a fixed hash on a fake app.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-attach-planhash-"));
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
const { attachReferenceFiles, discardAttached, thingsOf } = await import("../bin/lib/workflowAttach.ts");
const { commitAttached } = await import("../bin/lib/workflowAttachReuse.ts");
const { readReferenceFiles } = await import("../bin/lib/workflowReferenceFiles.ts");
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

async function attachOne(name: string, color: string) {
  const path = join(DIR, name);
  writeFileSync(path, await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer());
  const read = await readReferenceFiles([path], config.limits.maxRefB64Bytes);
  assert.equal(read.ok, true);
  if (read.ok !== true) throw new Error("unreadable");
  return attachReferenceFiles(base, [read.files.get(path)!]);
}

async function sessionWith(element: Awaited<ReturnType<typeof attachOne>>) {
  const graph: SessionGraph = { nodes: [
    { id: "el", x: 0, y: 0, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "gen", x: 100, y: 0, data: { provider: "oauth", model: "gpt-6-luna", prompt: "the same character", n: 2, status: "empty" } },
  ], edges: [{ id: "e1", source: "el", target: "gen", data: { sourceHandle: "refs", targetHandle: "img1" } }] };
  const filled = attachReference(graph, "el", { elementId: element.elementId, elementName: element.elementName, thumbnailUrl: element.thumbnailUrl, refCount: element.refCount });
  const created = sessions.createSession({ title: "plan hash" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: filled.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, ...(node.id === "el" ? { type: "elementReferenceNode" } : {}), data: node.data })),
    edges: filled.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number };
  return { sessionId: created.id, graphVersion: saved.graphVersion };
}

const plan = (s: { sessionId: string; graphVersion: number }, expectedPlanHash?: string) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ...s, targets: ["gen"], mode: "upstream", requestId: "attach-plan-hash", dryRun: true, ...(expectedPlanHash ? { expectedPlanHash } : {}) }) });

test("the commit moves the element's revision but not the plan hash: the plan made before it still confirms", async () => {
  const element = await attachOne("ph1.png", "#aa3355");
  const s = await sessionWith(element);
  const PAST = 1;
  dbModule.getDb().prepare("UPDATE assets SET updated_at = ? WHERE id = ?").run(PAST, element.elementId);
  const first = await plan(s);
  assert.equal(first.status, 200);
  const before = await first.json() as { planHash: string; steps: unknown[] };
  const records = await commitAttached(base, [{ elementId: element.elementId, elementName: element.elementName, images: element.images, owned: element.owned }]);
  assert.ok(assets.getAsset(element.elementId)!.updatedAt > PAST, "the commit really is an update of the asset");
  assert.equal(records[0]!.owned, false);
  const confirmed = await plan(s, before.planHash);
  assert.equal(confirmed.status, 200, "the hash returned before the commit is not refused as PLAN_CHANGED");
  const after = await confirmed.json() as { planHash: string; steps: unknown[] };
  assert.equal(after.planHash, before.planHash);
  const shape = (steps: unknown[]) => steps.map((step) => { const { attemptId: _a, stepId: _s, ...rest } = step as Record<string, unknown>; return rest; });
  assert.deepEqual(shape(after.steps), shape(before.steps), "the plan itself does not move either (only the ids minted per dry run differ)");
});

test("a committed element is released from this call's cleanup; an uncommitted one stays removable", async () => {
  const element = await attachOne("ph2.png", "#3355aa");
  const record = { elementId: element.elementId, elementName: element.elementName, images: element.images, owned: element.owned };
  assert.equal(thingsOf([record]).elementIds.length, 1);
  assert.equal(thingsOf([record]).elementIds.length, 1, "before the commit it is this call's to clean up");
  const committed = await commitAttached(base, [record]);
  assert.deepEqual(thingsOf(committed), { files: [], elementIds: [] });
  assert.deepEqual(await discardAttached(base, thingsOf(committed)), { files: [], elementIds: [] });
  assert.ok(assets.getAsset(element.elementId), "nothing was removed");
  const reused = await attachOne("ph2.png", "#3355aa");
  assert.equal(reused.owned, false);
  const reusedAt = assets.getAsset(reused.elementId)!.updatedAt;
  await commitAttached(base, [{ elementId: reused.elementId, elementName: reused.elementName, images: reused.images, owned: reused.owned }]);
  assert.equal(assets.getAsset(reused.elementId)!.updatedAt, reusedAt, "a reused element is not written");
});

/** A front for the app that forwards every request; the answer to a PATCH is lost (socket cut) after the app applied it or before. */
async function lossyFront(applyFirst: boolean, rewriteReadBack?: (asset: unknown) => unknown): Promise<{ url: string; close: () => Promise<void> }> {
  const front = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "PATCH" && !applyFirst) { req.socket.destroy(); return; }
      const body = Buffer.concat(chunks);
      void fetch(`${base}${req.url}`, { method: req.method, headers: { "content-type": String(req.headers["content-type"] ?? "application/json") }, ...(body.length ? { body } : {}) }).then(async (upstream) => {
        const bytes = Buffer.from(await upstream.arrayBuffer());
        if (req.method === "PATCH") { req.socket.destroy(); return; }
        if (rewriteReadBack && req.method === "GET" && /^\/api\/assets\//.test(String(req.url))) {
          const parsed = JSON.parse(bytes.toString()) as { asset?: unknown };
          res.writeHead(upstream.status, { "content-type": "application/json" }).end(Buffer.from(JSON.stringify({ ...parsed, asset: rewriteReadBack(parsed.asset) })));
          return;
        }
        res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" }).end(bytes);
      });
    });
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(front.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => front.close(() => resolve())) };
}

const withoutRecord = (asset: unknown): unknown => ({ ...(asset as Record<string, unknown>), metadata: { elementKind: "scene", name: "mine", refs: [] } });

const withOtherPhotos = (asset: unknown): unknown => ({ ...(asset as Record<string, unknown>),
  metadata: { elementKind: "scene", name: "mine", refs: [],
    workflowAttach: { version: 1, committed: false, sources: ["a".repeat(64)], stored: [{ filename: "other.png", sha256: "b".repeat(64) }] } } });

const withOtherRefs = (asset: unknown): unknown => ({ ...(asset as Record<string, unknown>), filePath: "other.png",
  metadata: { ...(asset as { metadata?: Record<string, unknown> }).metadata, refs: ["other.png"] } });

test("a commit whose answer is lost is read back: applied or unknown is released, only a proven not-committed element stays owned", async () => {
  const applied = await attachOne("ph3.png", "#556677");
  const lost = await lossyFront(true);
  const afterApplied = await commitAttached(lost.url, [applied]);
  await lost.close();
  assert.equal(assets.getAsset(applied.elementId)!.metadata !== null, true);
  assert.deepEqual(thingsOf(afterApplied), { files: [], elementIds: [] }, "the app applied it: another call may reuse it, so it is never removed");

  const dropped = await attachOne("ph4.png", "#776655");
  const cut = await lossyFront(false);
  const afterDropped = await commitAttached(cut.url, [dropped]);
  await cut.close();
  assert.equal(thingsOf(afterDropped).elementIds.length, 1, "read back as not committed: still this call's to clean up");

  const unknown = await attachOne("ph5.png", "#665577");
  const afterUnknown = await commitAttached("http://127.0.0.1:1", [unknown]);
  assert.deepEqual(thingsOf(afterUnknown), { files: [], elementIds: [] }, "state not confirmed: released, never deleted");
});

test("a lost PATCH answer is proven not-committed only when the read-back still holds this call's own uncommitted record", async () => {
  const rewritten = await attachOne("ph6.png", "#123456");
  const applied = await lossyFront(true, withoutRecord);
  const afterApplied = await commitAttached(applied.url, [rewritten]);
  await applied.close();
  assert.deepEqual(thingsOf(afterApplied), { files: [], elementIds: [] }, "our record is gone: unknown, so never removed");
  assert.ok(assets.getAsset(rewritten.elementId), "the element is still there");

  const dropped = await attachOne("ph7.png", "#654321");
  const before = await lossyFront(false, withoutRecord);
  const afterDropped = await commitAttached(before.url, [dropped]);
  await before.close();
  assert.deepEqual(thingsOf(afterDropped), { files: [], elementIds: [] }, "a read-back without our record proves nothing");

  const other = await attachOne("ph8.png", "#abcdef");
  const wrong = await lossyFront(true, withOtherPhotos);
  const afterOther = await commitAttached(wrong.url, [other]);
  await wrong.close();
  assert.deepEqual(thingsOf(afterOther), { files: [], elementIds: [] }, "a record of other photos is not ours to trust");

  const moved = await attachOne("ph9.png", "#0f0e0d");
  const readRefs = await lossyFront(false, withOtherRefs);
  const afterMoved = await commitAttached(readRefs.url, [moved]);
  await readRefs.close();
  assert.deepEqual(thingsOf(afterMoved), { files: [], elementIds: [] }, "the refs and filePath were rewritten, so this is not this call's uncommitted element any more");
});
