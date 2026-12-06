import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ReceivedWriter, discardReceived, hasReceivedFiles, listReceivedIds, loadReceived, receivedDir, saveReceived, sweepPartFiles } from "../lib/engine/receivedStore.ts";

/**
 * The recovery folder (P4c, I2): the provider's bytes are kept outside the library the moment they arrive. A manifest that
 * exists means every file did; whatever does not match its checksum is not evidence of anything.
 */

const roots: string[] = [];
const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "imggen2-received-")); roots.push(dir); return dir; };
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const item = (text: string, over: Record<string, unknown> = {}) => ({ b64: Buffer.from(text).toString("base64"), ext: "png", meta: { prompt: text }, ...over });

test("saved results come back whole, in order, with their sidecars and options", async () => {
  const root = fresh();
  const record = await saveReceived(root, "att_one", [item("first", { fileName: "a.png" }), item("second", { embedMetadata: false })]);
  assert.equal(record.results.length, 2);
  const loaded = await loadReceived(root, "att_one");
  assert.deepEqual(loaded?.map((entry) => Buffer.from(entry.b64, "base64").toString()), ["first", "second"]);
  assert.deepEqual(loaded?.map((entry) => entry.meta), [{ prompt: "first" }, { prompt: "second" }]);
  assert.equal(loaded?.[0]?.fileName, "a.png");
  assert.equal(loaded?.[1]?.embedMetadata, false);
  assert.equal(await hasReceivedFiles(root, "att_one"), true);
});

test("a changed byte is not evidence: the copy does not load", async () => {
  const root = fresh();
  await saveReceived(root, "att_bad", [item("original")]);
  writeFileSync(join(receivedDir(root, "att_bad"), "0.png"), "tampered");
  assert.equal(await loadReceived(root, "att_bad"), null);
});

test("without a manifest nothing is claimed: files written before it do not count", async () => {
  const root = fresh();
  const writer = new ReceivedWriter(root, "att_part");
  await writer.add(item("one"));
  // The manifest of the writer lists what is saved so far; removing it leaves files and no claim.
  rmSync(join(receivedDir(root, "att_part"), "manifest.json"));
  assert.equal(await loadReceived(root, "att_part"), null);
  assert.equal(await hasReceivedFiles(root, "att_part"), false);
});

test("a writer saves results one by one: after each add the manifest lists everything so far", async () => {
  const root = fresh();
  const writer = new ReceivedWriter(root, "att_seq");
  await writer.add(item("one"));
  assert.deepEqual((await loadReceived(root, "att_seq"))?.map((entry) => Buffer.from(entry.b64, "base64").toString()), ["one"]);
  await writer.add(item("two"));
  assert.equal(writer.count, 2);
  assert.deepEqual((await loadReceived(root, "att_seq"))?.map((entry) => Buffer.from(entry.b64, "base64").toString()), ["one", "two"]);
});

test("an unsafe attempt id or extension never reaches the file system", async () => {
  const root = fresh();
  await assert.rejects(() => saveReceived(root, "../escape", [item("x")]));
  await assert.rejects(() => saveReceived(root, "att_ext", [item("x", { ext: "../png" })]));
  assert.equal(await loadReceived(root, "../escape"), null);
  assert.deepEqual(readdirSync(root), []);
});

test("discard removes the folder, the listing shows folders only, and a leftover .part file is swept", async () => {
  const root = fresh();
  await saveReceived(root, "att_a", [item("a")]);
  await saveReceived(root, "att_b", [item("b")]);
  writeFileSync(join(root, "stray-file"), "not a folder");
  writeFileSync(join(receivedDir(root, "att_b"), "1.png.part"), "half");
  assert.deepEqual((await listReceivedIds(root)).sort(), ["att_a", "att_b"]);
  await sweepPartFiles(root, "att_b");
  assert.equal(existsSync(join(receivedDir(root, "att_b"), "1.png.part")), false);
  assert.notEqual(await loadReceived(root, "att_b"), null, "the sweep keeps the real files");
  await discardReceived(root, "att_a");
  assert.deepEqual(await listReceivedIds(root), ["att_b"]);
  await discardReceived(root, "att_missing");
});
