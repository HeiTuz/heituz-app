import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import sharp from "sharp";

/** Reuse of attach elements (bin/lib/workflowAttachReuse.ts) against the app's real asset, import and /generated routes. */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-attach-reuse-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
mkdirSync(join(DIR, "generated"), { recursive: true });
const { registerImageImportRoutes } = await import("../routes/imageImport.ts");
const { registerAssetsRoutes } = await import("../routes/assets.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const assets = await import("../lib/assetsStore.ts");
const dbModule = await import("../lib/db.ts");
const { attachReferenceFiles, discardAttached, thingsOf } = await import("../bin/lib/workflowAttach.ts");
const { commitAttached } = await import("../bin/lib/workflowAttachReuse.ts");
const { readReferenceFiles } = await import("../bin/lib/workflowReferenceFiles.ts");

let app: Server;
let base = "";
let imports = 0;

before(async () => {
  const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "8mb" }));
  server.use((req, _res, next) => { if (req.method === "POST" && req.path === "/api/history/import-local") imports += 1; next(); });
  server.use("/generated", express.static(join(DIR, "generated")));
  registerImageImportRoutes(server, ctx);
  registerAssetsRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function photo(name: string, color: string): Promise<string> {
  const path = join(DIR, name);
  writeFileSync(path, await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer());
  return path;
}

async function filesOf(paths: string[]) {
  const read = await readReferenceFiles(paths, config.limits.maxRefB64Bytes);
  assert.equal(read.ok, true);
  if (read.ok !== true) throw new Error("unreadable");
  return paths.map((path) => read.files.get(path)!);
}

const elementCount = (): number => assets.listAssets({ kind: "element", limit: 500 }).assets.length;

test("a committed element is reused for the same photos in the same order; nothing is imported or created", async () => {
  const a = await photo("a1.png", "#aa3355"), b = await photo("b1.png", "#3355aa");
  const first = await attachReferenceFiles(base, await filesOf([a, b]));
  assert.equal(first.owned, true);

  const beforeCommit = await attachReferenceFiles(base, await filesOf([a, b]));
  assert.equal(beforeCommit.owned, true, "an element whose plan was not accepted yet is not reused");
  assert.notEqual(beforeCommit.elementId, first.elementId);

  await commitAttached(base, [first]);
  const importsBefore = imports, elementsBefore = elementCount();
  const reused = await attachReferenceFiles(base, await filesOf([a, b]));
  assert.equal(reused.owned, false);
  assert.equal(reused.elementId, first.elementId);
  assert.equal(imports, importsBefore, "no import");
  assert.equal(elementCount(), elementsBefore, "no new element");
  assert.deepEqual(reused.images.map((image) => image.path), [a, b], "paths are the current input");
  assert.deepEqual(reused.images.map((image) => image.storedSha256), first.images.map((image) => image.storedSha256));
  assert.deepEqual(reused.images.map((image) => image.sourceSha256), first.images.map((image) => image.sourceSha256));
  await discardAttached(base, thingsOf([beforeCommit]));
});

test("a reused element and its files survive the cleanup of a failed plan", async () => {
  const a = await photo("a2.png", "#112233");
  const made = await attachReferenceFiles(base, await filesOf([a]));
  await commitAttached(base, [made]);
  const reused = await attachReferenceFiles(base, await filesOf([a]));
  assert.deepEqual(thingsOf([reused]), { files: [], elementIds: [] });
  const left = await discardAttached(base, thingsOf([reused]));
  assert.deepEqual(left, { files: [], elementIds: [] });
  assert.ok(assets.getAsset(made.elementId), "element still there");
  const res = await fetch(`${base}/generated/${encodeURIComponent(made.images[0]!.filename)}`);
  assert.equal(res.ok, true, "file still there");
});

test("another order, another digest, or a changed stored file makes a new element", async () => {
  const a = await photo("a3.png", "#445566"), b = await photo("b3.png", "#665544");
  const made = await attachReferenceFiles(base, await filesOf([a, b]));
  await commitAttached(base, [made]);

  const reordered = await attachReferenceFiles(base, await filesOf([b, a]));
  assert.equal(reordered.owned, true);
  assert.notEqual(reordered.elementId, made.elementId);

  const fewer = await attachReferenceFiles(base, await filesOf([a]));
  assert.equal(fewer.owned, true);

  writeFileSync(a, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ffffff" } }).png().toBuffer());
  const changed = await attachReferenceFiles(base, await filesOf([a, b]));
  assert.equal(changed.owned, true, "a photo with new bytes is a new digest");

  appendFileSync(join(DIR, "generated", made.images[0]!.filename), "tamper");
  const again = await attachReferenceFiles(base, await filesOf([b, a].reverse()));
  assert.notEqual(again.elementId, made.elementId, "the stored file changed, so the old element is not trusted");
  assert.equal(again.owned, true);
});

test("an element without the record, with another tag, or with changed refs is never reused", async () => {
  const a = await photo("a4.png", "#778899");
  const made = await attachReferenceFiles(base, await filesOf([a]));
  const filename = made.images[0]!.filename;
  const metadata = { elementKind: "scene", name: "mine", refs: [filename] };
  const personal = assets.createAsset({ kind: "element", name: "mine", filePath: filename, tags: ["imggen2.workflow-attach"], metadata });
  const untagged = assets.createAsset({ kind: "element", name: "untagged", filePath: filename, tags: [], metadata: { ...metadata, workflowAttach: { version: 1, committed: true, sources: [made.images[0]!.sourceSha256], stored: [{ filename, sha256: made.images[0]!.storedSha256 }] } } });
  assert.ok(personal && untagged);
  const next = await attachReferenceFiles(base, await filesOf([a]));
  assert.equal(next.owned, true);
  assert.ok(![personal.id, untagged.id].includes(next.elementId));

  await commitAttached(base, [next]);
  assets.updateAsset(next.elementId, { metadata: { ...next.images.length ? { elementKind: "scene", name: next.elementName, refs: [filename] } : {}, workflowAttach: { version: 1, committed: true, sources: [next.images[0]!.sourceSha256], stored: next.images.map((image) => ({ filename: image.filename, sha256: image.storedSha256 })) } } });
  const afterEdit = await attachReferenceFiles(base, await filesOf([a]));
  assert.notEqual(afterEdit.elementId, next.elementId, "refs differ from the recorded stored files");
});

test("a changed stored file stops reuse even when the photos are the same", async () => {
  const a = await photo("a5.png", "#abcdef");
  const made = await attachReferenceFiles(base, await filesOf([a]));
  await commitAttached(base, [made]);
  appendFileSync(join(DIR, "generated", made.images[0]!.filename), "tamper");
  const again = await attachReferenceFiles(base, await filesOf([a]));
  assert.equal(again.owned, true);
  assert.notEqual(again.elementId, made.elementId);
});
