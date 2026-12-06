import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../ui/node_modules/playwright/index.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:34617";
const out = resolve(process.argv[3] ?? "output/retouch-r11");
const sources = process.argv.slice(4);
if (!sources.length) throw new Error("source photos required");
await mkdir(out, { recursive: true });
const workerFile = (await readdir("ui/dist/assets")).find((name) => /^detect\.worker-.+\.js$/.test(name));
assert.ok(workerFile);
const code = (await build({ stdin: { contents: `
export {RetouchRenderer,STAGE_RAW} from './ui/src/lib/retouch/renderer';
export {DEFAULT_RECIPE,readRecipe} from './ui/src/lib/retouch/recipe';
export {normalizeFace} from './ui/src/lib/retouch/faceKeys';
export {matchingPose} from './ui/src/lib/retouch/face/context';
export {neckAvailable} from './ui/src/lib/retouch/face/availability';
export {buildFaceHandles} from './ui/src/lib/retouch/face/registry';
export {buildSkinBase,composeSkinPack} from './ui/src/lib/retouch/skinPack';
`, resolveDir: process.cwd(), loader: "ts" }, bundle: true, format: "iife", globalName: "R11", write: false })).outputFiles[0].text;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = { photos: [], pageErrors: [], externalRequests: [] };
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    report.externalRequests.push(route.request().url()); return route.abort();
  });
  await page.route("**/__r11-driver.js", (route) => route.fulfill({ contentType: "text/javascript", body: code }));
  await page.goto(base);
  await page.addScriptTag({ url: `${base}/__r11-driver.js` });
  for (const [photo, source] of sources.entries()) {
    const bytes = await readFile(source);
    const url = `${base}/__r11-source-${photo}.png`;
    await page.route(url, (route) => route.fulfill({ contentType: "image/png", body: bytes }));
    const detected = await page.evaluate(async ({ url, workerFile }) => {
      const worker = new globalThis.Worker(`/assets/${workerFile}`, { type: "module" });
      let id = 0;
      const send = (request) => new Promise((resolveReply, reject) => {
        const mine = ++id;
        const timeout = setTimeout(() => reject(new Error("detection timeout")), 60000);
        const receive = (event) => {
          if (event.data.id !== mine) return;
          clearTimeout(timeout); worker.removeEventListener("message", receive);
          if (event.data.type === "error") reject(new Error(JSON.stringify(event.data.error))); else resolveReply(event.data);
        };
        worker.addEventListener("message", receive); worker.postMessage({ ...request, id: mine });
      });
      try {
        await send({ type: "init", assetBase: "/retouch/", maxEdge: 2048, maxSourceBytes: 67108864 });
        const reply = await send({ type: "detect", imageId: url, source: url, kinds: ["face", "pose", "segmentation"] });
        globalThis.r11Detection = reply.result;
        const img = new globalThis.Image(); img.src = url; await img.decode(); globalThis.r11Image = img;
        const canvas = globalThis.document.createElement("canvas");
        Object.assign(canvas.style, { position: "fixed", inset: "0 auto auto 0", width: "640px", height: "640px", zIndex: "2147483647" });
        globalThis.document.body.append(canvas);
        globalThis.r11Renderer = globalThis.R11.RetouchRenderer.create(canvas);
        if (!globalThis.r11Renderer) throw new Error("WebGL2 renderer unavailable");
        globalThis.r11Renderer.setSource(img, img.naturalWidth, img.naturalHeight);
        const result = reply.result;
        return { faces: result.faces.length, poses: result.poses.length, size: result.original,
          neckReady: { neckLeft: globalThis.R11.neckAvailable("neckLeft", 0, result), neckRight: globalThis.R11.neckAvailable("neckRight", 0, result) } };
      } finally { worker.terminate(); }
    }, { url, workerFile });
    assert.ok(detected.faces > 0, "face detection required");
    const cases = [{ name: "neutral", values: {} }, ...["neckLeft", "neckRight", "doubleChin", "cheekPlump", "foreheadPlump", "smile", "faceHighlight", "headZoom"].map((key) => ({ name: key, values: { [key]: 100 } })),
      { name: "headSmall", values: { headZoom: -100 } }, { name: "combined", values: { neckLeft: -40, neckRight: -40, doubleChin: 60, cheekPlump: 50, foreheadPlump: 40, smile: 50, faceHighlight: 50, headZoom: -35 } }];
    const photoReport = { source, detected, cases: [] };
    for (const item of cases) {
      const result = await page.evaluate(({ values, name }) => {
        const api = globalThis.R11, renderer = globalThis.r11Renderer, detection = globalThis.r11Detection;
        const recipe = structuredClone(api.DEFAULT_RECIPE); recipe.face = api.normalizeFace({ values });
        renderer.setRecipe(recipe); renderer.setWarp(recipe, detection); renderer.setSkin(recipe.skin, null);
        const scale = Math.min(1, 1024 / Math.max(renderer.sourceWidth, renderer.sourceHeight));
        const width = Math.round(renderer.sourceWidth * scale), height = Math.round(renderer.sourceHeight * scale);
        const start = performance.now(); const buffer = renderer.readPixels(width, height, 0); const ms = performance.now() - start;
        if (name === "neutral") globalThis.r11Baseline = buffer.data.slice();
        const original = globalThis.r11Baseline, mask = detection.segmentation;
        const handles = api.buildFaceHandles(recipe.face, detection.faces[0], detection);
        let changed = 0, max = 0, backgroundMax = 0, backgroundCount = 0, backgroundSamples = 0, edgeChanged = 0, distantBackgroundMax = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const delta = Math.max(...[0, 1, 2].map((k) => Math.abs(buffer.data[i + k] - original[i + k])));
          changed += Number(delta > 1); max = Math.max(max, delta);
          if (delta > 1 && (x < 2 || y < 2 || x >= width - 2 || y >= height - 2)) edgeChanged++;
          const m = Math.min(mask.height - 1, Math.floor((y + 0.5) / height * mask.height)) * mask.width + Math.min(mask.width - 1, Math.floor((x + 0.5) / width * mask.width));
          if (mask.classes[0][m] > 0.85) {
            backgroundSamples++;
            backgroundMax = Math.max(backgroundMax, delta); backgroundCount += Number(delta > 2);
            const px = (x + 0.5) / width, py = (y + 0.5) / height;
            const near = handles.some((h) => Math.hypot((px - h.x) / (h.rx + 0.004), (py - h.y) / (h.ry + 0.004)) < 1);
            if (!near) distantBackgroundMax = Math.max(distantBackgroundMax, delta);
          }
        }
        const c = globalThis.document.createElement("canvas"); c.width = width; c.height = height;
        c.getContext("2d").putImageData(new globalThis.ImageData(new Uint8ClampedArray(buffer.data), width, height), 0, 0);
        return { name, values, width, height, changed, max, backgroundMax, backgroundCount, backgroundSamples, distantBackgroundMax, edgeChanged, ms, png: c.toDataURL("image/png").split(",")[1] };
      }, item);
      await writeFile(resolve(out, `${photo}-${item.name}.png`), Buffer.from(result.png, "base64"));
      const { png: _png, ...metrics } = result; photoReport.cases.push(metrics);
      assert.ok(metrics.backgroundSamples > 1000, "background coverage required");
      if (item.name !== "neutral" && (!item.name.startsWith("neck") || detected.neckReady[item.name])) assert.ok(metrics.changed > 0, `${item.name} had no effect`);
      assert.ok(metrics.distantBackgroundMax <= 1, `${item.name} moved background beyond its bounded transition`);
      if (["cheekPlump", "foreheadPlump", "smile", "faceHighlight"].includes(item.name)) assert.equal(metrics.backgroundCount, 0, `${item.name} moved background`);
      if (photo === 1) assert.equal(metrics.edgeChanged, 0, `${item.name} changed the frame edge away from the portrait`);
    }
    const data = await page.evaluate(() => {
      const d = globalThis.r11Detection;
      return { ...d, segmentation: { ...d.segmentation, classes: d.segmentation.classes.map((a) => Array.from(a)) } };
    });
    await writeFile(resolve(out, `${photo}-detection.json`), JSON.stringify(data));
    const roundtrip = await page.evaluate(() => {
      const api = globalThis.R11, recipe = structuredClone(api.DEFAULT_RECIPE);
      recipe.face = api.normalizeFace({ values: { neckLeft: -40, headZoom: 30, doubleChin: 60, cheekPlump: 70, foreheadPlump: 50, faceHighlight: 20, smile: 33 } });
      return JSON.stringify(api.readRecipe(JSON.parse(JSON.stringify(recipe)))) === JSON.stringify(recipe);
    });
    assert.equal(roundtrip, true);
    if (photo === sources.length - 1) {
      report.performance = await page.evaluate(() => {
        const api = globalThis.R11, renderer = globalThis.r11Renderer;
        const large = globalThis.document.createElement("canvas"); large.width = 4096; large.height = 4096;
        large.getContext("2d").drawImage(globalThis.r11Image, 0, 0, 4096, 4096);
        renderer.setSource(large, 4096, 4096);
        const detection = { ...globalThis.r11Detection, original: { width: 4096, height: 4096 } };
        const groups = [];
        for (const key of ["headZoom", "faceHighlight", "cheekPlump"]) {
          const times = [];
          for (let n = 0; n < 12; n++) {
            const recipe = structuredClone(api.DEFAULT_RECIPE); recipe.face = api.normalizeFace({ values: { [key]: 10 + n * 5 } });
            const t = performance.now(); renderer.setRecipe(recipe); renderer.setWarp(recipe, detection); renderer.setSkin(recipe.skin, null);
            renderer.drawPreview(1280, 1280);
            const gl = renderer.canvas.getContext("webgl2"); gl.finish();
            const error = gl.getError(); if (error !== gl.NO_ERROR) throw new Error(`preview GPU error ${key}: ${error}`);
            times.push(performance.now() - t);
          }
          const steady = times.slice(1).sort((a, b) => a - b);
          groups.push({ key, times, firstMs: times[0], steadyP95: steady[steady.length - 1] });
        }
        return { source: [4096, 4096], preview: [1280, 1280], groups };
      });
    }
    report.photos.push(photoReport);
    await writeFile(resolve(out, "gpu.json"), JSON.stringify(report, null, 2));
    await page.evaluate(() => { globalThis.r11Renderer.dispose(); globalThis.r11Renderer.canvas.remove(); });
    console.log(JSON.stringify(photoReport));
  }
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.externalRequests, []);
} finally { await browser.close(); }
