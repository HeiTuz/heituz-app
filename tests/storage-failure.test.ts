import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDirectory } from "../lib/openDirectory.ts";
import { writeFileUnique } from "../lib/filename.ts";
import { inspectGeneratedStorage } from "../lib/storageMigration.ts";
import { openGeneratedDir } from "../ui/src/lib/api-history.ts";

function child() { return Object.assign(new EventEmitter(), { unref() {} }); }
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "imggen2-storage-failure-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

test("opening a missing configured directory does not create it or use a fallback", async t => {
  const root = await fixture(t), dir = join(root, "missing", "generated");
  let calls = 0;
  const result = await openDirectory(dir, { spawnImpl: () => { calls++; return child(); } });
  assert.equal(result.ok, false);
  assert.equal(result.code, "DIRECTORY_NOT_FOUND");
  assert.equal(calls, 0);
  await assert.rejects(access(dir), { code: "ENOENT" });
  assert.deepEqual(await readdir(root), []);
});

test("a configured file is rejected and its bytes remain intact", async t => {
  const root = await fixture(t), dir = join(root, "generated");
  await writeFile(dir, "keep existing file");
  const result = await openDirectory(dir, { spawnImpl: () => { throw Error("must not launch"); } });
  assert.equal(result.code, "DIRECTORY_NOT_DIRECTORY");
  assert.equal(await readFile(dir, "utf8"), "keep existing file");
  const status = await inspectGeneratedStorage({ config: { storage: { generatedDir: dir } } });
  assert.equal(status.state, "unknown");
});

test("an inaccessible temporary directory fails and can be explicitly retried after access returns", async t => {
  if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("POSIX non-root permission check");
  const root = await fixture(t), dir = join(root, "generated");
  await mkdir(dir); await writeFile(join(dir, "original.png"), "original");
  await chmod(dir, 0);
  try {
    assert.equal((await openDirectory(dir)).code, "DIRECTORY_ACCESS_DENIED");
    const status = await inspectGeneratedStorage({ config: { storage: { generatedDir: dir } } });
    assert.equal(status.state, "unknown");
    assert.equal(status.ok, false);
  } finally { await chmod(dir, 0o700); }
  const result = await openDirectory(dir, { spawnImpl: () => {
    const opener = child(); queueMicrotask(() => opener.emit("exit", 0)); return opener;
  } });
  assert.deepEqual(result, { ok: true });
  assert.equal(await readFile(join(dir, "original.png"), "utf8"), "original");
});

test("an opener timeout or signal exit is unconfirmed failure rather than success", async t => {
  const dir = await fixture(t);
  const waiting = await openDirectory(dir, { settleMs: 5, spawnImpl: child });
  assert.equal(waiting.ok, false);
  assert.equal(waiting.code, "DIRECTORY_OPEN_UNCONFIRMED");
  const signaled = await openDirectory(dir, { spawnImpl: () => {
    const opener = child(); queueMicrotask(() => opener.emit("exit", null)); return opener;
  } });
  assert.equal(signaled.ok, false);
});

test("failed local writes keep the configured path; an explicit retry preserves original versions", async t => {
  const root = await fixture(t), dir = join(root, "generated");
  await writeFile(join(root, "original.png"), "outside original");
  await assert.rejects(writeFileUnique(dir, "original.png", Buffer.from("new")), { code: "ENOENT" });
  assert.deepEqual(await readdir(root), ["original.png"]);
  await mkdir(dir); await writeFile(join(dir, "original.png"), "inside original");
  assert.equal(await writeFileUnique(dir, "original.png", Buffer.from("new")), "original_2.png");
  assert.equal(await readFile(join(dir, "original.png"), "utf8"), "inside original");
  assert.equal(await readFile(join(root, "original.png"), "utf8"), "outside original");
});

test("the UI API rejects a false success envelope", async t => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => Response.json({ ok: false });
  await assert.rejects(openGeneratedDir(), /Could not confirm/);
  globalThis.fetch = async () => Response.json({ ok: true });
  assert.deepEqual(await openGeneratedDir(), { ok: true });
});

test("storage failure messages exist in every supported locale", async () => {
  for (const locale of ["ko", "en", "zh-Hant", "zh-Hans"]) {
    const dictionary = JSON.parse(await readFile(`ui/src/i18n/${locale}.json`, "utf8"));
    for (const key of ["openGeneratedDirMissing", "openGeneratedDirDenied", "openGeneratedDirNotDirectory", "openGeneratedDirUnconfirmed"]) {
      assert.ok(typeof dictionary.toast[key] === "string" && dictionary.toast[key].length > 0, `${locale}:${key}`);
    }
    assert.ok(dictionary.gallery.storageFolderMissing);
    assert.ok(dictionary.gallery.storagePathUnknown);
  }
});
