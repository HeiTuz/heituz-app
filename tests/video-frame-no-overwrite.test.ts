import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("video frame never replaces a different file at --out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-frame-out-"));
  const server = createServer((req, res) => {
    if (req.url === "/api/health") { res.setHeader("Content-Type", "application/json"); res.end('{"app":"imggen2","version":"fixture"}'); return; }
    res.setHeader("Content-Type", "image/png");
    res.end(Buffer.from("new-frame"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const cli = async (out: string) => {
    try {
      await run(process.execPath, ["--import", "tsx", "bin/imggen2.ts", "video", "frame", "--last", "--out", out, "--", "clip-not-on-disk.mp4"],
        { cwd: process.cwd(), env: { ...process.env, IMGGEN2_SERVER: url, IMGGEN2_NO_DEFAULT_SERVER: "1", NO_COLOR: "1" } });
      return 0;
    } catch (error) { return (error as { code?: number }).code ?? 1; }
  };
  try {
    const target = join(dir, "keep.txt");
    writeFileSync(target, "precious");
    assert.equal(await cli(target), 6);
    assert.equal(readFileSync(target, "utf8"), "precious");
    const fresh = join(dir, "frame.png");
    assert.equal(await cli(fresh), 0);
    assert.equal(readFileSync(fresh, "utf8"), "new-frame");
    assert.equal(await cli(fresh), 0, "identical bytes are what was asked for");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
