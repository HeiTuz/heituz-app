import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, stop } from "esbuild";

/**
 * OptionGroup help (E0): "notice" stays a paragraph that is always read, "info" moves behind the (i) next to the title. A closed
 * InfoTip renders no panel, so the explanation text is absent from the markup and only the named button is there.
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Render = (props: { title?: string; help?: string; helpTone?: "info" | "notice" }) => string;

async function renderer(): Promise<Render> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { OptionGroup } from "./ui/src/components/OptionGroup.tsx";
        export function render(props) {
          return renderToStaticMarkup(createElement(OptionGroup, { ...props, items: [{ value: "a", label: "A" }], value: "a", onChange: () => {} }));
        }` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: `
          const state = { locale: "ko" };
          export const useAppStore = Object.assign((select) => select(state), { getState: () => state });` }));
      } }, { name: "css-stand-in", setup(b) {
        // The ui layer imports its stylesheets; the markup is the same without them.
        b.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "css-stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "css-stand-in" }, () => ({ loader: "js", contents: "" }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-option-group-"));
    try {
      const file = join(dir, "group.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      const module = createRequire(import.meta.url)(file) as { render: Render };
      return (props) => module.render(props);
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

test("a notice (the default) is a paragraph under the control and has no (i)", async () => {
  const render = await renderer();
  for (const props of [{ title: "개수", help: "고정 사유" }, { title: "개수", help: "고정 사유", helpTone: "notice" as const }]) {
    const html = render(props);
    assert.match(html, /<p class="option-help">고정 사유<\/p>/);
    assert.ok(!html.includes("info-tip"), html);
  }
});

test("an info help is one (i) named after the title, and its text is not in the closed markup", async () => {
  const render = await renderer();
  const html = render({ title: "검열", help: "자동은 표준 필터입니다", helpTone: "info" });
  assert.match(html, /<div class="section-title section-title--tip">검열<span class="info-tip">/);
  assert.ok(html.includes('aria-label="검열 설명"') && html.includes('aria-expanded="false"'), html);
  assert.ok(!html.includes("option-help") && !html.includes("자동은 표준 필터입니다"), html);
});

test("an info help with no title has nothing to name the button, so it stays a paragraph", async () => {
  const render = await renderer();
  const html = render({ help: "설명", helpTone: "info" });
  assert.match(html, /<p class="option-help">설명<\/p>/);
  assert.ok(!html.includes("info-tip"), html);
});

test("which call sites explain (info) and which warn (notice)", () => {
  const video = read("ui/src/components/VideoControlsPanel.tsx");
  assert.match(video, /help=\{t\("video\.singleRefHelp"\)\}\s*helpTone="info"/);
  const resolutionGroup = video.match(/<OptionGroup<VideoResolutionUI>[^]*?\/>/)?.[0] ?? "";
  assert.match(resolutionGroup, /resolution1080Help/, "the 1080p group is found");
  assert.doesNotMatch(resolutionGroup, /helpTone/, "the reason 1080p is blocked is a notice");
  const count = read("ui/src/components/CountPicker.tsx");
  assert.doesNotMatch(count, /helpTone/, "the locked-count reason and the high-count cost warning are notices");
  const panel = read("ui/src/components/GenerationControlsPanel.tsx");
  assert.match(panel, /help=\{t\("moderation\.explain"\)\}\s*helpTone="info"/);
  assert.doesNotMatch(panel, /<p className="option-help">\s*\{t\("moderation\.explain"\)/);
  assert.doesNotMatch(panel, /<p className="option-help">\{t\("options\.requestSizeHint"\)/);
});
