import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { RuntimeContext } from "../lib/runtimeContext.ts";

// A 4096x4096 PNG encoded by the browser can pass the 50mb general body limit, so the canvas
// version upload reads its own limit (limits.canvasVersionMaxBytes) instead of server.bodyLimit.
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const MIB = 1024 * 1024;

function pngBody(bytes: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(bytes);
  body.set(PNG_SIGNATURE);
  return body;
}

test("canvas version upload honours its own size limit, not the general body limit", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "imggen2-canvas-limit-"));
  const handles = [
    mock.module(new URL("../lib/historyIndex.ts", import.meta.url).href, {
      namedExports: { invalidateHistoryIndex() {} },
    }),
    mock.module(new URL("../lib/imageMetadataStore.ts", import.meta.url).href, {
      namedExports: { embedImageMetadataLossless: async (buffer: Buffer) => ({ buffer, embedded: true }) },
    }),
  ];
  let server: Server | undefined;
  try {
    const express = (await import("express")).default;
    const { registerCanvasVersionRoutes } = await import("../routes/canvasVersions.ts");
    const ctx = {
      config: {
        server: { bodyLimit: "1mb" },
        limits: { canvasVersionMaxBytes: 3 * MIB },
        storage: { generatedDir: join(root, "generated") },
      },
      packageVersion: "fixture",
    } as unknown as RuntimeContext;
    const app = express();
    registerCanvasVersionRoutes(app, ctx);
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/canvas-versions?sourceFilename=source.png`;
    const post = (body: Uint8Array<ArrayBuffer>) => fetch(url, { method: "POST", headers: { "Content-Type": "image/png" }, body });

    const accepted = await post(pngBody(2 * MIB));
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json() as { item: { canvasVersion: boolean } }).item.canvasVersion, true);

    const rejected = await post(pngBody(4 * MIB));
    assert.equal(rejected.status, 413);
  } finally {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    for (const handle of handles.reverse()) handle.restore();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
