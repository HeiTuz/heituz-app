import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { phosphorPaths } from "../ui/src/components/icons/phosphorPaths.ts";
import { STATUS_TONES, STATUS_TONE_NAMES } from "../ui/src/components/ui/feedback/statusTones.ts";
import * as labels from "../ui/src/i18n/uiStatus.ts";

// WCAG 1.4.1 for the status primitives (plan V4): a status is never told by colour alone. Every tone carries an icon, a visible word in
// every language and a line shape, and the stylesheet draws that line. This covers components/ui/feedback and components/ui/overlay; the
// screens join it as they move onto the primitives (P4). The grey phase (P5) changes the --state-* values and must not break any of this.

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "ui", "src");
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const feedbackCss = strip(read("styles", "ui-feedback.css"));

/** The declarations of every rule whose selector mentions `needle`, joined, so a test asks "does anything draw this" without pinning the layout. */
function declarationsFor(css: string, needle: string): string {
  const out: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (match[1].includes(needle)) out.push(match[2]);
  return out.join(";");
}

const LABEL_TABLES: Record<(typeof STATUS_TONE_NAMES)[number], Record<string, string>> = {
  error: labels.uiStatusError, warning: labels.uiStatusWarning, done: labels.uiStatusDone,
  info: labels.uiStatusInfo, progress: labels.uiStatusProgress, stalled: labels.uiStatusStalled,
};

describe("a status is never told by colour alone", () => {
  it("every tone has an icon that exists in the glyph set, in both weights", () => {
    for (const tone of STATUS_TONE_NAMES) {
      const glyph = phosphorPaths[STATUS_TONES[tone].icon];
      assert.ok(glyph, `${tone}: icon ${STATUS_TONES[tone].icon} is not in phosphorPaths`);
      assert.ok(glyph.regular.length > 20 && glyph.bold.length > 20, `${tone}: the icon has no path`);
    }
  });

  it("every tone has a visible, non-empty word in every language, and the words and icons tell the tones apart", () => {
    for (const tone of STATUS_TONE_NAMES) {
      for (const locale of LOCALES) assert.ok(LABEL_TABLES[tone][locale]?.trim(), `${tone}: no ${locale} label`);
    }
    for (const locale of LOCALES) {
      const words = STATUS_TONE_NAMES.map((tone) => LABEL_TABLES[tone][locale]);
      if (locale === "ko" || locale === "en") assert.equal(new Set(words).size, words.length, `${locale}: two tones share a word`);
    }
    const icons = STATUS_TONE_NAMES.map((tone) => STATUS_TONES[tone].icon);
    assert.equal(new Set(icons).size, icons.length, "two tones share an icon");
  });

  it("every tone has at least two signals that are not colour, and the line a tone declares is drawn by the stylesheet", () => {
    const drawn: Record<string, RegExp> = {
      bar: /border-inline-start:\s*2px solid var\(--text\)/,
      dotted: /border(?:-bottom)?:\s*1px dotted/,
      solid: /border(?:-bottom)?:\s*1px solid var\(--border\)/,
    };
    for (const tone of STATUS_TONE_NAMES) {
      const spec = STATUS_TONES[tone];
      const signals = [true /* icon, checked above */, true /* word, checked above */, spec.line !== "none", spec.role !== undefined].filter(Boolean);
      assert.ok(signals.length >= 2, `${tone} has fewer than two non-colour signals`);
      if (spec.line === "none") continue;
      for (const block of ["ui-status-note", "ui-status-mark"]) {
        const css = declarationsFor(feedbackCss, `.${block}[data-tone="${tone}"]`);
        assert.match(css, drawn[spec.line], `${block}: the ${spec.line} line of ${tone} is not drawn`);
      }
    }
  });

  it("an error is heavier than the other tones, and a blocking error inverts the band", () => {
    assert.match(declarationsFor(feedbackCss, '.ui-status-note[data-tone="error"]'), /font-weight:\s*600/);
    const blocking = declarationsFor(feedbackCss, '.ui-status-note[data-tone="error"][data-blocking="true"]');
    assert.match(blocking, /background:\s*var\(--text\)/);
    assert.match(blocking, /color:\s*var\(--bg\)/);
    const notice = declarationsFor(feedbackCss, '.ui-notice[data-blocking="true"]');
    assert.match(notice, /background:\s*var\(--text\)/);
    assert.match(notice, /color:\s*var\(--bg\)/);
  });

  it("a blocking band keeps its buttons as buttons: no rule over every descendant, and the main action is a filled chip", () => {
    assert.doesNotMatch(feedbackCss, /\.ui-notice\[data-blocking="true"\]\s*\*/, "a blanket rule empties every button's fill");
    const primary = declarationsFor(feedbackCss, '.ui-notice[data-blocking="true"] button[data-variant="primary"]');
    assert.match(primary, /background:\s*var\(--bg\)/);
    assert.match(primary, /color:\s*var\(--text\)/);
    assert.match(declarationsFor(feedbackCss, '.ui-notice[data-blocking="true"] button'), /box-shadow:\s*inset 0 0 0 1px var\(--bg\)/, "the other buttons keep an outline");
  });

  it("the banner variants of the astryx theme draw the same line as the tone table: a warning is dotted wherever it is drawn", () => {
    const theme = read("theme", "imggen2Theme.ts");
    const warning = /"status:warning":\s*\{\s*border:\s*"1px (\w+) var\(--control-edge\)"/.exec(theme);
    assert.equal(warning?.[1], STATUS_TONES.warning.line, "the theme's banner warning edge and the tone's line are the same shape");
    assert.doesNotMatch(read("theme", "built", "imggen2.css"), /1px dashed var\(--control-edge\)/, "the built theme is regenerated after the source changes");
  });

  it("the progress tone shows its numbers in the machine face, and only errors and finished steps carry a live role", () => {
    assert.match(declarationsFor(feedbackCss, ".ui-status-note__count"), /font-family:\s*var\(--mono\)/);
    assert.deepEqual(STATUS_TONE_NAMES.filter((tone) => STATUS_TONES[tone].role !== undefined).sort(), ["done", "error"]);
    assert.equal(STATUS_TONES.error.role, "alert");
    assert.equal(STATUS_TONES.done.role, "status");
  });

  it("colour in these primitives is only ever a --state-* token: no status or accent colour of the app, no literal", () => {
    const sources = ["feedback", "overlay"].flatMap((dir) => readdirSync(join(SRC, "components", "ui", dir)).map((name) => ({ name: `${dir}/${name}`, text: read("components", "ui", dir, name) })));
    sources.push({ name: "ui-feedback.css", text: feedbackCss }, { name: "ui-overlay.css", text: strip(read("styles", "ui-overlay.css")) });
    for (const { name, text } of sources) {
      assert.doesNotMatch(text, /var\(--(?:red|amber|green|blue|accent)\b/, `${name} reads a hue directly instead of a --state-* token`);
      assert.doesNotMatch(text, /#[0-9a-f]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(|\boklch\(/i, `${name} holds a colour literal`);
      assert.doesNotMatch(text, /style=\{\{[^}]*\bcolor\b/, `${name} sets a colour inline`);
    }
  });

  it("every component that draws a tone gets its icon and word from the shared tone table", () => {
    for (const file of ["StatusNote.tsx", "StatusMark.tsx", "Notice.tsx"]) {
      const text = read("components", "ui", "feedback", file);
      assert.match(text, /STATUS_TONES/, `${file} does not read the tone table`);
      assert.match(text, /PhosphorIcon/, `${file} draws no icon`);
    }
    for (const file of ["StatusNote.tsx", "StatusMark.tsx"]) assert.match(read("components", "ui", "feedback", file), /uiStatusLabel/, `${file} does not show the tone's word`);
  });

  it("the label function is not called t: the i18n dictionary contract reads every t(...) call as a JSON key", () => {
    assert.doesNotMatch(read("i18n", "uiStatus.ts"), /(?:function|const|let)\s+t\s*[=(]/);
    assert.doesNotMatch(read("components", "ui", "feedback", "StatusNote.tsx"), /\bt\(uiStatus/);
  });
});
