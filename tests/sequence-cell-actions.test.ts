import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The picked cell of a sequence (M5): a large preview and a row of the dictionary's `sequenceCell` actions. Read back as markup with the
 * render helper's stand-in store; what pressing an action does is `runResultAction`'s and the edit session's own tests. The row is the one every
 * result has (`ResultActionRow`); the menu's items are read in the browser (flow-result-loop.spec.ts).
 */
type Render = { render(item: object, index: number): string };

async function renderer(): Promise<Render["render"]> {
  const ui = await loadUiModule<Render>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { SequenceCellActions } from "./ui/src/components/result/SequenceCellActions.tsx";
    export function render(item, index) {
      Object.assign(useAppStore.getState(), { locale: "ko", activeSessionId: null });
      return renderToStaticMarkup(createElement(SequenceCellActions, { item, index }));
    }`);
  return ui.render;
}

const item = { filename: "s1.png", url: "/generated/s1.png", image: "/generated/s1.png", prompt: "a cat", createdAt: 1 };

test("the picked cell shows its picture large and vary, edit and save in the row, with the rest behind a more menu", async () => {
  const html = (await renderer())(item, 2);
  assert.match(html, /aria-label="2번째 이미지 동작"/);
  assert.match(html, /<img class="sequence-cell__preview" src="\/generated\/s1\.png"/);
  for (const label of ["변형", "편집", "기기에 저장"]) assert.match(html, new RegExp(`>${label}<`), label);
  assert.match(html, /aria-label="더보기"/);
});

test("the row draws only the main actions and save: run again, add to the workflow, info and split are the menu's, which keeps its items out of the page until it is opened", async () => {
  const html = (await renderer())(item, 1);
  for (const label of ["같은 설정으로 다시", "지금 워크플로에 추가", "정보", "이미지 분할", "새 워크플로로", "휴지통"]) assert.doesNotMatch(html, new RegExp(label), label);
  assert.equal((html.match(/<button/g) ?? []).length, 4, "vary, edit, save and the one menu");
});

test("a video cell cannot be edited: the edit button is drawn disabled, not wired to fail", async () => {
  const html = (await renderer())({ ...item, filename: "v.mp4", url: "/generated/v.mp4", image: "/generated/v.mp4" }, 1);
  assert.match(html, /aria-disabled="true"[^>]*>(?:(?!<\/button>).)*편집/s);
});
