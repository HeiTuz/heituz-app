import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import type { GenerateItem } from "../ui/src/types";
import type { AppState } from "../ui/src/store/storeTypes";
import { loadUiModule } from "./_renderUi.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

type Tree = { type?: unknown; props?: { children?: unknown; onClick?: unknown } };
function buttons(node: unknown): Tree[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const tree: Tree = node;
  return [...(tree.type === "button" ? [tree] : []), ...buttons(tree.props?.children)];
}

test("C-02: SVG cards and lightbox omit vectorize while raster cards retain it", async () => {
  const ui = await loadUiModule<{ actions(item: GenerateItem): unknown; lightbox(item: GenerateItem): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { AssetGenWorkspace } from "./ui/src/components/assetgen/AssetGenWorkspace";
    import { AssetMediaLightbox } from "./ui/src/components/assetgen/AssetMediaLightbox";
    export function actions(item) {
      Object.assign(useAppStore.getState(), { assetGenPrompt: "", assetGenItems: [item],
        assetGenSaveFailures: [], assetGenProvider: "oauth", assetGenKind: "image" });
      let tree;
      function Capture() { tree = AssetGenWorkspace(); return null; }
      renderToStaticMarkup(createElement(Capture));
      return tree;
    }
    export function lightbox(item) {
      return renderToStaticMarkup(createElement(AssetMediaLightbox, { item, onClose() {} }));
    }
  `);
  for (const [filename, mediaType, expected] of [
    ["fixture.svg", "image", 0], ["fixture.SVG", "image", 0],
    ["fixture.png", "image", 1], [null, "image", 0], ["fixture.mp4", "video", 0],
  ] as const) {
    const item: GenerateItem = { image: "data:image/svg+xml,<svg/>", filename, mediaType, kind: "edit", prompt: "fixture" };
    const actions = buttons(ui.actions(item)).filter((b) => b.props?.children === "SVG 변환");
    console.log("C-02", filename, { grid: actions.length, expected });
    assert.equal(actions.length, expected, String(filename));
    assert.equal(ui.lightbox(item).includes("SVG 변환"), expected === 1);
  }
});

// Only hook scheduling is controlled here; the component, API and registration
// action come from current TS sources. This is not React/browser timing proof.
const railHooks: Plugin = { name: "rail-effect-driver", setup(build) {
  build.onResolve({ filter: /^react$/ }, (args) => args.importer.endsWith("AssetGenProjectRail.tsx")
    ? { path: "hooks", namespace: "rail-hooks" } : undefined);
  build.onResolve({ filter: /^rail-hooks$/ }, () => ({ path: "hooks", namespace: "rail-hooks" }));
  build.onLoad({ filter: /.*/, namespace: "rail-hooks" }, () => ({ loader: "js", contents: `
    const states = [], effects = []; let cursor = 0;
    export function useState(initial) {
      const i = cursor++; if (!(i in states)) states[i] = initial;
      return [states[i], value => { states[i] = value; }];
    }
    export function useEffect(run, deps) {
      const i = cursor++, old = effects[i];
      if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) {
        old?.cleanup?.(); effects[i] = { deps, run };
      }
    }
    export function render(component) {
      cursor = 0; const tree = component();
      for (const e of effects) if (e?.run) { const run = e.run; e.run = null; e.cleanup = run(); }
      return tree;
    }
    export function dispose() { for (const e of effects) e?.cleanup?.(); }
  ` }));
} };

type RailDriver = { render(state: AppState, loaded: (count: number) => void): unknown; dispose(): void };
async function loadRail(): Promise<RailDriver> {
  return loadUiModule<RailDriver>(`
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { AssetGenProjectRail } from "./ui/src/components/assetgen/AssetGenProjectRail";
    import { render as drive, dispose } from "rail-hooks";
    export { dispose };
    export function render(state, loaded) {
      Object.assign(useAppStore.getState(), state);
      return drive(() => AssetGenProjectRail({ selectedAssetId: null, onPreview() {}, onAssetsLoaded: loaded }));
    }
  `, [railHooks]);
}

test("C-03: registration settling refreshes the rail after an earlier empty GET", { timeout: 10_000 }, async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    const rail = await loadRail();
    const post = f.defer<Response>();
    let saved = false;
    const asset = { id: "saved", name: "fixture", kind: "image", filePath: "fixture.png", folderId: "project-A" };
    f.route("GET", "/api/assets", () => Response.json({ assets: saved ? [asset] : [], nextCursor: null }));
    f.route("POST", "/api/assets", () => post.promise);
    const item: GenerateItem = { image: "data:image/png;base64,AA==", filename: "fixture.png", requestId: "r", prompt: "fixture" };
    store.setState({ selectedProjectId: "project-A", assetGenItems: [item], assetGenSaveFailures: [] });
    try {
      const before = f.defer<number>();
      rail.render(store.getState(), before.resolve);
      assert.equal(await before.promise, 0);
      const registration = f.runtime.registerAssetGenResult(item, store.setState, store.getState);
      rail.render(store.getState(), () => {});
      assert.equal(f.requests.filter((r) => r.method === "GET").length, 1);
      saved = true; post.resolve(Response.json({ asset }));
      await registration;
      assert.equal(store.getState().assetGenItems[0], item, "grid result stays in place");
      assert.equal(store.getState().selectedProjectId, "project-A");
      const after = f.defer<number>();
      rail.render(store.getState(), after.resolve);
      const gets = f.requests.filter((r) => r.method === "GET").length;
      console.log("C-03", { getsAfterRegistration: gets });
      assert.equal(gets, 2, "successful registration must invalidate the earlier empty rail");
      assert.equal(await after.promise, 1);
      assert.equal(buttons(rail.render(store.getState(), () => {})).length, 1);
      assert.ok(f.requests.every((r) => r.method !== "GET" || new URL(r.url).searchParams.get("folderId") === "project-A"));
    } finally { rail.dispose(); }
  });
});
