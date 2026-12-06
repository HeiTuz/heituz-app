import assert from "node:assert/strict";
import { it, describe } from "node:test";
import { readFileSync } from "node:fs";
import {
  nodeClipboardChord,
  isNodeMenuKey,
  NODE_MENU_SIZE,
  clampNodeMenuAnchor,
  nodeMenuAnchorFromRect,
} from "../ui/src/lib/nodeStudioKeyboard.ts";

const read = (path) => readFileSync(path, "utf8");

describe("nodeClipboardChord", () => {
  const base = { key: "", code: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  it("ctrl+c -> copy, meta+c -> copy", () => {
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "c" }), "copy");
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "c" }), "copy");
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, code: "KeyC" }), "copy");
  });
  it("meta+v / ctrl+v -> paste", () => {
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "v" }), "paste");
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "v" }), "paste");
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, code: "KeyV" }), "paste");
  });
  it("Korean IME: code KeyC with key ㅊ still matches copy", () => {
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "ㅊ", code: "KeyC" }), "copy");
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "ㅍ", code: "KeyV" }), "paste");
  });
  it("shift/alt combos are null", () => {
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "c", shiftKey: true }), null);
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "v", altKey: true }), null);
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "c", altKey: true }), null);
  });
  it("no modifiers -> null; unrelated keys -> null", () => {
    assert.equal(nodeClipboardChord({ ...base, key: "c" }), null);
    assert.equal(nodeClipboardChord({ ...base, key: "v", code: "KeyV" }), null);
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "x", code: "KeyX" }), null);
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "ㅊ" }), null);
  });
  it("a Latin layout decides by the typed letter, not the physical key (Dvorak)", () => {
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "j", code: "KeyC" }), null);
    assert.equal(nodeClipboardChord({ ...base, ctrlKey: true, key: "c", code: "KeyI" }), "copy");
    assert.equal(nodeClipboardChord({ ...base, metaKey: true, key: "k", code: "KeyV" }), null);
  });
});

describe("isNodeMenuKey", () => {
  it("ContextMenu with no modifiers -> true", () => {
    assert.equal(isNodeMenuKey({ key: "ContextMenu", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }), true);
  });
  it("Shift+F10 -> true", () => {
    assert.equal(isNodeMenuKey({ key: "F10", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false }), true);
  });
  it("F10 alone -> false; ctrl+ContextMenu -> false; other modifiers on ContextMenu -> false", () => {
    assert.equal(isNodeMenuKey({ key: "F10", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }), false);
    assert.equal(isNodeMenuKey({ key: "ContextMenu", shiftKey: false, ctrlKey: true, metaKey: false, altKey: false }), false);
    assert.equal(isNodeMenuKey({ key: "ContextMenu", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false }), false);
    assert.equal(isNodeMenuKey({ key: "F10", shiftKey: true, ctrlKey: true, metaKey: false, altKey: false }), false);
  });
});

describe("menu anchoring", () => {
  const vp = { width: 1000, height: 800 };
  it("keeps the menu size the mouse path used", () => {
    assert.deepEqual(NODE_MENU_SIZE, { width: 216, height: 260 });
  });
  it("clampNodeMenuAnchor keeps the 8px margin", () => {
    assert.deepEqual(clampNodeMenuAnchor({ x: 500, y: 500 }, vp), { x: 500, y: 500 });
    assert.deepEqual(clampNodeMenuAnchor({ x: -5, y: -5 }, vp), { x: 8, y: 8 });
    assert.deepEqual(clampNodeMenuAnchor({ x: 9999, y: 9999 }, vp), { x: 784, y: 540 });
    assert.deepEqual(clampNodeMenuAnchor({ x: 200, y: 700 }, vp), { x: 200, y: 540 });
  });
  it("nodeMenuAnchorFromRect anchors below bottom-left and clamps", () => {
    // rect {left:100,top:100,right:300,bottom:200} -> x=116, y=208 (fits below)
    assert.deepEqual(nodeMenuAnchorFromRect({ left: 100, top: 100, right: 300, bottom: 200 }, vp), { x: 116, y: 208 });
    // rect near bottom: bottom=700 -> 708+260=968 > 800 -> flip above: y = top - 260 - 8 = 92
    assert.deepEqual(nodeMenuAnchorFromRect({ left: 100, top: 360, right: 300, bottom: 700 }, vp), { x: 116, y: 92 });
    // clamp kicks in: flip yields y = 100-260-8 = -168 → clamped to 8; x = 2+16 = 18 stays within bounds
    assert.deepEqual(nodeMenuAnchorFromRect({ left: 2, top: 100, right: 50, bottom: 780 }, vp), { x: 18, y: 8 });
  });
});

describe("source contracts", () => {
  const shortcuts = read("ui/src/components/node-canvas/useNodeCanvasShortcuts.ts");
  const overlays = read("ui/src/components/node-canvas/NodeStudioOverlays.tsx");

  it("clipboard handling sits after the input guard", () => {
    const guardAt = shortcuts.indexOf('target.closest("input, textarea, select, [contenteditable], [role=dialog]")');
    const clipAt = shortcuts.indexOf("nodeClipboardChord(event)");
    assert.ok(guardAt >= 0 && clipAt > guardAt, "clipboard chord must be handled after the input guard");
  });

  it("paste goes through pasteIntoGraph and waits for a loading session", () => {
    const pasteAt = shortcuts.indexOf('clipChord === "paste"');
    const section = shortcuts.slice(pasteAt, shortcuts.indexOf("nodeRunChord(event)"));
    assert.ok(pasteAt >= 0 && section.includes("state.sessionLoading) return;"));
    assert.ok(section.includes("pasteIntoGraph(next, pastedIds)"));
  });

  it("a held paste key does not repeat the paste", () => {
    const section = shortcuts.slice(shortcuts.indexOf("nodeClipboardChord(event)"), shortcuts.indexOf('clipChord === "copy"'));
    assert.ok(section.includes("clipChord && event.repeat"));
  });

  it("the key-opened menu swallows the contextmenu event that follows it", () => {
    const toolbox = read("ui/src/components/node-canvas/NodeSelectionToolbox.tsx");
    assert.ok(toolbox.includes('addEventListener("contextmenu", swallowKeyMenu, true)'));
    assert.ok(toolbox.includes('removeEventListener("contextmenu", swallowKeyMenu, true)'));
    assert.ok(toolbox.includes('removeEventListener("keydown", onKeyDown)'));
  });

  it("the keyboard menu focuses the first enabled action", () => {
    assert.ok(read("ui/src/components/node-canvas/NodeSelectionToolbox.tsx").includes('querySelector<HTMLButtonElement>("button:not(:disabled)")'));
  });

  it("no generate/runNode calls in the clipboard path", () => {
    const clipSection = shortcuts.slice(shortcuts.indexOf("nodeClipboardChord(event)"), shortcuts.indexOf("nodeRunChord(event)"));
    assert.ok(!/generate|runNode/.test(clipSection), "clipboard path must not call generate/runNode");
  });

  it("NodeStudioOverlays passes recentCommandTypes to NodeCommandPalette", () => {
    assert.ok(overlays.includes("recentCommandTypes={recentCommandTypes}"));
  });
});
