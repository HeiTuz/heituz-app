/**
 * `heituz grok logout` follows a running server's config folder. The desktop app can run the server with a custom folder,
 * so the session that matters is the server's, not this shell's. A loopback stand-in answers as HeiTuz and records the call.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function runCLI(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args], { env: { ...process.env, NO_COLOR: "1", ...env } });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}

async function fakeServer(removed: boolean) {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/health") { res.end(JSON.stringify({ ok: true, app: "imggen2", pid: process.pid, version: "test" })); return; }
    calls.push(`${req.method} ${req.url}`);
    res.end(JSON.stringify({ provider: "grok", removed, connected: false }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, calls, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("heituz grok logout", () => {
  for (const removed of [true, false]) {
    it(`asks the running server to remove its session and says so (server removed: ${removed})`, async () => {
      const root = await mkdtemp(join(tmpdir(), "imggen2-grok-logout-"));
      const server = await fakeServer(removed);
      try {
        // This shell's own config folder holds a session too; only the server's folder is the one logout must clear.
        const local = join(root, "grok-auth.json");
        await writeFile(local, JSON.stringify({ accessToken: "shell-folder-token" }));
        const advertise = join(root, "advertise.json");
        await writeFile(advertise, JSON.stringify({ url: server.url }));
        const result = await runCLI(["grok", "logout"], { HOME: root, USERPROFILE: root, IMGGEN2_CONFIG_DIR: root, IMGGEN2_ADVERTISE_FILE: advertise, IMGGEN2_NO_DEFAULT_SERVER: "1" });
        assert.equal(result.code, 0);
        assert.deepEqual(server.calls, ["POST /api/auth/disconnect"]);
        assert.ok(result.stdout.includes(server.url), "the output names the server that was asked");
        assert.match(result.stdout, removed ? /Removed the stored Grok OAuth session from the running HeiTuz server/ : /had no stored Grok session; nothing was removed/);
        assert.equal(existsSync(local), true, "the shell's folder is not what a running server serves");
      } finally {
        await server.close();
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });
  }
});
