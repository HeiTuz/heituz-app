import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

interface Rendered {
  tile(favorite: boolean): string;
  meta(source?: string): string;
}

async function renderers(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { GalleryImageTile } from "./ui/src/components/GalleryImageTile.tsx";
    import { ResultMeta } from "./ui/src/components/library/ResultMeta.tsx";
    const noop = () => {};
    export const tile = (favorite) => renderToStaticMarkup(createElement(GalleryImageTile, {
      item: { image: "/generated/a.png", filename: "a.png", model: "gpt-6-luna", isFavorite: favorite },
      active: false, itemRef: noop, onSelect: noop, onOpen: noop, onDelete: noop, onToggleFavorite: noop,
      t: (key) => key,
    }));
    export const meta = (source) => renderToStaticMarkup(createElement(ResultMeta, {
      item: { image: "/generated/a.mp4", mediaType: "video", model: "grok-imagine-video",
        video: source ? { sourceImageFilename: source } : null },
    }));
  `, [{
    name: "result-navigation",
    setup(build) {
      build.onResolve({ filter: /store\/openResult$/ }, () => ({ path: "result-navigation", namespace: "result-navigation" }));
      build.onResolve({ filter: /^\.\/useAppStore$/ }, () => ({ path: "local-store", namespace: "result-navigation" }));
      build.onLoad({ filter: /.*/, namespace: "result-navigation" }, () => ({
        contents: "export const openResultByFilename = () => false; export const useAppStore = Object.assign((select) => select({ locale: 'ko' }), { getState: () => ({ locale: 'ko' }) });",
        loader: "js",
      }));
    },
  }]);
}

test("a favorite result has a passive marker inside its tile, while an ordinary result has none", async () => {
  const view = await renderers();
  assert.match(view.tile(true), /<span class="library-tile-favorite" aria-hidden="true"><svg/);
  assert.doesNotMatch(view.tile(false), /library-tile-favorite/);
});

test("the information facts distinguish image-to-video from text-to-video using the stored source", async () => {
  const view = await renderers();
  // The facts are the kit's MetadataList now: a label and a value per row, not a hand-made dl.
  assert.match(view.meta("still.png"), /파생 방식[\s\S]*?이미지→영상/);
  assert.match(view.meta(), /파생 방식[\s\S]*?텍스트→영상/);
});
