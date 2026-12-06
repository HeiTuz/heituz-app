import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("masked edit without instructions leaves the draft, saved versions and references untouched", async () => {
  const ui = await loadUiModule<{ run(): Promise<{ writes: string[]; notices: unknown[][] }> }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useCanvasModeSession } from "./ui/src/components/canvas-mode/useCanvasModeSession.ts";
    export async function run() {
      const writes = [], notices = [];
      const write = () => writes.push("changed");
      const photo = { filename: "original.png", image: "/generated/original.png", prompt: "  " };
      let session;
      function Harness() {
        session = useCanvasModeSession({
          canvasOpen: false, currentImage: photo, canvasDisplayImage: photo,
          imageElementRef: { current: {} }, canvasSourceImageRef: { current: photo },
          lastMergedDataUrlRef: { current: null }, lastCleanDataUrlRef: { current: null },
          canvasVersionItem: null, annotations: {
            boxes: [{ id: "box-1" }], memos: [{ text: "  " }], paths: [],
            selectedIds: [], isDirty: true, hasAnnotations: true,
          },
          provider: "oauth", setIsEditingWithMask: write, setIsApplying: write,
          setCanvasSaveState: write, setCanvasVersionItem: write,
          applyMergedCanvasImage: write, attachCanvasVersionReference: write,
          addGeneratedHistoryItem: write, showToast: (...args) => notices.push(args), t: key => key,
        });
        return null;
      }
      renderToStaticMarkup(createElement(Harness));
      await session.handleEditWithMask();
      return { writes, notices };
    }
  `);
  const result = await ui.run();
  assert.deepEqual(result.writes, []);
  assert.equal(result.notices.length, 1);
  assert.equal(result.notices[0]?.[1], true);
});
