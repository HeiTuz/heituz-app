// Render and detection harness shared by the reference parity scripts.
// Serves ui/dist (detector worker, models, wasm) plus the images it is given from a loopback server, drives headless
// Chromium (SwiftShader WebGL2), and exposes render and detect calls. Nothing leaves loopback: any other origin is aborted
// and listed in `external`, which the scripts assert empty. Needs `npm run ui:build` first.
//   IMGGEN2_CHROMIUM=<executable>  use this Chromium instead of the Playwright default (isolated.sh clears the environment,
//                                  so pass it as `scripts/isolated.sh env IMGGEN2_CHROMIUM=... node scripts/...`).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../../ui/node_modules/playwright/index.mjs";

const MIME = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".html": "text/html",
  ".task": "application/octet-stream", ".tflite": "application/octet-stream", ".png": "image/png", ".jpg": "image/jpeg",
};
/**
 * MediaPipe's wasm runtime posts usage statistics to this host every 30 seconds of detector use. The route below aborts the
 * request, so nothing leaves the machine; the attempt is only recorded. Any other non-loopback request fails the run.
 */
const KNOWN_ABORTED_HOSTS = new Set(["odml.pa.googleapis.com"]);
const PAGE_DRIVER = join(dirname(fileURLToPath(import.meta.url)), "page-driver.mjs");

/**
 * @param {{ sourcePath: string, kinds: string[], distDir?: string }} options `kinds` are the detector kinds run on the
 *   source image, which the renderer needs for its warp (face, pose, segmentation).
 */
export async function createHarness({ sourcePath, kinds, distDir = resolve("ui/dist") }) {
  const images = new Map();
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/__blank.html") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><title>parity</title>"); }
    if (path === "/__driver.js") { res.setHeader("content-type", "text/javascript"); return res.end(driver); }
    if (path.startsWith("/__img/")) {
      const image = images.get(decodeURIComponent(path.slice("/__img/".length)));
      if (!image) { res.statusCode = 404; return res.end(); }
      res.setHeader("content-type", MIME[extname(path)] ?? "application/octet-stream");
      return res.end(image);
    }
    try {
      const file = resolve(distDir, `.${path}`);
      if (!file.startsWith(distDir)) throw new Error("outside dist");
      res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
      res.end(await readFile(file));
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;

  const workerFile = (await readdir(join(distDir, "assets"))).find((name) => /^detect\.worker-.+\.js$/.test(name));
  assert.ok(workerFile, "run npm run ui:build first");
  const driver = (await build({
    stdin: { contents: `export * from ${JSON.stringify(PAGE_DRIVER)};`, resolveDir: process.cwd(), loader: "js" },
    bundle: true, format: "iife", globalName: "PAR", write: false,
  })).outputFiles[0].text;

  /** Registers bytes under a name and returns the same-origin URL the detector can fetch. */
  const addImage = (name, bytes) => { images.set(name, bytes); return `/__img/${encodeURIComponent(name)}`; };
  addImage("source" + extname(sourcePath), await readFile(sourcePath));

  const executablePath = process.env.IMGGEN2_CHROMIUM ?? undefined;
  const browser = await chromium.launch({ headless: true, executablePath, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const external = [];
  let page;
  try {
    page = await browser.newPage();
    page.on("pageerror", (error) => { throw error; });
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === base) return route.continue();
      external.push(route.request().url()); return route.abort();
    });
    await page.goto(`${base}/__blank.html`);
    await page.addScriptTag({ url: `${base}/__driver.js` });
    const info = await page.evaluate((args) => globalThis.PAR.boot(args), { workerFile, sourceUrl: `/__img/${encodeURIComponent("source" + extname(sourcePath))}`, kinds });
    return {
      info,
      external,
      /** PNG bytes of the source rendered with { faceValues?, body?, skin? } (see page-driver renderPng). */
      async renderPng(spec) {
        return Buffer.from(await page.evaluate((s) => globalThis.PAR.renderPng(s), spec), "base64");
      },
      /** The engine's backward map for a spec: { width, height, heightScale, data: Float32Array } or null when neutral. */
      async warpField(spec) {
        const out = await page.evaluate((s) => globalThis.PAR.warpField(s), spec);
        if (!out) return null;
        const bytes = Buffer.from(out.data, "base64");
        return { ...out, data: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) };
      },
      /** Same, then detects the rendered PNG. Returns { png: Buffer, detection }. */
      async renderAndDetect(spec, imageId, detectKinds) {
        const out = await page.evaluate((args) => globalThis.PAR.renderAndDetect(args.spec, args.options), { spec, options: { imageId, kinds: detectKinds } });
        return { png: Buffer.from(out.png, "base64"), detection: out.detection };
      },
      /** Detects image bytes (the reference export, the original, a re-encoded copy). The name picks the content type. */
      async detectBytes(name, bytes, detectKinds) {
        const source = addImage(name, bytes);
        try {
          return await page.evaluate((args) => globalThis.PAR.detect(args), { imageId: name, source, kinds: detectKinds });
        } finally {
          images.delete(name);
        }
      },
      /** Same as detectBytes but returns the whole result (see page-driver detectRaw), not the summary. */
      async detectRawBytes(name, bytes, detectKinds) {
        const source = addImage(name, bytes);
        try {
          return await page.evaluate((args) => globalThis.PAR.detectRaw(args), { imageId: name, source, kinds: detectKinds });
        } finally {
          images.delete(name);
        }
      },
      /** Read-only diagnostic probe of the source detection's segmentation planes (page-driver probeSegmentationRows). */
      async probeSegmentationRows(rows, cx) {
        return page.evaluate((args) => globalThis.PAR.probeSegmentationRows(args), { rows, cx });
      },
      /** Fails on any blocked request except the known MediaPipe statistics post; returns the blocked URLs for the report. */
      assertLoopbackOnly() {
        assert.deepEqual(external.filter((url) => !KNOWN_ABORTED_HOSTS.has(new URL(url).hostname)), [], "renderer must stay on loopback");
        return [...external];
      },
      async close() { await browser.close(); server.close(); },
    };
  } catch (error) {
    await browser.close();
    server.close();
    throw error;
  }
}
