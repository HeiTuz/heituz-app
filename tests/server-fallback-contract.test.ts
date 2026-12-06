import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";

function occupy(port: number) {
  return new Promise<Server>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(server));
  });
}

async function assertPortOccupied(port: number) {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve();
      else reject(err);
    });
    probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      probe.close(() => reject(new Error(`expected port ${port} to be occupied`)));
    });
  });
}

test("server falls back when advertised localhost port is occupied", async (t) => {
  if (process.platform === "win32") {
    t.skip("Windows GitHub runners do not reliably hold the probe port for the spawned server");
    return;
  }
  const preferred = 4700 + Math.floor(Math.random() * 300);
  const blocker = await occupy(preferred);
  await assertPortOccupied(preferred);
  const home = mkdtempSync(join(tmpdir(), "imggen2-server-fallback-"));
  const generated = mkdtempSync(join(tmpdir(), "imggen2-server-fallback-generated-"));
  const advertisePath = join(home, "server.json");
  const watcher = watch(home, { persistent: false });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const advertised = new Promise<void>((resolve, reject) => {
    watcher.on("change", (_event, filename) => { if (filename === "server.json") resolve(); });
    watcher.once("error", reject);
    timer = setTimeout(() => reject(new Error("final server advertisement did not appear")), 8000);
  });
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown> | undefined;
  let output = "";
  try {
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        IMGGEN2_PORT: String(preferred),
        IMGGEN2_HOST: "127.0.0.1",
        IMGGEN2_CONFIG_DIR: home,
        IMGGEN2_GENERATED_DIR: generated,
        IMGGEN2_NO_OAUTH_PROXY: "1",
      },
    });
    exited = once(child, "exit");
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    await Promise.race([advertised, exited.then(() => { throw new Error("server exited before advertising"); })]).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}\nchild exit=${child?.exitCode} signal=${child?.signalCode}\n${output}`, { cause: error });
    });
    assert.ok(existsSync(advertisePath), `final server advertisement did not appear\n${output}`);
    const info = JSON.parse(readFileSync(advertisePath, "utf-8"));
    assert.equal(info.backend.configuredPort, preferred);
    assert.notEqual(info.backend.actualPort, preferred, "should have fallen back to a different port");
    assert.ok(info.backend.actualPort > preferred, "fallback port should be higher than preferred");
    assert.equal(info.backend.url, `http://127.0.0.1:${info.backend.actualPort}`);
  } finally {
    clearTimeout(timer);
    watcher.close();
    child?.kill("SIGTERM");
    if (exited) await exited;
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(generated, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
