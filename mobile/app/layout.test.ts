import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutForViewport, type Viewport } from "./layout.ts";

function viewport(width: number, height: number, fontScale = 1): Viewport {
  return { width, height, fontScale };
}

test("좁은 세로 화면 피드는 두 열이고 큰 글씨에서는 한 열로 넓어진다", () => {
  assert.equal(layoutForViewport(viewport(375, 667)).columns, 2);
  const largeText = layoutForViewport(viewport(375, 667, 2));
  assert.equal(largeText.columns, 1);
  assert.equal(largeText.tight, true);
});

test("펼친 폭에서는 피드 열이 늘어나고 화면 폭이 클수록 많아진다", () => {
  assert.equal(layoutForViewport(viewport(669, 951)).columns, 3);
  assert.equal(layoutForViewport(viewport(951, 669)).columns, 4);
  assert.equal(layoutForViewport(viewport(980, 740)).columns, 4);
});

test("넓은 보정 화면은 사진 폭을 확보하고 조작부를 옆에 둔다", () => {
  for (const [width, height] of [[951, 669], [980, 740], [890, 626]]) {
    const layout = layoutForViewport(viewport(width, height));
    assert.equal(layout.editorSideBySide, true);
    assert.ok(width - layout.editorPanelWidth >= 500);
  }
  for (const width of [466, 500, 669, 719, 720]) {
    assert.equal(layoutForViewport(viewport(width, 678)).editorSideBySide, false);
  }
});

test("짧은 높이에서는 고정 하단 대신 스크롤 안으로 버튼을 둔다", () => {
  assert.equal(layoutForViewport(viewport(375, 667)).compactHeight, false);
  assert.equal(layoutForViewport(viewport(669, 300)).compactHeight, true);
  assert.equal(layoutForViewport(viewport(375, 667, 2)).compactHeight, true);
});

test("본문 폭은 화면을 넘지 않고 펼친 화면에서는 상한 안에 남는다", () => {
  const narrow = layoutForViewport(viewport(320, 690));
  assert.equal(narrow.contentMaxWidth, 320);
  assert.equal(narrow.columns, 1);
  const unfolded = layoutForViewport(viewport(951, 669));
  assert.ok(unfolded.contentMaxWidth < 951);
  assert.equal(unfolded.contentMaxWidth, 720);
});

test("글자 확대는 피드 열을 줄이고 본문 폭을 보존한다", () => {
  const normal = layoutForViewport(viewport(500, 790));
  const large = layoutForViewport(viewport(500, 790, 2));
  assert.equal(normal.columns, 2);
  assert.equal(large.columns, 1);
  assert.equal(large.contentMaxWidth, normal.contentMaxWidth);
  assert.equal(large.editorSideBySide, normal.editorSideBySide);
});

test("짧은 가로 창은 사진과 스크롤 조작부를 나란히 둔다", () => {
  for (const fontScale of [1, 2]) {
    const layout = layoutForViewport(viewport(669, 250, fontScale));
    assert.equal(layout.editorSideBySide, true);
    assert.equal(layout.compactHeight, true);
    assert.ok(layout.editorPanelWidth < 669 / 2);
  }
});

test("큰 글씨의 펼친 보정 화면도 사진에 최소 폭을 남긴다", () => {
  const layout = layoutForViewport(viewport(951, 669, 2));
  assert.equal(layout.editorSideBySide, true);
  assert.ok(layout.editorPanelWidth > 340);
  assert.ok(951 - layout.editorPanelWidth >= 500);
});
