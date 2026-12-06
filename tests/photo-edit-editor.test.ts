import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The editor step of the photo-edit screen, read back as markup: with a photo chosen the retouch panel is on the very first
 * render and has no close button, and a saved version of the photo is what the stage shows. The store is the render helper's
 * stand-in, so only the fields set here exist.
 */

interface Photo { filename: string; url: string; image: string; canvasVersion?: boolean; canvasSourceFilename?: string; canvasMergedAt?: number }
type Render = { render(state: { currentImage: Photo | null; history: Photo[]; photo?: Photo }): string };

async function renderer(): Promise<Render["render"]> {
  const ui = await loadUiModule<Render>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { PhotoEditEditor } from "./ui/src/components/photo-edit/PhotoEditEditor.tsx";
    export function render(state) {
      Object.assign(useAppStore.getState(), { locale: "ko", ...state });
      return renderToStaticMarkup(createElement(PhotoEditEditor, { photo: state.photo ?? state.currentImage, onOther() {} }));
    }`);
  return ui.render;
}

const photo = (name: string, extra: Partial<Photo> = {}): Photo => ({ filename: name, url: `/generated/${name}`, image: `/generated/${name}`, ...extra });

test("with a photo chosen the retouch panel is open from the first render and cannot be closed", async () => {
  const render = await renderer();
  const html = render({ currentImage: photo("a.png"), history: [photo("a.png")] });
  assert.match(html, /data-photo-edit-step="editor"/);
  assert.match(html, /<aside class="canvas-retouch"/);
  assert.match(html, /role="tablist"/);
  assert.doesNotMatch(html, /canvas-retouch__close/);
  assert.match(html, /data-photo-edit-focus[^>]*>(?:<[^>]+>)*다른 사진</);
  assert.match(html, />캔버스 도구</);
  assert.match(html, /<h1[^>]*>편집<\/h1>/, "the screen's title is the rail's name");
  assert.match(html, /src="\/generated\/a\.png"/);
  assert.doesNotMatch(html, /저장한 보정본/, "the photo itself is on show, so there is no version note");
});

test("the newest saved version of the photo is what the stage shows, with a note saying so", async () => {
  const render = await renderer();
  const version = photo("v1.png", { canvasVersion: true, canvasSourceFilename: "a.png", canvasMergedAt: 77 });
  const html = render({ currentImage: photo("a.png"), history: [version, photo("a.png")] });
  assert.match(html, /src="\/generated\/v1\.png\?canvasMergedAt=77"/);
  assert.match(html, /photo-edit-editor__note[^>]*role="status"[\s\S]*저장한 보정본에서 이어 고치고 있어요</);
});

test("the stage shows the photo the screen holds, not a newer current image a background generation put in the store", async () => {
  const render = await renderer();
  const html = render({ photo: photo("a.png"), currentImage: photo("fresh.png"), history: [photo("fresh.png"), photo("a.png")] });
  assert.match(html, /src="\/generated\/a\.png"/);
  assert.doesNotMatch(html, /fresh\.png/);
});

test("neither screen hands the retouch an attach-reference path: an apply never fills the create form's references", () => {
  const editor = readFileSync("ui/src/components/photo-edit/PhotoEditEditor.tsx", "utf8");
  assert.doesNotMatch(editor, /attachReference|attachCanvasVersionReference/);
  const canvas = readFileSync("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx", "utf8");
  const retouchCall = canvas.slice(canvas.indexOf("useCanvasRetouch({"), canvas.indexOf("const resetCanvasSession"));
  assert.doesNotMatch(retouchCall, /attachReference|attachCanvasVersionReference/);
});

test("the phone sheet starts folded, with a toggle that reports it", async () => {
  const render = await renderer();
  const html = render({ currentImage: photo("a.png"), history: [photo("a.png")] });
  assert.match(html, /data-sheet="closed"/);
  assert.match(html, /<button[^>]*photo-edit-editor__sheet-toggle[^>]*aria-expanded="false"/);
  const css = readFileSync("ui/src/styles/photo-edit.css", "utf8");
  assert.doesNotMatch(css, /btn--step\s*\{[^}]*display:\s*none/);
});
