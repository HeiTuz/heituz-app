import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import sharp from "sharp";
import type { RuntimeContext } from "../lib/runtimeContext.ts";

test("sidecar EIO leaves no new history version and rolls an existing update back byte for byte", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "retouch-transaction-"));
  let failure: "none" | "write" | "rename" | "rollback" = "none";
  const stub = mock.module("fs/promises", { namedExports: { ...fs, async writeFile(path: string, data: string | Buffer) {
    if (failure === "write" && path.endsWith(".json")) throw Object.assign(new Error("injected sidecar EIO"), { code: "EIO" });
    return fs.writeFile(path, data);
  }, async rename(source: string, target: string) {
    if ((failure === "rename" || failure === "rollback") && target.endsWith(".png")) throw Object.assign(new Error("injected image rename EIO"), { code: "EIO" });
    if (failure === "rollback" && source.endsWith("metadata.backup")) throw Object.assign(new Error("injected rollback EIO"), { code: "EIO" });
    return fs.rename(source, target);
  } } });
  const invalidations: string[][] = [];
  const index = mock.module(new URL("../lib/historyIndex.ts", import.meta.url).href, { namedExports: { invalidateHistoryIndex() {
    const files = readdirSync(root).filter((name) => name.endsWith(".png"));
    for (const filename of files) assert.ok(existsSync(join(root, `${filename}.json`)), "index invalidation follows sidecar publication");
    invalidations.push(files);
  } } });
  try {
    const store = await import("../lib/canvasVersionStore.ts");
    const { listHistoryRows } = await import("../lib/historyList.ts");
    const ctx = { config: { storage: { generatedDir: root } }, packageVersion: "fixture" } as RuntimeContext;
    const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
    const next = await sharp({ create: { width: 1, height: 1, channels: 4, background: "blue" } }).png().toBuffer();
    const original = await store.createCanvasVersion(ctx, { sourceFilename: "source.png", buffer: png, prompt: "original" });
    assert.deepEqual(invalidations, [[original.filename]], "history invalidation must observe the completely published new image");
    const beforePng = await fs.readFile(join(root, original.filename));
    const beforeMeta = await fs.readFile(join(root, `${original.filename}.json`));
    const beforeRows = await listHistoryRows(root);
    failure = "write";
    await assert.rejects(store.createCanvasVersion(ctx, { sourceFilename: "source.png", buffer: next, prompt: "failed new version" }), /injected sidecar EIO/);
    assert.deepEqual((await listHistoryRows(root)).map((row) => row.filename), beforeRows.map((row) => row.filename), "a failed new PNG must not be rediscovered through embedded XMP");
    await assert.rejects(store.updateCanvasVersion(ctx, original.filename, { buffer: next, prompt: "failed update" }), /injected sidecar EIO/);
    assert.deepEqual(await fs.readFile(join(root, original.filename)), beforePng);
    assert.deepEqual(await fs.readFile(join(root, `${original.filename}.json`)), beforeMeta);
    assert.deepEqual((await listHistoryRows(root)).map((row) => [row.filename, row.prompt]), beforeRows.map((row) => [row.filename, row.prompt]));
    // Both writes succeeded, but PNG publication fails after metadata publication.
    // Create removes its own unpublished sidecar; update restores the exact old sidecar with an atomic rename.
    failure = "rename";
    await assert.rejects(store.createCanvasVersion(ctx, { sourceFilename: "source.png", buffer: next }), /injected image rename EIO/);
    assert.deepEqual((await listHistoryRows(root)).map((row) => row.filename), beforeRows.map((row) => row.filename));
    await assert.rejects(store.updateCanvasVersion(ctx, original.filename, { buffer: next, prompt: "failed rename" }), /injected image rename EIO/);
    assert.deepEqual(await fs.readFile(join(root, original.filename)), beforePng);
    assert.deepEqual(await fs.readFile(join(root, `${original.filename}.json`)), beforeMeta);
    assert.deepEqual(await fs.readdir(root), [original.filename, `${original.filename}.json`]);
    // If the filesystem also refuses rollback, expose a distinct error and retain the recovery bytes.
    failure = "rollback";
    await assert.rejects(store.updateCanvasVersion(ctx, original.filename, { buffer: next, prompt: "rollback also refused" }), (error: unknown) => {
      assert.ok(error instanceof AggregateError && "code" in error && "recoveryPath" in error);
      assert.equal(error.code, "CANVAS_VERSION_ROLLBACK_FAILED");
      assert.equal(typeof error.recoveryPath, "string");
      return true;
    });
    const transaction = (await fs.readdir(root)).find((name) => name.startsWith(".canvas-transaction-"));
    assert.ok(transaction);
    assert.deepEqual(await fs.readFile(join(root, transaction, "metadata.backup")), beforeMeta);
    assert.deepEqual(await fs.readFile(join(root, original.filename)), beforePng);
    assert.equal(JSON.parse(await fs.readFile(join(root, `${original.filename}.json`), "utf8")).prompt, "rollback also refused",
      "rollback failure is explicitly incomplete, not misreported as an intact previous version");
    assert.equal(invalidations.length, 1, "none of the failed saves may report a committed history change");
  } finally { stub.restore(); index.restore(); }
});
