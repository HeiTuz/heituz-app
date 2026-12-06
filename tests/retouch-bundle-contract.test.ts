import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = process.cwd();
const retouchDir = join(root, "ui/src/lib/retouch");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const sources = readdirSync(retouchDir).filter((name) => name.endsWith(".ts"));

test("only the worker-side backend imports @mediapipe/tasks-vision", () => {
  const importers = sources.filter((name) => /from ["']@mediapipe\/tasks-vision["']/.test(readFileSync(join(retouchDir, name), "utf8")));
  assert.deepEqual(importers, ["mediapipeBackend.ts"]);
  const outside = readdirSync(join(root, "ui/src"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(ts|tsx)$/.test(path) && !path.startsWith("lib/retouch/"))
    .filter((path) => /@mediapipe\/tasks-vision/.test(read(join("ui/src", path))));
  assert.deepEqual(outside, [], "no other renderer module may pull the library into the main bundle");
});

test("page-side modules reach the worker only through the new URL() worker form", () => {
  const pageSide = sources.filter((name) => !["detect.worker.ts", "mediapipeBackend.ts", "decodeInWorker.ts"].includes(name));
  for (const name of pageSide) {
    const source = readFileSync(join(retouchDir, name), "utf8");
    assert.doesNotMatch(source, /from ["']\.\/(mediapipeBackend|detect\.worker|decodeInWorker)["']/, `${name} must not import worker-side code`);
  }
  assert.match(read("ui/src/lib/retouch/retouchDetector.ts"), /new Worker\(new URL\("\.\/detect\.worker\.ts", import\.meta\.url\), \{ type: "module" \}\)/);
});

test("the worker is built as an ES module because the bundled wasm runtime is the module build", () => {
  assert.match(read("ui/vite.config.ts"), /worker:\s*\{\s*format:\s*"es"\s*\}/);
  assert.match(read("ui/src/lib/retouch/retouchAssets.ts"), /vision_wasm_module_internal\.js/);
});

test("the offline preview CSP lets the worker compile wasm without allowing eval", () => {
  const csp = read("routes/offlinePreview.ts");
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
});

test("built output keeps MediaPipe and the models out of the initial bundle and ships the assets as plain files", (t) => {
  const manifestPath = join(root, "ui/dist/.vite/manifest.json");
  if (!existsSync(manifestPath)) {
    t.skip("ui dist 없음");
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entry = Object.values<{ isEntry?: boolean; file: string; imports?: string[] }>(manifest).find((chunk) => chunk.isEntry);
  assert.ok(entry);
  const seen = new Set<string>();
  const visit = (chunk: { file: string; imports?: string[] } | undefined) => {
    if (!chunk || seen.has(chunk.file)) return;
    seen.add(chunk.file);
    for (const id of chunk.imports ?? []) visit(manifest[id]);
  };
  visit(entry);
  const initialJs = [...seen].map((file) => readFileSync(join(root, "ui/dist", file), "utf8")).join("\n");
  assert.doesNotMatch(initialJs, /FaceLandmarker|PoseLandmarker|vision_wasm|face_landmarker\.task/);
  for (const file of ["manifest.json", "models/face_landmarker.task", "wasm/vision_wasm_module_internal.wasm"]) {
    assert.ok(existsSync(join(root, "ui/dist/retouch", file)), `dist/retouch/${file} is missing`);
  }
});
