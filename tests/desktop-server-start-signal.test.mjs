import { it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { on, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { ServerSupervisor } from "../desktop/lib/server.mjs";

const FIXTURE = `
import { createServer } from "node:http";
let app = process.env.FIXTURE_APP, bootId = process.env.FIXTURE_BOOT || process.env.IMGGEN2_BOOT_ID;
process.on("message", (message) => {
  if (message.app) app = message.app;
  if (message.bootId) bootId = message.bootId;
  if (message.stdout) process.stdout.write(message.stdout);
  process.send({ type: "updated" });
});
createServer((_req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true, app, bootId }));
  process.send({ type: "health" });
}).listen(Number(process.env.IMGGEN2_PORT), "127.0.0.1", () => {
  if (process.env.FIXTURE_FRAGMENT === "1") process.stdout.write("HeiTuz server running at http://127.0.0.1:" + process.env.IMGGEN2_PORT);
  process.send({ type: "listening" });
});
`;

function message(child, type) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(4_000);
    const cleanup = () => { child.off("message", receive); signal.removeEventListener("abort", abort); };
    const receive = (value) => { if (value.type === type) { cleanup(); resolve(value); } };
    const abort = () => { cleanup(); reject(new Error(`fixture message missing: ${type}`)); };
    child.on("message", receive);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function harness(mode) {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  const dir = mkdtempSync(join(tmpdir(), "imggen2-start-signal-"));
  let child, listening, bootId;
  const settings = { port, nodeBinary: process.execPath, configDir: dir, devLogging: false };
  const supervisor = new ServerSupervisor({
    rootDir: dir, logFile: join(dir, "server.log"), isPackaged: false,
    runCli: async () => ({ code: 3, stderr: "", stdout: JSON.stringify({
      schema: "imggen2-status/1", manager: { state: "absent" }, serviceOwnership: "unmanaged",
      stoppable: false, runtime: null, liveness: "absent-proven",
    }) }),
    spawnFn: (_bin, _args, options) => {
      bootId = options.env.IMGGEN2_BOOT_ID;
      const env = { ...options.env, FIXTURE_APP: mode === "foreign-app" ? "other" : "imggen2",
        FIXTURE_BOOT: mode === "orphan-boot" ? "orphan" : "", FIXTURE_FRAGMENT: mode === "unterminated" ? "1" : "" };
      child = spawn(process.execPath, ["--input-type=module", "-e", FIXTURE], { ...options, env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
      listening = message(child, "listening");
      return child;
    },
  });
  const statuses = on(supervisor, "status", { signal: AbortSignal.timeout(4_000) });
  const running = (async () => {
    for await (const [snapshot] of statuses) if (snapshot.state === "running") return { snapshot };
  })().catch((error) => ({ error }));
  await supervisor.start(settings);
  await listening;
  const update = async (value) => {
    const updated = message(child, "updated");
    child.send(value);
    await updated;
  };
  const cleanup = async () => {
    await supervisor.stop();
    if (supervisor.logStream) await new Promise((resolve) => supervisor.logStream.end(resolve));
    supervisor.dispose();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return { supervisor, child, bootId, running, update, cleanup, url: `http://127.0.0.1:${port}` };
}

it("recognizes its healthy child without a startup line and rejects foreign health identities", async (t) => {
  for (const mode of ["silent", "unterminated", "foreign-app", "orphan-boot"]) {
    await t.test(mode, async () => {
      const h = await harness(mode);
      try {
        if (mode === "foreign-app" || mode === "orphan-boot") {
          await message(h.child, "health");
          await message(h.child, "health");
          assert.equal(h.supervisor.snapshot().state, "starting", "another server must not be owned as this child");
        }
        // The HTTP server is ready independently of the stdout readiness signal.
        if (mode === "foreign-app" || mode === "orphan-boot") await h.update({ app: "imggen2", bootId: h.bootId });
        const health = await fetch(`${h.url}/api/health`).then((response) => response.json());
        assert.equal(health.app, "imggen2");
        assert.equal(health.bootId, h.bootId);
        const result = await h.running;
        assert.equal(result.error, undefined, "healthy child remains starting without a complete stdout startup line");
        const { snapshot } = result;
        assert.equal(snapshot.url, h.url);
        assert.equal(snapshot.ownership, "bundled");
        assert.equal(snapshot.external, false);
      } finally {
        await h.cleanup();
      }
    });
  }
});
