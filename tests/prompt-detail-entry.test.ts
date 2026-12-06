import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("프롬프트 상세 진입은 삽입·즐겨찾기와 중첩되지 않는 이름 있는 네이티브 버튼이다", async () => {
  const view = await loadUiModule<{ html: () => string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { PromptLibraryRow } from "./ui/src/components/PromptLibraryRow";
    export const html = () => renderToStaticMarkup(createElement(PromptLibraryRow, {
      prompt: { id: "keyboard-prompt", name: "Keyboard portrait", text: "Soft window light", tags: [], isFavorite: false },
      onLoad() {}, onInsert() {}, onDelete() {}, onToggleFavorite() {},
    }));
  `);
  const html = view.html();
  const entry = html.match(/<button\b[^>]*class="[^"]*\bprompt-library-row__main\b[^"]*"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(entry, "상세 진입은 Enter와 Space를 지원하는 네이티브 버튼이어야 한다");
  assert.match(entry, /type="button"/);
  assert.match(entry, /aria-haspopup="dialog"/);
  assert.match(entry, /aria-label="[^"]*Keyboard portrait[^"]*"/);
  assert.match(entry, />Keyboard portrait</);
  assert.match(entry, />Soft window light</);
  let depth = 0;
  for (const tag of html.matchAll(/<\/?button\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1;
    assert.ok(depth === 0 || depth === 1, "행의 기존 동작 버튼을 상세 버튼 안에 중첩하지 않는다");
  }
  assert.equal(depth, 0);
  assert.equal([...html.matchAll(/<button\b/g)].length, 3, "상세·삽입·즐겨찾기를 각각 유지한다");
});
