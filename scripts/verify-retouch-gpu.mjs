import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../ui/node_modules/playwright/index.mjs";

const out = resolve(process.argv[2] ?? "output/retouch-r8-gpu");
await mkdir(out, { recursive: true });
const baseline = execFileSync("git", ["show", "HEAD:ui/src/lib/retouch/shaders.ts"], { encoding: "utf8" });
const exports = `export {RetouchRenderer} from './ui/src/lib/retouch/renderer';
export {DEFAULT_RECIPE,readRecipe} from './ui/src/lib/retouch/recipe';
export {referencePixel} from './ui/src/lib/retouch/lutBake';
export {createLocalAdjustment} from './ui/src/lib/retouch/localRecipe';
export {encodeFilter} from './ui/src/lib/retouch/filterRecipe';`;
const compile = async (name, original) => (await build({
  stdin: { contents: exports, resolveDir: process.cwd(), loader: "ts" }, bundle: true, format: "iife", globalName: name, write: false,
  plugins: original ? [{ name: "baseline", setup(b) {
    b.onLoad({ filter: /retouch\/shaders\.ts$/ }, (args) => ({ contents: baseline, loader: "ts", resolveDir: resolve(args.path, "..") }));
  } }] : [],
})).outputFiles[0].text;
const [currentCode, originalCode] = await Promise.all([compile("Current", false), compile("Original", true)]);
const server = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end('<!doctype html><title>보정 GPU 검증</title><body>보정 GPU 검증</body>'); });
await new Promise((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
const port = server.address().port;
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => new URL(route.request().url()).origin === `http://127.0.0.1:${port}` ? route.continue() : route.abort());
  await page.goto(`http://127.0.0.1:${port}`);
  await page.addScriptTag({ content: originalCode });
  await page.addScriptTag({ content: currentCode });
  const report = await page.evaluate(() => {
    const C = globalThis.Current, O = globalThis.Original;
    const document = globalThis.document;
    const source = document.createElement("canvas"); source.width = 64; source.height = 64;
    const context = source.getContext("2d");
    const pixels = context.createImageData(64, 64);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = (i * 17 + 23) % 256;
      pixels.data[i + 1] = (Math.floor(i / 256) * 31 + 67) % 256;
      pixels.data[i + 2] = (i * 7 + Math.floor(i / 512) * 13) % 256;
      pixels.data[i + 3] = i % 20 === 0 ? 127 : 255;
    }
    context.putImageData(pixels, 0, 0);
    const fresh = () => structuredClone(C.DEFAULT_RECIPE);
    const newRenderer = (api) => {
      const canvas = document.createElement("canvas");
      const renderer = api.RetouchRenderer.create(canvas);
      if (!renderer) throw new Error("GPU renderer unavailable");
      renderer.setSource(source, 64, 64);
      return renderer;
    };
    const current = newRenderer(C), original = newRenderer(O);
    const render = (renderer, recipe) => { renderer.setRecipe(recipe); return renderer.renderFull().data; };
    const diff = (a, b) => { let max = 0, changed = 0; for (let i = 0; i < a.length; i++) { max = Math.max(max, Math.abs(a[i] - b[i])); if (a[i] !== b[i]) changed++; } return { max, changed }; };
    const check = (condition, description) => { if (!condition) throw new Error(description); };
    const neutral = [];
    for (let n = 0; n < 4; n++) {
      const recipe = fresh();
      if (n > 0) recipe.color = { temperature: n * 11, tint: -n * 7, exposure: n * 0.17, contrast: n * 12, brightness: n * -4, saturation: n * 9 };
      if (n > 1) recipe.levels.rgb = { inBlack: 0.06, gamma: 1.2, inWhite: 0.93, outBlack: 0.03, outWhite: 0.95 };
      if (n > 2) recipe.curves.luma = [{ x: 0, y: 0.02 }, { x: 0.4, y: 0.5 }, { x: 1, y: 0.98 }];
      const delta = diff(render(current, recipe), render(original, recipe));
      neutral.push(delta); check(delta.max === 0, `neutral regression ${n}: ${JSON.stringify(delta)}`);
    }
    const base = render(current, fresh());
    const grade = fresh(); grade.grade.hsl.red.hue = 70; grade.grade.grading.shadows.sat = 25; grade.grade.grading.shadows.hue = 220;
    const graded = render(current, grade);
    check(diff(base, graded).changed > 100, "grade did not change pixels");
    for (let i = 3; i < base.length; i += 4) check(base[i] === graded[i], "alpha changed");
    let referenceError = 0;
    for (let i = 0; i < base.length; i += 4) {
      if (pixels.data[i + 3] !== 255) continue;
      const ref = C.referencePixel([pixels.data[i] / 255, pixels.data[i + 1] / 255, pixels.data[i + 2] / 255], grade);
      for (let k = 0; k < 3; k++) referenceError = Math.max(referenceError, Math.abs(graded[i + k] - Math.round(ref[k] * 255)));
    }
    check(referenceError <= 4, `grade reference error ${referenceError}`);
    const bytes = new Uint8Array(64 ** 3 * 4);
    for (let b = 0; b < 64; b++) for (let g = 0; g < 64; g++) for (let r = 0; r < 64; r++) {
      const i = ((b * 64 + g) * 64 + r) * 4;
      bytes[i] = Math.round(b / 63 * 255); bytes[i + 1] = Math.round(r / 63 * 255); bytes[i + 2] = Math.round(g / 63 * 255); bytes[i + 3] = 255;
    }
    const filtered = fresh(); filtered.filter = { id: "synthetic-axis", strength: 100, rgba: C.encodeFilter(bytes) };
    const filterPixels = render(current, filtered);
    let filterError = 0;
    for (let i = 0; i < base.length; i += 4) {
      filterError = Math.max(filterError, Math.abs(filterPixels[i] - base[i + 2]), Math.abs(filterPixels[i + 1] - base[i]), Math.abs(filterPixels[i + 2] - base[i + 1]));
    }
    check(filterError <= 1, `filter axis mismatch ${filterError}`);
    filtered.filter.strength = 0;
    check(diff(render(current, filtered), base).max === 0, "zero strength filter mismatch");
    filtered.filter.strength = 50;
    const half = render(current, filtered);
    let halfError = 0;
    for (let i = 0; i < base.length; i++) halfError = Math.max(halfError, Math.abs(half[i] - Math.round((base[i] + filterPixels[i]) / 2)));
    check(halfError <= 1, `half filter mismatch ${halfError}`);
    const restored = C.readRecipe(JSON.parse(JSON.stringify(filtered))).filter;
    check(restored.id === filtered.filter.id && restored.strength === filtered.filter.strength && restored.rgba === filtered.filter.rgba, "filter roundtrip");
    context.fillStyle = "rgb(70,70,70)"; context.fillRect(0, 0, 64, 64); current.setSource(source, 64, 64);
    const local = C.createLocalAdjustment("radial", "one"); local.effects.exposure = 1; local.mask.feather = 50;
    const localRecipe = { ...fresh(), locals: [local] };
    const localPixels = render(current, localRecipe);
    check(localPixels[0] === 70, `local outside changed ${localPixels[0]}`);
    check(localPixels[(32 * 64 + 32) * 4] > 90, "local center did not brighten");
    const off = structuredClone(localRecipe); off.locals[0].strength = 0;
    check(render(current, off)[(32 * 64 + 32) * 4] === 70, "zero local strength mismatch");
    const second = C.createLocalAdjustment("radial", "two"); second.effects.brightness = -60;
    const forward = render(current, { ...fresh(), locals: [local, second] });
    const reverse = render(current, { ...fresh(), locals: [second, local] });
    check(diff(forward, reverse).changed > 0, "local order ignored");
    const large = document.createElement("canvas"); large.width = 4096; large.height = 4096;
    const largeCtx = large.getContext("2d"); largeCtx.fillStyle = "rgb(160,110,80)"; largeCtx.fillRect(0, 0, 4096, 4096);
    current.setSource(large, 4096, 4096);
    const frames = [];
    for (let n = 0; n < 20; n++) {
      const recipe = fresh(); recipe.grade.hsl.orange.hue = n * 4;
      const start = performance.now(); current.setRecipe(recipe); current.drawPreview(1280, 1280); current.canvas.getContext("webgl2").finish(); frames.push(performance.now() - start);
    }
    const sorted = [...frames].sort((a, b) => a - b);
    const localFrames = [];
    for (let n = 0; n < 10; n++) {
      const mask = C.createLocalAdjustment("radial", "drag"); mask.mask.center.x = 0.4 + n * 0.01; mask.mask.feather = 50; mask.effects.exposure = 0.7;
      const start = performance.now(); current.setRecipe({ ...fresh(), locals: [mask] }); current.drawPreview(1280, 1280); current.canvas.getContext("webgl2").finish(); localFrames.push(performance.now() - start);
    }
    const localSorted = [...localFrames].sort((a, b) => a - b);
    current.dispose(); original.dispose();
    return { neutral, referenceError, filterError, halfError, localCenter: localPixels[(32 * 64 + 32) * 4], localOutside: localPixels[0], localOrderChanged: diff(forward, reverse).changed,
      performance: { source: [4096, 4096], preview: [1280, 1280], frames, p50: sorted[10], p95: sorted[18], localFrames, localP95: localSorted[9] }, checksPassed: true };
  });
  assert.deepEqual(errors, []);
  await writeFile(resolve(out, "gpu.json"), JSON.stringify({ ...report, pageErrors: errors }, null, 2));
  console.log(JSON.stringify(report));
} finally { await browser.close(); await new Promise((done) => server.close(done)); }
