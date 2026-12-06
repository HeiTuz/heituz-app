import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { reactStub } from "./panelHooksStub.ts";

// The server call, the PNG encoder and the item helper are stand-ins that write into one shared log, so the order is one list.
const edges: Plugin = { name: "apply-edges", setup(build) {
  build.onResolve({ filter: /\/lib\/api$/ }, () => ({ path: "api", namespace: "apply-edges" }));
  build.onResolve({ filter: /\/retouch\/png$/ }, () => ({ path: "png", namespace: "apply-edges" }));
  build.onResolve({ filter: /\/canvasModeHelpers$/ }, () => ({ path: "helpers", namespace: "apply-edges" }));
  build.onLoad({ filter: /.*/, namespace: "apply-edges" }, ({ path }) => ({ loader: "js", contents: {
    api: "export const createCanvasVersion = async (request) => { globalThis.applyLog.push('save'); return { item: { filename: 'saved.png', request } }; };",
    png: "export const pixelsToPngBlob = async () => { globalThis.applyLog.push('png'); return 'blob'; };",
    helpers: "export const withSourcePrompt = (item) => item;",
  }[path] ?? "" }));
} };

const FIXTURE = `
  import { begin, reset } from "hooks-stub-control";
  import { useRetouchApply } from "./ui/src/components/canvas-mode/retouch/useRetouchApply";
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  export async function order(failRender) {
    reset();
    const log = globalThis.applyLog = [];
    let releaseFrame;
    const photo = { filename: "photo.png" };
    const args = {
      retouchBake: {}, currentImage: photo, canvasSourceImageRef: { current: photo }, lastMergedDataUrlRef: { current: null },
      renderFull() { log.push("renderFull"); if (failRender) throw new Error("retouch_render_failed"); return {}; },
      setCanvasSaveState: (state) => log.push("saveState:" + state), setCanvasVersionItem() {}, applyMergedCanvasImage() { log.push("merged"); },
      showToast: (message, error) => log.push("toast:" + message + (error ? ":error" : "")), t: (key) => key,
      nextFrame: () => { log.push("frameRequested"); return new Promise((resolve) => { releaseFrame = resolve; }); },
    };
    const read = () => { begin(); return useRetouchApply(args); };
    const done = read().apply();
    await flush();
    const duringFrame = { applying: read().applying, log: [...log] };
    releaseFrame(); await done;
    return { duringFrame, final: [...log], applying: read().applying };
  }`;

test("the apply shows its running state, waits for a frame, and only then renders and saves", async () => {
  const module = await loadUiModule<{ order(failRender: boolean): Promise<{ duringFrame: { applying: boolean; log: string[] }; final: string[]; applying: boolean }> }>(
    FIXTURE, [reactStub(["useRetouchApply.ts"]), edges]);
  const ok = await module.order(false);
  // While the frame is pending: applying is on, the save state says saving, and nothing has been rendered yet.
  assert.deepEqual(ok.duringFrame, { applying: true, log: ["saveState:saving", "frameRequested"] });
  assert.deepEqual(ok.final, ["saveState:saving", "frameRequested", "renderFull", "png", "save", "merged", "saveState:saved", "toast:canvas.retouch.applied"]);
  assert.equal(ok.applying, false);
});

test("a failed render after the frame still ends the running state and leaves the annotation save alone", async () => {
  const module = await loadUiModule<{ order(failRender: boolean): Promise<{ final: string[]; applying: boolean }> }>(FIXTURE, [reactStub(["useRetouchApply.ts"]), edges]);
  const failed = await module.order(true);
  assert.deepEqual(failed.final, ["saveState:saving", "frameRequested", "renderFull", "saveState:idle", "toast:canvas.retouch.renderFailed:error"]);
  assert.equal(failed.applying, false);
});

test("the real wait lets a frame paint before it goes on, and does not wait forever in a background tab", () => {
  const source = readFileSync("ui/src/components/canvas-mode/retouch/useRetouchApply.ts", "utf8");
  const wait = source.slice(source.indexOf("export function waitForPaint"), source.indexOf("/**\n * Every apply"));
  assert.match(wait, /requestAnimationFrame\(\(\) => setTimeout\(resolve, 0\)\)/, "the render runs after the paint, not in the frame callback");
  assert.match(wait, /setTimeout\(resolve, \d+\)/, "a hidden tab runs no frames");
  assert.ok(source.indexOf("await nextFrame()") < source.indexOf("renderFull()"), "the frame comes before the render");
});
