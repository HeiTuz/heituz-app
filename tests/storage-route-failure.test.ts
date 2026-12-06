import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import express from "express";

test("real storage HTTP routes report missing/blocked paths and retry the same path without moving files", async () => {
  const root = await mkdtemp(join(tmpdir(), "imggen2-storage-route-"));
  const previousEnv = { ...process.env };
  for (const key of Object.keys(process.env)) if (!["PATH", "TMPDIR", "TEMP", "TMP", "SystemRoot", "TZ"].includes(key)) delete process.env[key];
  Object.assign(process.env, { IMGGEN2_CONFIG_DIR: join(root, "config"),
    IMGGEN2_TEST_HOME: join(root, "home"), DOTENV_CONFIG_PATH: join(root, "empty.env") });
  await writeFile(join(root, "empty.env"), "");
  const nativeSpawn = childProcess.spawn;
  const calls: Array<{ command: string; args: string[] }> = [];
  let exitCode = 0;
  childProcess.spawn = ((command, args) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit("exit", exitCode));
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
  try {
    const { registerStorageRoutes } = await import("../routes/storage.ts");
    const dir = join(root, "selected", "generated");
    const app = express();
    registerStorageRoutes(app, { rootDir: root, config: { storage: { generatedDir: dir } } });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => { server!.once("listening", resolve); server!.once("error", reject); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await verifyRoutes(base, dir, root, calls, code => { exitCode = code; });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    childProcess.spawn = nativeSpawn; syncBuiltinESMExports();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function verifyRoutes(base: string, dir: string, root: string,
  calls: Array<{ command: string; args: string[] }>, setExitCode: (code: number) => void) {
    const open = async () => {
      const response = await fetch(`${base}/api/storage/open-generated-dir`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: join(root, "ignored") }) });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await open()).body.error.code, "DIRECTORY_NOT_FOUND");
    await assert.rejects(access(dir), { code: "ENOENT" });
    assert.equal(calls.length, 0);
    const missing = await (await fetch(`${base}/api/storage/status`)).json();
    assert.equal(missing.data.targetExists, false);
    assert.equal(missing.data.generatedDirLabel, dir);
    await mkdir(dir, { recursive: true }); await writeFile(join(dir, "original.png"), "keep original");
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await chmod(dir, 0);
      try {
        const blocked = await open();
        assert.equal(blocked.status, 500);
        assert.equal(blocked.body.ok, false);
        assert.equal(blocked.body.error.code, "DIRECTORY_ACCESS_DENIED");
        const status = await (await fetch(`${base}/api/storage/status`)).json();
        assert.equal(status.data.state, "unknown");
      } finally { await chmod(dir, 0o700); }
    }
    setExitCode(3);
    const failed = await open();
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error.code, "DIRECTORY_OPEN_FAILED");
    setExitCode(0);
    assert.deepEqual(await open(), { status: 200, body: { ok: true } });
    assert.ok(calls.every(call => call.args.length === 1 && call.args[0] === dir));
    assert.equal(await readFile(join(dir, "original.png"), "utf8"), "keep original");
    await assert.rejects(access(join(root, "ignored")), { code: "ENOENT" });
}
