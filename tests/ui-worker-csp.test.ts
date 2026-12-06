import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { config } from "../config.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { buildApp } from "../server.js";

function listen(server): Promise<string> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

// A dedicated worker follows the CSP sent with its own script, not the page's. MediaPipe's wasm runtime in the retouch
// detection worker posts usage statistics to odml.pa.googleapis.com and has no switch to turn that off.
test("worker scripts may only connect to their own origin; other assets get no policy", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "imggen2-worker-csp-"));
  await mkdir(join(rootDir, "ui", "dist", "assets"), { recursive: true });
  await writeFile(join(rootDir, "ui", "dist", "assets", "detect.worker-AbC123.js"), "export {};");
  await writeFile(join(rootDir, "ui", "dist", "assets", "index-AbC123.js"), "export {};");
  const server = createServer(buildApp(createTestRuntimeContext({ rootDir, config })));
  const base = await listen(server);
  try {
    const worker = await fetch(`${base}/assets/detect.worker-AbC123.js`);
    assert.equal(worker.status, 200);
    assert.equal(worker.headers.get("content-security-policy"), "connect-src 'self' data: blob:");
    assert.match(worker.headers.get("cache-control")!, /immutable/);

    const app = await fetch(`${base}/assets/index-AbC123.js`);
    assert.equal(app.status, 200);
    assert.equal(app.headers.get("content-security-policy"), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
