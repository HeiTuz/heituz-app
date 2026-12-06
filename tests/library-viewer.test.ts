import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { moveOfKey, resolveSelection, scrollToReveal, stepIndex, stripRange } from "../ui/src/components/library/filmstrip.ts";

/**
 * The library's viewer view (L2): the arithmetic of the thumbnail strip, what the strip, the viewer and the view switches draw
 * for a given state, and what the store remembers about the view. The browser behaviour (keys, wheel, focus, a phone layout, no
 * generation request) is in the studio e2e.
 */

test("the strip draws what is in view and a little around it, however long the list is", () => {
  assert.deepEqual(stripRange(0, 800, 5000, 80, 6), { start: 0, end: 16 });
  assert.deepEqual(stripRange(80 * 2000, 800, 5000, 80, 6), { start: 1994, end: 2016 });
  assert.deepEqual(stripRange(0, 800, 3, 80, 6), { start: 0, end: 3 }, "a short list is drawn whole");
  assert.deepEqual(stripRange(0, 800, 0, 80, 6), { start: 0, end: 0 }, "nothing to draw for an empty list");
  assert.equal(stripRange(80 * 4990, 800, 5000, 80, 6).end, 5000, "the range stops at the last item");
});

test("the strip scrolls only as far as needed to show the current item", () => {
  assert.equal(scrollToReveal(0, 800, 3, 80, 8), 0, "already in view: no move");
  assert.equal(scrollToReveal(0, 800, 20, 80, 8), 1600 + 72 - 800, "off to the right: its right edge meets the edge of the strip");
  assert.equal(scrollToReveal(2000, 800, 5, 80, 8), 400, "off to the left: its left edge meets the edge of the strip");
  assert.equal(scrollToReveal(100, 800, 0, 80, 8), 0);
});

test("the viewer shows the chosen item, else the item now at its old place, else the newest", () => {
  const keys = ["a", "b", "c", "d"];
  assert.equal(resolveSelection(keys, "c", 0), 2);
  assert.equal(resolveSelection(keys, null, 3), 0, "nothing chosen yet: the first, which is the newest");
  assert.equal(resolveSelection(keys, "gone", 2), 2, "the chosen item left the list: the one at its old place");
  assert.equal(resolveSelection(["a", "b"], "gone", 3), 1, "the old place is past the end: the last");
  assert.equal(resolveSelection([], "a", 0), -1, "an empty list shows nothing");
});

test("paging stops at both ends instead of wrapping, and the keys map to the moves", () => {
  assert.equal(stepIndex(0, 5, "prev"), 0);
  assert.equal(stepIndex(4, 5, "next"), 4);
  assert.equal(stepIndex(2, 5, "next"), 3);
  assert.equal(stepIndex(2, 5, "first"), 0);
  assert.equal(stepIndex(2, 5, "last"), 4);
  assert.equal(stepIndex(0, 0, "next"), -1);
  assert.deepEqual(["ArrowLeft", "ArrowRight", "Home", "End", "a", "ArrowUp"].map(moveOfKey), ["prev", "next", "first", "last", null, null]);
});

interface Rendered {
  setState(patch: Record<string, unknown>): void;
  strip(props: { count: number; index: number; tail?: boolean }): string;
  viewer(props: { index: number; count: number; kind?: "image" | "video"; open?: boolean }): string;
  controls(): string;
  shelf(): string;
}

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { LibraryFilmstrip } from "./ui/src/components/library/LibraryFilmstrip.tsx";
    import { LibraryViewer } from "./ui/src/components/library/LibraryViewer.tsx";
    import { LibraryViewControls } from "./ui/src/components/library/LibraryViewControls.tsx";
    import { LibraryShell } from "./ui/src/components/library/LibraryShell.tsx";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    const noop = () => {};
    export const strip = ({ count, index, tail }) => renderToStaticMarkup(createElement(LibraryFilmstrip, {
      count, index, onSelect: noop, onKeyDown: noop, tail: tail ? "more" : undefined,
      itemAt: (i) => ({ key: "k" + i, label: "item " + i, src: "/t/" + i + ".png", video: i % 2 === 1 }) }));
    export const viewer = ({ index, count, kind = "image", open }) => renderToStaticMarkup(createElement(LibraryViewer, {
      media: { kind, src: "/big.png", alt: "big" }, empty: "nothing here", index, count, onMove: noop, onKeyDown: noop,
      onOpen: open ? noop : undefined, openLabel: "open it" }));
    export const controls = () => renderToStaticMarkup(createElement(LibraryViewControls));
    export const shelf = () => renderToStaticMarkup(createElement(LibraryShell, { nav: "nav-body" }, "stage-body"));`);
}

test("a long list draws a handful of thumbnails, the current one marked and the only one in the tab order", async () => {
  const view = await load();
  const html = view.strip({ count: 5000, index: 2 });
  const thumbs = html.match(/role="option"/g)?.length ?? 0;
  assert.ok(thumbs > 0 && thumbs < 30, `thumbnails drawn: ${thumbs}`);
  assert.match(html, />3 \/ 5000</);
  assert.equal(html.match(/aria-selected="true"/g)?.length, 1);
  assert.equal(html.match(/tabindex="0"/g)?.length, 1, "roving tabindex: one stop in the strip");
  assert.match(html, /<button[^>]*aria-selected="true"[^>]*aria-label="3번째, item 2"/);
  assert.match(html, /role="listbox"[^>]*aria-orientation="horizontal"/);
  assert.match(html, /loading="lazy"/, "thumbnail images load lazily");
});

test("the current thumbnail is drawn even when it lies far outside the slice in view", async () => {
  const view = await load();
  const html = view.strip({ count: 5000, index: 4000 });
  assert.match(html, /aria-selected="true"[^>]*aria-label="4001번째, item 4000"/);
  assert.match(html, />4001 \/ 5000</);
  assert.equal(html.match(/role="option"/g)!.length > 1, true);
});

test("a clip gets a marker and no live video element in the strip; an empty list has no position", async () => {
  const view = await load();
  const html = view.strip({ count: 4, index: 0 });
  assert.equal(html.match(/library-strip__badge/g)?.length, 2);
  assert.doesNotMatch(html, /<video/);
  assert.match(view.strip({ count: 0, index: -1 }), /library-strip__position"[^>]*><\/span>/);
});

test("the strip ends in the load-older cell only when the caller gives one and the end is in range", async () => {
  const view = await load();
  assert.match(view.strip({ count: 4, index: 0, tail: true }), /library-strip__tail[^>]*>more</);
  assert.doesNotMatch(view.strip({ count: 4, index: 0 }), /library-strip__tail/);
  assert.doesNotMatch(view.strip({ count: 5000, index: 0, tail: true }), /library-strip__tail/, "far from the end: not drawn");
});

test("the viewer disables previous on the first item and next on the last, and says so when empty", async () => {
  const view = await load();
  const first = view.viewer({ index: 0, count: 3 });
  assert.match(first, /<button[^>]*aria-label="이전 항목"[^>]*disabled/);
  assert.doesNotMatch(first, /<button[^>]*aria-label="다음 항목"[^>]*disabled/);
  const last = view.viewer({ index: 2, count: 3 });
  assert.match(last, /<button[^>]*aria-label="다음 항목"[^>]*disabled/);
  assert.match(first, /role="group"[^>]*aria-label="큰 보기"/);
  assert.match(first, /tabindex="0"/);
  assert.match(view.viewer({ index: -1, count: 0 }), /library-viewer--empty[^>]*>nothing here</);
});

test("the viewer shows an image as an image, a clip with controls, and a picture can be a button that opens a larger preview", async () => {
  const view = await load();
  assert.match(view.viewer({ index: 0, count: 2 }), /<img[^>]*src="\/big\.png"[^>]*alt="big"/);
  assert.match(view.viewer({ index: 0, count: 2, kind: "video" }), /<video[^>]*controls/);
  assert.match(view.viewer({ index: 0, count: 2, open: true }), /<button[^>]*class="library-viewer__open"[^>]*aria-label="open it"/);
  assert.doesNotMatch(view.viewer({ index: 0, count: 2 }), /library-viewer__open/);
});

test("the viewer carries no back button of its own: the header's grid switch and Esc are the way back", async () => {
  const view = await load();
  const html = view.viewer({ index: 1, count: 3 });
  assert.doesNotMatch(html, /library-viewer__back|그리드로/);
  assert.equal(html.match(/<button/g)?.length, 2, "only previous and next are buttons in the viewer");
});

test("the view switches show which view is on, and the details switch is there in both views", async () => {
  const view = await load();
  view.setState({ libraryView: "viewer", libraryPanels: { nav: true, info: true } });
  const inViewer = view.controls();
  assert.match(inViewer, /<button[^>]*aria-pressed="true"[^>]*>뷰어</);
  assert.match(inViewer, /<button[^>]*aria-pressed="false"[^>]*>그리드</);
  assert.match(inViewer, /<button[^>]*aria-expanded="true"[^>]*aria-controls="library-info"[^>]*>정보</);
  view.setState({ libraryView: "grid", libraryPanels: { nav: false, info: true } });
  const inGrid = view.controls();
  assert.match(inGrid, /<button[^>]*aria-pressed="true"[^>]*>그리드</);
  assert.match(inGrid, /<button[^>]*aria-expanded="true"[^>]*aria-controls="library-info"[^>]*>정보</, "a click in the grid shows its details when the panel is open");
  assert.match(inGrid, /<button[^>]*aria-expanded="false"[^>]*aria-controls="library-nav"[^>]*>탐색</);
});

test("the navigation folds away without leaving the frame: it is hidden, not removed", async () => {
  const view = await load();
  view.setState({ libraryTab: "results", libraryPanels: { nav: true, info: false } });
  const open = view.shelf();
  assert.match(open, /id="library-nav"(?![^>]*hidden)/);
  assert.doesNotMatch(open, /library--nav-closed/);
  view.setState({ libraryPanels: { nav: false, info: false } });
  const closed = view.shelf();
  assert.match(closed, /class="library library--nav-closed"/);
  assert.match(closed, /id="library-nav" hidden=""/);
  assert.match(closed, /role="tab"/, "the tabs stay in the markup for when it opens again");
});

test("each tab keeps its own current item, and the current item is not stored across launches", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.getState().setLibrarySelection("results", "a.png");
    store.getState().setLibrarySelection("assets", "asset-1");
    assert.deepEqual(store.getState().librarySelection, { results: "a.png", assets: "asset-1" });
    assert.equal(f.storage.values.has("imggen2.librarySelection"), false, "the current item is not stored across launches");
  });
});

test("the two side panels are not stored, and folding one leaves the other as it was", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.getState().setLibraryPanel("nav", false);
    assert.equal(store.getState().libraryPanels.nav, false);
    assert.equal(typeof store.getState().libraryPanels.info, "boolean");
    const info = store.getState().libraryPanels.info;
    store.getState().setLibraryPanel("nav", true);
    assert.equal(store.getState().libraryPanels.info, info);
    assert.deepEqual([...f.storage.values.keys()].filter((key) => /library/i.test(key)), []);
  });
});

test("both panels start open from 1280px, the details start folded below that and the navigation on a phone, and a narrow window holds one panel", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    assert.deepEqual(store.getState().libraryPanels, { nav: true, info: true }, "no window counts as wide: both panels open");
    const original = globalThis.window;
    const queries = (matching: string[]) => ({ matchMedia: (query: string) => ({ matches: matching.includes(query) }) });
    try {
      (globalThis as { window?: unknown }).window = queries(["(max-width: 1279px)"]);
      store.getState().setLibraryPanel("info", true);
      assert.deepEqual(store.getState().libraryPanels, { nav: false, info: true }, "opening the details in a narrow window folds the navigation");
      store.getState().setLibraryPanel("nav", true);
      assert.deepEqual(store.getState().libraryPanels, { nav: true, info: false }, "and the other way round");
      store.getState().setLibraryPanel("info", false);
      assert.deepEqual(store.getState().libraryPanels, { nav: true, info: false }, "closing one never opens the other");
      (globalThis as { window?: unknown }).window = queries([]);
      store.getState().setLibraryPanel("info", true);
      assert.deepEqual(store.getState().libraryPanels, { nav: true, info: true }, "a wide window holds both");
    } finally {
      (globalThis as { window?: unknown }).window = original;
    }
  });
});
