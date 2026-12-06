// The loopback + SwiftShader harness the Q1 boards render with (same shape as packRender.mjs's
// createRenderHarness, which stays untouched): an esbuild-bundled driver plus the packed detect worker in
// ui/dist, a loopback-only static server, and a headless-Chrome page whose non-loopback requests are recorded
// in external and aborted. Split out of qualityBoards.mjs for the 500-line budget.
import { readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../../ui/node_modules/playwright/index.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DRIVER = join(dirname(fileURLToPath(import.meta.url)), "renderDriver.mjs");
const KINDS = ["face", "pose", "segmentation"];
const MIME = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json",
  ".html": "text/html", ".task": "application/octet-stream", ".tflite": "application/octet-stream", ".png": "image/png", ".jpg": "image/jpeg" };

/** The loopback server: /__blank.html page shell, /__img/<name> harness-fed originals, everything else ui/dist. */
function loopbackServer(distDir, images) {
  return createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/__blank.html") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><title>quality-boards</title>"); }
    if (path.startsWith("/__img/")) {
      const image = images.get(decodeURIComponent(path.slice("/__img/".length)));
      if (!image) { res.statusCode = 404; return res.end(); }
      res.setHeader("content-type", MIME[extname(path)] ?? "application/octet-stream");
      return res.end(image);
    }
    try {
      const file = resolve(distDir, "." + path);
      if (!file.startsWith(distDir)) throw new Error("outside dist");
      res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
      res.end(await readFile(file));
    } catch { res.statusCode = 404; res.end(); }
  });
}

/** driverPath lets a lane bundle an extended driver (renderDriverAuto4.mjs) without touching the default. */
export async function createHarness({ driverPath = DRIVER } = {}) {
  const images = new Map();
  const distDir = resolve(ROOT, "ui/dist");
  const workerFile = (await readdir(join(distDir, "assets"))).find((name) => /^detect\.worker-.+\.js$/.test(name));
  if (!workerFile) throw new Error("run npm run ui:build first: no detect.worker bundle in ui/dist");
  const driver = (await build({
    stdin: { contents: "export * from " + JSON.stringify(driverPath) + ";", resolveDir: ROOT, loader: "js" },
    bundle: true, format: "iife", globalName: "PAR", write: false,
  })).outputFiles[0].text;
  const external = [];
  const server = loopbackServer(distDir, images);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.IMGGEN2_CHROMIUM ?? undefined,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => { throw error; });
  page.on("request", (request) => { if (new URL(request.url()).origin !== base) external.push(request.url()); });
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto(base + "/__blank.html");
  await page.addScriptTag({ content: driver });
  return {
    external,
    async boot(sourcePath, name) {
      images.set(name, readFileSync(sourcePath));
      return page.evaluate((args) => globalThis.PAR.boot(args), { workerFile, sourceUrl: "/__img/" + encodeURIComponent(name), kinds: KINDS });
    },
    call: (method, payload) => page.evaluate((args) => globalThis.PAR[args.method](args.payload), { method, payload }),
    listMethods: () => page.evaluate(() => Object.keys(globalThis.PAR ?? {})),
    close: async () => { await browser.close(); server.close(); },
  };
}
