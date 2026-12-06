import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/**
 * The real detection worker (the built detect.worker chunk) inside Chrome: decode, same-origin rule, size limit, dispose.
 * Models are not loaded: every request asks for no kinds, so the worker decodes, reports the sizes and stops.
 * Needs the built UI and an isolated server:
 *   IMGGEN2_NO_OAUTH_PROXY=1 IMGGEN2_DISABLE_UPDATE_CHECK=1 IMGGEN2_STRICT_PORT=1 IMGGEN2_PORT=34490 IMGGEN2_CONFIG_DIR=<tmp> node server.js
 *   IMGGEN2_ALLOW_NETWORK=1 scripts/isolated.sh bash -c 'cd ui && npx playwright test -c playwright.retouch.config.ts'
 */
const WORKER_FILE = readdirSync(fileURLToPath(new URL("../dist/assets", import.meta.url))).find((name) => /^detect\.worker-.*\.js$/.test(name));

interface Reply { type: string; result?: { original: Size; input: Size }; error?: { kind: string; message: string } }
type Size = { width: number; height: number };

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === "http://127.0.0.1:34490" ? route.continue() : route.abort()));
  await page.goto("/");
  expect(WORKER_FILE).toBeTruthy();
});

/**
 * The real worker is started through a thin wrapper (served by the test at /assets/spy.worker.js) that records every
 * createImageBitmap call before importing the built worker, so the tests can tell a decode-time reduction from a full decode.
 */
const SPY = (file: string) => `const calls = [];
const original = self.createImageBitmap.bind(self);
self.createImageBitmap = (source, options) => { calls.push(options ? { ...options } : null); return original(source, options); };
self.addEventListener("message", (event) => { if (event.data && event.data.type === "calls") postMessage({ id: -1, calls }); });
await import("/assets/${file}");
postMessage({ id: -1, ready: true });`;

let lastCalls: Array<Record<string, unknown> | null> = [];

test.beforeEach(async ({ page }) => {
  await page.route("**/assets/spy.worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: SPY(WORKER_FILE!) }));
});

/** Starts the real worker, runs `code` with a `send(request)` that resolves with the worker's reply, then ends the worker. */
async function inWorker<T>(page: Page, maxSourceBytes: number, code: string): Promise<T> {
  const done = await page.evaluate<{ value: T; calls: Array<Record<string, unknown> | null> }>(`(async () => {
    const worker = new Worker("/assets/spy.worker.js", { type: "module" });
    await new Promise((resolve) => {
      const onReady = (event) => { if (event.data.ready) { worker.removeEventListener("message", onReady); resolve(); } };
      worker.addEventListener("message", onReady);
    });
    let id = 0;
    const send = (request) =>
      new Promise((resolve) => {
        const mine = ++id;
        const onMessage = (event) => { if (event.data.id === mine) { worker.removeEventListener("message", onMessage); resolve(event.data); } };
        worker.addEventListener("message", onMessage);
        worker.postMessage({ ...request, id: mine });
      });
    await send({ type: "init", assetBase: "/retouch/", maxEdge: 2048, maxSourceBytes: ${JSON.stringify(maxSourceBytes)} });
    try {
      const value = await (${code})(send);
      const calls = await new Promise((resolve) => {
        worker.addEventListener("message", (event) => { if (event.data.calls) resolve(event.data.calls); });
        worker.postMessage({ type: "calls", id: -1 });
      });
      return { value, calls };
    } finally {
      worker.terminate();
    }
  })()`);
  lastCalls = done.calls;
  return done.value;
}

const MAKE_BLOB = `async (type, width, height) => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#c33"; context.fillRect(0, 0, width, height);
  context.fillStyle = "#39c"; context.fillRect(0, 0, width / 2, height / 2);
  return canvas.convertToBlob({ type });
}`;

const DETECT = (source: string) => `async (send) => {
  const make = ${MAKE_BLOB};
  const source = ${source};
  const reply = await send({ type: "detect", imageId: "x", source: await source(make), kinds: [] });
  return reply;
}`;

test("a large PNG and WebP are decoded to the small size and report the real original size", async ({ page }) => {
  for (const type of ["image/png", "image/webp"]) {
    const reply = await inWorker<Reply>(page, 64 << 20, DETECT(`async (make) => make("${type}", 4000, 3000)`));
    expect(reply.type, JSON.stringify(reply)).toBe("result");
    expect(reply.result!.original).toEqual({ width: 4000, height: 3000 });
    expect(reply.result!.input).toEqual({ width: 2048, height: 1536 });
    expect(lastCalls, type).toEqual([{ resizeWidth: 2048, resizeHeight: 1536, resizeQuality: "high" }]);
  }
});

test("a JPEG rotated by EXIF reports the rotated size, the same one the browser decodes", async ({ page }) => {
  const source = `async (make) => {
    const jpeg = new Uint8Array(await (await make("image/jpeg", 3000, 2000)).arrayBuffer());
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const length = exif.length + 2;
    const segment = [0xff, 0xe1, length >> 8, length & 0xff, ...exif];
    const withExif = new Uint8Array([0xff, 0xd8, ...segment, ...jpeg.subarray(2)]);
    return new Blob([withExif], { type: "image/jpeg" });
  }`;
  const reply = await inWorker<Reply>(page, 64 << 20, DETECT(source));
  expect(reply.type, JSON.stringify(reply)).toBe("result");
  const decoded = await page.evaluate(async () => {
    const make = async () => {
      const canvas = new OffscreenCanvas(3000, 2000);
      canvas.getContext("2d")!.fillRect(0, 0, 3000, 2000);
      return canvas.convertToBlob({ type: "image/jpeg" });
    };
    const jpeg = new Uint8Array(await (await make()).arrayBuffer());
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, ...jpeg.subarray(2)])], { type: "image/jpeg" });
    const bitmap = await createImageBitmap(blob);
    return { width: bitmap.width, height: bitmap.height };
  });
  expect(decoded).toEqual({ width: 2000, height: 3000 });
  expect(reply.result!.original).toEqual(decoded);
  expect(reply.result!.input).toEqual({ width: 1365, height: 2048 });
  expect(lastCalls).toEqual([{ resizeWidth: 1365, resizeHeight: 2048, resizeQuality: "high" }]);
});

test("an image whose header the parser cannot read still decodes through the fallback path", async ({ page }) => {
  const bmp = `async () => {
    const width = 2400, height = 1200, row = width * 3, size = 54 + row * height;
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    bytes.set([0x42, 0x4d]); view.setUint32(2, size, true); view.setUint32(10, 54, true); view.setUint32(14, 40, true);
    view.setInt32(18, width, true); view.setInt32(22, height, true); view.setUint16(26, 1, true); view.setUint16(28, 24, true);
    return new Blob([bytes], { type: "image/bmp" });
  }`;
  const reply = await inWorker<Reply>(page, 64 << 20, DETECT(bmp));
  expect(reply.type, JSON.stringify(reply)).toBe("result");
  expect(reply.result!.original).toEqual({ width: 2400, height: 1200 });
  expect(reply.result!.input).toEqual({ width: 2048, height: 1024 });
  expect(lastCalls).toEqual([null, { resizeWidth: 2048, resizeHeight: 1024, resizeQuality: "high" }]);
});

test("a cross-origin URL is refused and same-origin and data: URLs are read", async ({ page }) => {
  const ask = (url: string) => DETECT(`async () => ${JSON.stringify(url)}`);
  const refused = await inWorker<Reply>(page, 64 << 20, ask("http://127.0.0.1:34491/a.png"));
  expect(refused.error?.kind).toBe("decode");
  expect(refused.error?.message).toMatch(/same origin/);
  const data = await inWorker<Reply>(page, 64 << 20, DETECT(`async (make) => { const blob = await make("image/png", 64, 48); const bytes = new Uint8Array(await blob.arrayBuffer()); let text = ""; for (const b of bytes) text += String.fromCharCode(b); return "data:image/png;base64," + btoa(text); }`));
  expect(data.result?.original).toEqual({ width: 64, height: 48 });
  expect(lastCalls).toEqual([null]);
  const same = await inWorker<Reply>(page, 64 << 20, DETECT(`async (make) => URL.createObjectURL(await make("image/png", 64, 48))`));
  expect(same.result?.original, JSON.stringify(same)).toEqual({ width: 64, height: 48 });
});

test("a source over the byte limit is refused whether it is a blob or a URL", async ({ page }) => {
  const blob = await inWorker<Reply>(page, 2000, DETECT(`async (make) => make("image/png", 800, 600)`));
  expect(blob.error?.kind).toBe("decode");
  expect(blob.error?.message).toMatch(/limit/);
  expect(lastCalls).toEqual([]);
  const url = await inWorker<Reply>(page, 2000, DETECT(`async (make) => URL.createObjectURL(await make("image/png", 800, 600))`));
  expect(url.error?.kind).toBe("decode");
  expect(url.error?.message).toMatch(/limit/);
});

test("dispose is acknowledged and the worker keeps answering afterwards", async ({ page }) => {
  const replies = await inWorker<Reply[]>(page, 64 << 20, `async (send) => [await send({ type: "dispose" }), await send({ type: "dispose" })]`);
  expect(replies.map((r) => r.type)).toEqual(["ok", "ok"]);
});
