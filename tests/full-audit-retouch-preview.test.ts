import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

// Preserve R-03's original resting box and image fixture; only browser layout and the GPU layer are replaced.
const stageHooks: Plugin = { name: "audit-stage-resting-box", setup(build) {
  build.onResolve({ filter: /^react$/ }, args => args.importer.endsWith("/PhotoEditStage.tsx")
    ? { path: "stage-hooks", namespace: "audit-stage" } : undefined);
  build.onLoad({ filter: /.*/, namespace: "audit-stage" }, () => ({
    loader: "js", contents: "export const useEffect=()=>{}; export const useRef=()=>({current:{width:400,height:600}});",
  }));
  build.onResolve({ filter: /\/CanvasRetouchLayer$/ }, () => ({ path: "layer", namespace: "audit-layer" }));
  build.onLoad({ filter: /.*/, namespace: "audit-layer" }, () => ({
    loader: "js", contents: "export const CanvasRetouchLayer=()=>null;",
  }));
} };

test("R-03: a stretched photo follows the selected zoom and retains viewport-relative fit sizing", async () => {
  const stage = await loadUiModule<{ render(scale: number | null): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { PhotoEditStage } from "./ui/src/components/photo-edit/PhotoEditStage";
    const photo={filename:"fixture.png",url:"/generated/fixture.png",image:"/generated/fixture.png"};
    export function render(scale) {
      return renderToStaticMarkup(createElement(PhotoEditStage, {
        image:photo,original:photo,imageElementRef:{current:{offsetWidth:400,offsetHeight:600}},
        retouch:{outputScale:1.1,showOriginal:false},
        zoom:{scale,natural:{width:1000,height:1500},zoomBy(){},setNatural(){}}
      }));
    }`, [stageHooks]);
  const style = (scale: number | null) => /class="photo-edit-stage__frame[^"]*" style="([^"]+)"/.exec(stage.render(scale))?.[1];
  assert.deepEqual([1, 2].map(style), ["width:1000px;height:1650.0000000000002px", "width:2000px;height:3300.0000000000005px"]);
  // Container units leave fit responsive to viewport changes without caching a previously measured frame.
  assert.equal(style(null), "width:min(1000px, 100cqw, 66.66666666666666cqh);height:calc(min(1500px, 150cqw, 100cqh) * 1.1)");
});

const sourceHooks: Plugin = { name: "retouch-source-browser-edges", setup(build) {
  build.onResolve({ filter: /^react$/ }, args => args.importer.endsWith("/useRetouchGpu.ts")
    ? { path: "hooks", namespace: "source-hooks" } : undefined);
  build.onResolve({ filter: /^preview-hook-fixture$/ }, () => ({ path: "hooks", namespace: "source-hooks" }));
  build.onLoad({ filter: /.*/, namespace: "source-hooks" }, () => ({ loader: "js", contents: `
    export const effects = [], statuses = [];
    export const useEffect = effect => effects.push(effect);
    export const useRef = current => ({current});
    export const useMemo = calculate => calculate();
    export const useCallback = callback => callback;
    export function useState(initial) {
      let value = initial;
      return [value, next => {
        value = typeof next === "function" ? next(value) : next;
        if (initial === "idle") statuses.push(value);
      }];
    }`,
  }));
  build.onResolve({ filter: /\/retouch\/renderer$/ }, () => ({ path: "renderer", namespace: "source-edges" }));
  build.onResolve({ filter: /\/useSkinPack$/ }, () => ({ path: "skin", namespace: "source-edges" }));
  build.onLoad({ filter: /.*/, namespace: "source-edges" }, args => ({ loader: "js", contents: args.path === "skin"
    ? "export const useSkinPack=()=>({pack:null,pending:false});"
    : "export const STAGE_RAW=0, STAGE_PRE_LUT=1; export const RetouchRenderer={create:()=>({dispose(){},fits:()=>true,setSource(){},renderSmall:()=>null})};",
  }));
} };

test("R-04: failed sources settle early or on error, and source listeners are removed on cleanup", async () => {
  const fixture = await loadUiModule<{ probe(complete: boolean, event: string): { status: string; pending: string[]; listeners: string[]; lateChanges: number } }>(`
    import { effects, statuses } from "preview-hook-fixture";
    import { DEFAULT_RECIPE } from "./ui/src/lib/retouch/recipe";
    import { useRetouchGpu } from "./ui/src/components/canvas-mode/retouch/useRetouchGpu";
    export function probe(complete, event) {
      effects.length = 0; statuses.length = 0;
      const listeners = new Map();
      const image = { complete, naturalWidth:0, naturalHeight:0,
        addEventListener(name, callback) { listeners.set(name, callback); },
        removeEventListener(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); } };
      const gpu = useRetouchGpu({open:true,imageElementRef:{current:image},imageKey:"fixture.png",
        recipe:DEFAULT_RECIPE,detection:null,clip:0,zoom:1,wantHistogram:false,skinTab:false,gradeRange:null});
      gpu.canvasRef.current = {};
      // Commit the renderer/source effects; drawing and browser timers are outside this source-loading fixture.
      const dispose = effects[0](), unsubscribe = effects[1]();
      listeners.get(event)?.();
      const status = statuses.at(-1), pending = [...listeners.keys()];
      unsubscribe?.(); dispose?.();
      const afterCleanup = statuses.length;
      listeners.get("load")?.(); listeners.get("error")?.();
      return {status, pending, listeners:[...listeners.keys()], lateChanges:statuses.length-afterCleanup};
    }`, [sourceHooks]);
  const results = [[true, ""], [false, "error"], [false, "load"]].map(([complete, event]) =>
    fixture.probe(complete === true, String(event)));
  assert.deepEqual(results, Array.from({ length: 3 }, () => ({ status: "source-failed", pending: [], listeners: [], lateChanges: 0 })));
  assert.deepEqual(fixture.probe(false, ""), { status: "loading", pending: ["load", "error"], listeners: [], lateChanges: 0 });
});
