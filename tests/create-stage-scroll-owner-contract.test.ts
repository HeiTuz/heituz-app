import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function cssBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\s*\\{[\\s\\S]*?\\}`).exec(source)?.[0] ?? "";
}

const PLAIN_CANVAS = ".create-workspace__stage > .canvas:not(.canvas--mode-open)";

describe("create workspace output scroll ownership", () => {
  const css = readFileSync(join(process.cwd(), "ui/src/styles/create-workspace.css"), "utf8");

  it("makes the stage the only scroller and lets the plain result view grow instead of clipping the action row", () => {
    assert.match(cssBlock(css, ".create-workspace__stage"), /overflow-y:\s*auto/);
    const canvas = cssBlock(css, PLAIN_CANVAS);
    assert.match(canvas, /height:\s*auto/);
    assert.match(canvas, /overflow:\s*visible/);
    const container = cssBlock(css, `${PLAIN_CANVAS} .result-container.visible`);
    assert.match(container, /height:\s*auto/);
    assert.match(container, /overflow:\s*visible/);
  });

  it("keeps canvas mode (and the retouch panel) at a definite height with its own overflow", () => {
    const base = cssBlock(css, ".create-workspace__stage > .canvas");
    assert.match(base, /height:\s*100%/);
    assert.doesNotMatch(base, /overflow:\s*visible/);
    // Every grow-with-content override must exclude canvas mode: it is a fixed-size pan/zoom surface.
    const overrides = css.split("\n").filter((line) => /^\.create-workspace__stage > \.canvas[^{]*\{/.test(line));
    for (const line of overrides.filter((l) => /(height:\s*auto|overflow:\s*visible)/.test(l))) {
      assert.match(line, /:not\(\.canvas--mode-open\)/);
    }
    assert.doesNotMatch(css, /\.create-workspace__stage \.result-container\.visible/);
    assert.doesNotMatch(css, /\.create-workspace__stage \.result-preview-frame/);
  });

  it("sizes the preview frame from the viewport height with a floor and a cap", () => {
    assert.match(css, /--create-result-frame-h:\s*clamp\(200px, 40dvh, 420px\)/);
    const frame = cssBlock(css, `${PLAIN_CANVAS} .result-preview-frame`);
    assert.match(frame, /flex:\s*0 0 auto/);
    assert.match(frame, /min-height:\s*var\(--create-result-frame-h\)/);
  });
});
