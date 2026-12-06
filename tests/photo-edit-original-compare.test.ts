import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

// SSR cannot hold a pointer: supply only the compare gesture state, leaving the editor and source selection real.
const compareGesture: Plugin = { name: "photo-compare-gesture", setup(build) {
  build.onResolve({ filter: /\/useRetouchCompare$/ }, () => ({ path: "compare", namespace: "photo-compare" }));
  build.onLoad({ filter: /.*/, namespace: "photo-compare" }, () => ({
    loader: "js", resolveDir: process.cwd(), contents: `
      import { useAppStore } from "./ui/src/store/useAppStore";
      export function useRetouchCompare() {
        return { showOriginal: useAppStore(state => state.compare), setShowOriginal() {} };
      }`,
  }));
} };

test("holding original over saved retouches shows the first photo; releasing returns to the saved version", async () => {
  const view = await loadUiModule<{ render(compare: boolean, version: string): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { PhotoEditEditor } from "./ui/src/components/photo-edit/PhotoEditEditor";
    const photo = { filename: "first.png", image: "/generated/first.png", url: "/generated/first.png" };
    export function render(compare, version) {
      const saved = { filename: version, image: "/generated/" + version, url: "/generated/" + version,
        canvasVersion: true, canvasSourceFilename: "first.png", canvasMergedAt: 77 };
      Object.assign(useAppStore.getState(), { compare, history: [saved, photo], currentImage: saved });
      return renderToStaticMarkup(createElement(PhotoEditEditor, { photo, onOther() {} }));
    }`, [compareGesture]);

  for (const version of ["applied-1.png", "applied-2.png"]) {
    const held = view.render(true, version);
    const images = [...held.matchAll(/<img\b[^>]*src="([^"]+)"[^>]*>/g)];
    assert.equal(images.at(-1)?.[1], "/generated/first.png", "the top comparison image is the first photo");
    assert.match(held, />원본</, "the comparison label stays original");
    const released = view.render(false, version);
    assert.match(released, new RegExp(`src="/generated/${version.replace(".", "\\.")}\\?canvasMergedAt=77"`));
    assert.doesNotMatch(released, /src="\/generated\/first\.png"/, "release removes the original comparison");
  }
});
