import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { mock, test } from "node:test";
import sharp from "sharp";
import type { RuntimeContext } from "../lib/runtimeContext.ts";

const bake = {
  schema: "imggen2.retouch-bake.v1", pixels: "baked",
  detector: { backend: "ig194", version: "ig194-v4-mixside-tile2-v1", topology: "ig194-v1" },
};

test("Apply PNG API persists detector provenance through sidecar and history without replaying a recipe", async () => {
  const root = await mkdtemp(join(tmpdir(), "retouch-sidecar-"));
  const stub = mock.module(new URL("../lib/historyIndex.ts", import.meta.url).href, { namedExports: { invalidateHistoryIndex() {} } });
  const devStub = mock.module(new URL("../ui/src/lib/devMode.ts", import.meta.url).href, {
    namedExports: { IS_DEV_UI: false, ENABLE_NODE_MODE: true, ENABLE_AGENT_MODE: true },
  });
  const uiStoreStub = mock.module(new URL("../ui/src/store/useAppStore.ts", import.meta.url).href, {
    namedExports: { useAppStore: Object.assign(() => undefined, { getState: () => ({}) }) },
  });
  let failSidecar = false;
  const fileStub = mock.module("fs/promises", { namedExports: { ...fs, async writeFile(path: string, data: string | Buffer) {
    if (failSidecar && path.endsWith(".json")) throw Object.assign(new Error("fixture sidecar write failure"), { code: "EIO" });
    return fs.writeFile(path, data);
  } } });
  const express = (await import("express")).default;
  const { registerCanvasVersionRoutes } = await import("../routes/canvasVersions.ts");
  const { listHistoryRows } = await import("../lib/historyList.ts");
  const app = express();
  registerCanvasVersionRoutes(app, { config: {
    storage: { generatedDir: root }, limits: { canvasVersionMaxBytes: 1024 * 1024 },
  }, packageVersion: "fixture" } as RuntimeContext);
  const server = createServer(app);
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/canvas-versions?sourceFilename=original.png`;
  const pixels = Buffer.from([70, 90, 110, 255]);
  const png = await sharp(pixels, { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
  const post = (value?: unknown) => fetch(url, { method: "POST", headers: {
    "Content-Type": "image/png", ...(value === undefined ? {} : { "X-Imggen2-Retouch-Bake": encodeURIComponent(JSON.stringify(value)) }),
  }, body: new Uint8Array(png) });
  try {
    const response = await post(bake);
    assert.equal(response.status, 201);
    const { item } = await response.json();
    assert.deepEqual(item.retouchBake, bake);
    const sidecar = JSON.parse(await readFile(join(root, `${item.filename}.json`), "utf8"));
    assert.deepEqual(sidecar.retouchBake, bake);
    assert.equal("recipe" in sidecar.retouchBake, false);
    assert.deepEqual(await sharp(join(root, item.filename)).ensureAlpha().raw().toBuffer(), pixels);
    const rows = await listHistoryRows(root);
    const row = rows.find((row) => row.filename === item.filename);
    assert.ok(row);
    assert.deepEqual(row.retouchBake, bake);
    const { mapHistoryItem } = await import("../ui/src/store/storeHelpers.ts");
    assert.deepEqual(mapHistoryItem({ filename: row.filename, url: row.url, createdAt: row.createdAt,
      prompt: row.prompt, quality: row.quality, size: row.size, format: row.format, provider: row.provider,
      usage: row.usage, webSearchCalls: row.webSearchCalls, retouchBake: row.retouchBake }).retouchBake, bake,
    "gallery mapping preserves the saved detector for photo edit");
    const { readEmbeddedImageMetadataFromFile } = await import("../lib/imageMetadataStore.ts");
    assert.deepEqual((await readEmbeddedImageMetadataFromFile(join(root, item.filename))).metadata?.retouchBake, bake);
    const evidence = join(process.cwd(), "output/sidecar-detector-20261025");
    await fs.mkdir(evidence, { recursive: true });
    await fs.copyFile(join(root, item.filename), join(evidence, "fixture-apply.png"));
    await fs.copyFile(join(root, `${item.filename}.json`), join(evidence, "fixture-apply.png.json"));
    const store = await import("../lib/canvasVersionStore.ts");
    const ctx = { config: { storage: { generatedDir: root } }, packageVersion: "fixture" } as RuntimeContext;
    const annotated = await store.createCanvasVersion(ctx, { sourceFilename: item.filename, buffer: png });
    assert.deepEqual(annotated.retouchBake, bake, "an annotation save inherits the detector of its baked source");
    await store.updateCanvasVersion(ctx, annotated.filename, { sourceFilename: item.filename, buffer: png });
    await store.recordCanvasAnnotationBake(ctx, annotated.filename, { paths: [], boxes: [], memos: [] }, false);
    assert.deepEqual((await store.revertCanvasAnnotations(ctx, annotated.filename)).item.retouchBake, bake);
    const legacy = await post();
    assert.equal(legacy.status, 201);
    assert.equal((await legacy.json()).item.retouchBake, undefined);
    const unknown = { ...bake, detector: { ...bake.detector, version: "future-v99" } };
    assert.deepEqual((await (await post(unknown)).json()).item.retouchBake, unknown, "roundtrip never silently normalizes a future model to v2");
    const invalid = await post({ ...bake, detector: { ...bake.detector, version: "/private/model" } });
    assert.equal(invalid.status, 400);
    const nativeFetch = globalThis.fetch;
    const fetchStub = mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
      nativeFetch(typeof input === "string" && input.startsWith("/api/") ? new URL(input, url) : input, init));
    try {
      const client = await import("../ui/src/lib/api-canvas.ts");
      const { parseRetouchBake } = await import("../shared/retouchBake.ts");
      const saved = await client.createCanvasVersion({ sourceFilename: "source.png", image: new Blob([new Uint8Array(png)]), retouchBake: parseRetouchBake(bake) });
      assert.deepEqual(saved.item.retouchBake, bake);
      failSidecar = true;
      await assert.rejects(client.createCanvasVersion({ sourceFilename: "source.png", image: new Blob([new Uint8Array(png)]), retouchBake: parseRetouchBake(bake) }), /fixture sidecar write failure/);
    } finally { fetchStub.mock.restore(); }
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
    stub.restore();
    devStub.restore();
    uiStoreStub.restore();
    fileStub.restore();
  }
});
