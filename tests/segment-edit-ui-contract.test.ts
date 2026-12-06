import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { segmentEditText, type SegmentEditKey } from "../ui/src/i18n/segmentEdit.ts";
import { touchLen } from "./_cssLength.ts";

// The partial edit dialog is new files beside the app's own: what it must keep from the design contracts the rest of the UI is held to
// (modal semantics through the shared hook, tokens only, no new corner radius, touch targets), and the words in four languages.

const DIR = "ui/src/components/segment-edit";
const sources = readdirSync(DIR).filter(name => /\.tsx?$/.test(name)).map(name => ({ name, text: readFileSync(join(DIR, name), "utf8") }));
const css = readFileSync("ui/src/styles/segment-edit.css", "utf8");
const dialog = readFileSync(join(DIR, "SegmentEditDialog.tsx"), "utf8");

test("the dialog is a modal: the shared Modal (role, aria-modal and focus are its own), a label, and no keydown listener of its own", () => {
  assert.match(dialog, /<Modal\b[^>]*labelledBy="segment-edit-title"/);
  assert.match(dialog, /id="segment-edit-title"/);
  assert.doesNotMatch(dialog, /useModalFocus|role="dialog"/, "the Modal declares the role and holds the focus");
  for (const { name, text } of sources) assert.doesNotMatch(text, /addEventListener\(\s*["']keydown/, `${name} must leave Escape and Tab to useModalFocus`);
});

test("the dialog opens in a root of its own, because the segments panels stop every key press that bubbles through them", () => {
  const host = readFileSync(join(DIR, "segmentEditHost.tsx"), "utf8");
  assert.match(host, /createRoot/);
  const panel = readFileSync("ui/src/components/canvas-mode/SegmentsPanel.tsx", "utf8");
  assert.match(panel, /onKeyDown=\{event => \{\s*event\.stopPropagation\(\)/, "the reason the root is separate must still hold");
  assert.match(panel, /SegmentEditEntry filename=\{filename\}/);
  assert.match(readFileSync("ui/src/components/photo-edit/PhotoEditSegments.tsx", "utf8"), /filename=\{filename\}/);
});

test("the dialog's life is its own: the panel that holds the button is rebuilt when the picture changes, so it must not own the dialog", () => {
  const entry = readFileSync(join(DIR, "SegmentEditEntry.tsx"), "utf8"), host = readFileSync(join(DIR, "segmentEditHost.tsx"), "utf8");
  assert.doesNotMatch(entry, /createRoot|useEffect|unmount/, "the button only asks the host to open it");
  assert.match(entry, /openSegmentEditDialog\(filename\)/);
  assert.match(host, /^let shown\b/m, "the open dialog is module state, not component state");
  assert.doesNotMatch(host, /useEffect|useState/);
});

test("the stylesheet uses the app's tokens only: no colour literal, no new corner radius, no viewport-scaled type, mobile touch targets of 44px", () => {
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "no hex colour");
  assert.doesNotMatch(css, /\b(rgb|rgba|hsl|hsla|oklch|lab|color-mix)\(/, "no colour function");
  assert.doesNotMatch(css, /border(-[a-z]+)*-radius/, "corners come from the Modal and the buttons; a new radius would add a row to the frozen radius manifest");
  assert.doesNotMatch(css, /font(-size)?\s*:[^;]*\d\s*(vw|vh|vmin|vmax)\b/);
  assert.doesNotMatch(css, /letter-spacing\s*:\s*-/);
  const tokens = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map(match => match[1]!);
  const index = readFileSync("ui/src/index.css", "utf8") + readFileSync("ui/src/styles/state-tokens.css", "utf8");
  for (const token of new Set(tokens)) if (!token.startsWith("--segment-")) assert.match(index, new RegExp(`${token}\\s*:`), `${token} is not an app token`);
  assert.match(css, new RegExp(String.raw`@media \(max-width: 800px\)[\s\S]*min-height: ${touchLen()}`));
});

test("every word is in all four languages with the same placeholders, and nothing is empty", () => {
  const locales = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
  const keys = [...new Set([...readFileSync("ui/src/i18n/segmentEdit.ts", "utf8").matchAll(/^  ([a-zA-Z]+): "/gm)].map(match => match[1]!))] as SegmentEditKey[];
  assert.ok(keys.length > 50, `only ${keys.length} keys found`);
  const holders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(",");
  for (const key of keys) {
    const reference = segmentEditText("ko", key);
    for (const locale of locales) {
      const text = segmentEditText(locale, key);
      assert.ok(text.trim().length > 0, `${locale}.${key} is empty`);
      assert.equal(holders(text), holders(reference), `${locale}.${key} has other placeholders than ko`);
      assert.notEqual(text, key);
    }
  }
  assert.equal(segmentEditText("ko", "confirm", { percent: 23, payer: "내 ChatGPT 계정" }), "이미지의 약 23%를 고칩니다 · 내 ChatGPT 계정");
  assert.equal(segmentEditText("en", "widen", { name: "woman" }), "Widen: woman");
  assert.ok(!keys.includes("openWorking" as SegmentEditKey), "a phrase for a flow that does not exist is not kept");
  assert.equal(segmentEditText("ko", "widen"), "넓히기: {name}", "an unfilled placeholder stays visible");
});

test("the dialog files stay inside the repo's size rules (500 lines a file)", () => {
  for (const { name, text } of sources) assert.ok(text.split("\n").length <= 500, name);
  assert.ok(css.split("\n").length <= 500);
});
