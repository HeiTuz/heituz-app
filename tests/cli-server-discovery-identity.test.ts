import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findRunningServer } from "../bin/lib/client.ts";

const servers: Server[] = [];
after(() => { for (const server of servers) server.close(); });

async function healthServer(body: unknown): Promise<string> {
  const server = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

function advertise(url: string): void {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-advertise-"));
  const file = join(dir, "server.json");
  writeFileSync(file, JSON.stringify({ url }));
  process.env.IMGGEN2_ADVERTISE_FILE = file;
}

test("CLI discovery skips an advertised server that does not identify as HeiTuz", async () => {
  advertise(await healthServer({ ok: true, version: "3.26.2", pid: 4242 }));
  const found = await findRunningServer({ includeEnv: false });
  assert.ok(!found || found.health.app === "imggen2", "must never bind to an unidentified server");
  assert.notEqual(found?.health.pid, 4242);
});

test("CLI discovery binds to an advertised HeiTuz server", async () => {
  const url = await healthServer({ ok: true, app: "imggen2", version: "3.26.2", pid: 4343 });
  advertise(url);
  const found = await findRunningServer({ includeEnv: false });
  assert.equal(found?.base, url);
  assert.equal(found?.health.pid, 4343);
});
