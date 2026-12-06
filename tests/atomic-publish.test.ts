import assert from "node:assert/strict";
import { mkdtemp, open, readdir, readFile, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import fsPromises from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { atomicWriteJson } from "../lib/atomicWrite.ts";
import {
  discardStaged, fsyncDirectory, inspectPublished, isStagingName, linkStaged, PublishConflictError, publishBytes, sha256Hex, stageFile,
} from "../lib/atomicPublish.ts";
import { saveNode } from "../lib/nodeStore.ts";

async function withDir<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-publish-"));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const names = async (dir: string) => (await readdir(dir)).sort();

test("stageFile writes a private same-directory file and reports its sha256", () => withDir(async (dir) => {
  const bytes = Buffer.from("result bytes");
  const staged = await stageFile(dir, bytes);
  assert.equal(staged.sha256, sha256Hex(bytes));
  assert.equal(staged.bytes, bytes.length);
  assert.ok(isStagingName(staged.stagingPath.slice(dir.length + 1)), "staging names never look like images");
  assert.equal((await stat(staged.stagingPath)).mode & 0o777, 0o600);
  assert.deepEqual(await readFile(staged.stagingPath), bytes);
  await discardStaged(staged);
  await discardStaged(staged); // idempotent
  assert.deepEqual(await names(dir), []);
}));

test("linkStaged publishes the bytes and leaves the staging file to the caller", () => withDir(async (dir) => {
  const staged = await stageFile(dir, Buffer.from("a"));
  const final = join(dir, "n_1.png");
  assert.deepEqual(await linkStaged(staged, final), { created: true });
  assert.deepEqual(await readFile(final), Buffer.from("a"));
  await discardStaged(staged);
  assert.deepEqual(await names(dir), ["n_1.png"]);
}));

test("a different file at the final name is never overwritten", () => withDir(async (dir) => {
  const final = join(dir, "n_1.png");
  await writeFile(final, "ORIGINAL");
  const staged = await stageFile(dir, Buffer.from("incoming"));
  await assert.rejects(linkStaged(staged, final), (error: unknown) => error instanceof PublishConflictError);
  assert.equal(await readFile(final, "utf8"), "ORIGINAL");
  await discardStaged(staged);
}));

test("republishing identical bytes is a no-op, not a conflict (retried commit)", () => withDir(async (dir) => {
  const final = join(dir, "n_1.png");
  assert.equal((await publishBytes(final, Buffer.from("same"))).created, true);
  const again = await publishBytes(final, Buffer.from("same"));
  assert.equal(again.created, false);
  assert.deepEqual(await names(dir), ["n_1.png"]);
}));

test("allowIdentical:false turns any collision into the raw EEXIST", () => withDir(async (dir) => {
  const final = join(dir, "n_1.png");
  await publishBytes(final, Buffer.from("same"));
  const staged = await stageFile(dir, Buffer.from("same"));
  await assert.rejects(linkStaged(staged, final, { allowIdentical: false }), { code: "EEXIST" });
  await discardStaged(staged);
}));

test("publishBytes leaves no staging file behind on success or on conflict", () => withDir(async (dir) => {
  const final = join(dir, "n_1.png");
  await writeFile(final, "ORIGINAL");
  await assert.rejects(publishBytes(final, Buffer.from("other")), PublishConflictError);
  await publishBytes(join(dir, "n_2.png"), Buffer.from("fine"));
  assert.deepEqual(await names(dir), ["n_1.png", "n_2.png"]);
}));

test("inspectPublished reports sha256 and size, or null when absent", () => withDir(async (dir) => {
  const final = join(dir, "n_1.png");
  assert.equal(await inspectPublished(final), null);
  await publishBytes(final, Buffer.from("12345"));
  assert.deepEqual(await inspectPublished(final), { sha256: sha256Hex("12345"), bytes: 5 });
}));

test("atomicWriteJson replaces the file whole and leaves no temp file", () => withDir(async (dir) => {
  const path = join(dir, "meta.json");
  await atomicWriteJson(path, { a: 1 });
  await atomicWriteJson(path, { a: 2 });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { a: 2 });
  assert.deepEqual(await names(dir), ["meta.json"]);
}));

test("saveNode: a collision keeps the earlier image and sidecar and creates nothing new", () => withDir(async (dir) => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const b64 = png.toString("base64");
  const first = await saveNode(dir, { nodeId: "n_a", b64, generatedDir: dir, ext: "png", meta: { prompt: "first" } });
  assert.equal(first.filename, "n_a.png");
  const before = await names(dir);
  const image = await readFile(join(dir, "n_a.png"));
  const sidecar = await readFile(join(dir, "n_a.png.json"));
  await assert.rejects(saveNode(dir, { nodeId: "n_a", b64, generatedDir: dir, ext: "png", meta: { prompt: "MUST NOT OVERWRITE" } }), { code: "EEXIST" });
  assert.deepEqual(await names(dir), before);
  assert.deepEqual(await readFile(join(dir, "n_a.png")), image);
  assert.deepEqual(await readFile(join(dir, "n_a.png.json")), sidecar);
}));

test("saveNode: an orphan sidecar blocks the save without being modified or leaving the image", () => withDir(async (dir) => {
  await writeFile(join(dir, "n_b.png.json"), "ORPHAN");
  await assert.rejects(saveNode(dir, { nodeId: "n_b", b64: Buffer.from("x").toString("base64"), generatedDir: dir, ext: "png", meta: {} }), { code: "EEXIST" });
  assert.deepEqual(await names(dir), ["n_b.png.json"]);
  assert.equal(await readFile(join(dir, "n_b.png.json"), "utf8"), "ORPHAN");
}));

test("the file is fsynced when staged and the directory when linked", (t) => withDir(async (dir) => {
  const probe = await open(dir);
  const proto = Object.getPrototypeOf(probe) as { sync(this: FileHandle): Promise<void> };
  await probe.close();
  const original = proto.sync;
  const kinds: string[] = [];
  t.mock.method(proto, "sync", async function (this: FileHandle) {
    kinds.push((await this.stat()).isDirectory() ? "dir" : "file");
    return original.call(this);
  });
  const staged = await stageFile(dir, Buffer.from("durable"));
  assert.deepEqual(kinds, ["file"]);
  await linkStaged(staged, join(dir, "n_1.png"));
  assert.deepEqual(kinds, ["file", "dir"]);
  await discardStaged(staged);
}));

test("atomicWriteJson fsyncs the temp file before the rename and the directory after", (t) => withDir(async (dir) => {
  const probe = await open(dir);
  const proto = Object.getPrototypeOf(probe) as { sync(this: FileHandle): Promise<void> };
  await probe.close();
  const original = proto.sync;
  const kinds: string[] = [];
  t.mock.method(proto, "sync", async function (this: FileHandle) {
    kinds.push((await this.stat()).isDirectory() ? "dir" : "file");
    return original.call(this);
  });
  await atomicWriteJson(join(dir, "meta.json"), { ok: true });
  assert.deepEqual(kinds, ["file", "dir"]);
}));

/** Makes link(2) fail the way a filesystem without hard links does; restores it after the test. */
function linkUnsupported(t: TestContext, code: string): { calls: () => number } {
  let calls = 0;
  t.mock.method(fsPromises, "link", async () => { calls++; throw Object.assign(new Error(`${code}: operation not supported`), { code }); });
  syncBuiltinESMExports();
  t.after(() => syncBuiltinESMExports());
  return { calls: () => calls };
}

for (const code of ["EXDEV", "EPERM", "ENOTSUP"]) {
  test(`where link(2) fails with ${code}, the staged bytes are copied into place: fsynced, verified, nothing left behind`, (t) => withDir(async (dir) => {
    const link = linkUnsupported(t, code);
    const bytes = Buffer.from(`result via ${code}`);
    const staged = await stageFile(dir, bytes);
    const final = join(dir, "n_1.png");
    assert.deepEqual(await linkStaged(staged, final), { created: true });
    assert.equal(link.calls(), 1, "link was tried first");
    assert.deepEqual(await readFile(final), bytes);
    assert.equal(sha256Hex(await readFile(final)), staged.sha256);
    await discardStaged(staged);
    assert.deepEqual(await names(dir), ["n_1.png"], "the copy's own temp file was renamed away or removed");
  }));
}

test("the copy fallback fsyncs the copy before it is renamed into place, and the directory after", (t) => withDir(async (dir) => {
  const probe = await open(dir);
  const proto = Object.getPrototypeOf(probe) as { sync(this: FileHandle): Promise<void> };
  await probe.close();
  const original = proto.sync;
  const kinds: string[] = [];
  t.mock.method(proto, "sync", async function (this: FileHandle) {
    kinds.push((await this.stat()).isDirectory() ? "dir" : "file");
    return original.call(this);
  });
  linkUnsupported(t, "EXDEV");
  const staged = await stageFile(dir, Buffer.from("durable"));
  kinds.length = 0;
  await linkStaged(staged, join(dir, "n_1.png"));
  assert.deepEqual(kinds, ["file", "dir"]);
  await discardStaged(staged);
}));

test("the copy fallback never overwrites: a different file is a conflict and stays, identical bytes count as published", (t) => withDir(async (dir) => {
  linkUnsupported(t, "EXDEV");
  const final = join(dir, "n_1.png");
  await writeFile(final, "ORIGINAL");
  const staged = await stageFile(dir, Buffer.from("incoming"));
  await assert.rejects(linkStaged(staged, final), (error: unknown) => error instanceof PublishConflictError);
  assert.equal(await readFile(final, "utf8"), "ORIGINAL");
  await assert.rejects(linkStaged(staged, final, { allowIdentical: false }), { code: "EEXIST" });
  assert.equal(await readFile(final, "utf8"), "ORIGINAL");
  const same = await stageFile(dir, Buffer.from("ORIGINAL"));
  assert.deepEqual(await linkStaged(same, final), { created: false });
  await discardStaged(staged);
  await discardStaged(same);
  assert.deepEqual(await names(dir), ["n_1.png"], "no copy temp file is left by a refused or no-op publication");
}));

test("the copy fallback refuses a staged file whose bytes changed since they were staged", (t) => withDir(async (dir) => {
  linkUnsupported(t, "EXDEV");
  const staged = await stageFile(dir, Buffer.from("as staged"));
  await writeFile(staged.stagingPath, "corrupted afterwards");
  await assert.rejects(linkStaged(staged, join(dir, "n_1.png")), { code: "PUBLISH_VERIFY_FAILED" });
  assert.deepEqual((await names(dir)).filter((name) => !isStagingName(name)), [], "nothing was published");
}));

test("any other link failure is not mistaken for 'cannot link here' and is thrown", (t) => withDir(async (dir) => {
  linkUnsupported(t, "EIO");
  const staged = await stageFile(dir, Buffer.from("x"));
  await assert.rejects(linkStaged(staged, join(dir, "n_1.png")), { code: "EIO" });
  assert.deepEqual((await names(dir)).filter((name) => !isStagingName(name)), []);
}));

test("directory fsync that the platform cannot do (EISDIR, EPERM, EINVAL, ENOTSUP) is skipped; every other failure is thrown", async () => {
  let closed = 0;
  const failingOpen = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };
  const failingSync = (code: string) => async () => ({ sync: async () => { throw Object.assign(new Error(code), { code }); }, close: async () => { closed++; } });
  for (const code of ["EISDIR", "EPERM", "EINVAL", "ENOTSUP"]) {
    await fsyncDirectory("/some/dir", failingOpen(code) as never);
    await fsyncDirectory("/some/dir", failingSync(code) as never);
  }
  assert.equal(closed, 4, "the handle is closed even when sync fails");
  for (const code of ["ENOSPC", "EIO", "EACCES", "ENOENT"]) {
    await assert.rejects(fsyncDirectory("/some/dir", failingOpen(code) as never), { code }, `open: ${code}`);
    await assert.rejects(fsyncDirectory("/some/dir", failingSync(code) as never), { code }, `sync: ${code}`);
  }
  await withDir(async (dir) => { await fsyncDirectory(dir); });
});
