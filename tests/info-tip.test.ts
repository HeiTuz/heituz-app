import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, stop } from "esbuild";

/**
 * The InfoTip (i) button (A1): the closed markup (a plain button that says it is collapsed, no panel). Focus return, the keys and where the
 * panel goes (astryx's Popover places it) are checked in a browser, not here.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

type Render = (props: { locale: string; label: string; describedById?: string }) => string;

async function renderer(): Promise<Render> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { InfoTip } from "./ui/src/components/controls/InfoTip.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function render({ locale, label, describedById }) {
          Object.assign(useAppStore.getState(), { locale });
          return renderToStaticMarkup(createElement(InfoTip, { label, describedById }, "explanation text"));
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
    const dir = mkdtempSync(join(tmpdir(), "imggen2-info-tip-"));
    try {
      const file = join(dir, "tip.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      const module = createRequire(import.meta.url)(file) as { render: Render };
      return (props) => module.render(props);
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

test("a closed InfoTip is one collapsed button named after what it explains, with no panel", async () => {
  const render = await renderer();
  const names: Array<[string, string]> = [["ko", "크기 설명"], ["en", "About 크기"], ["zh-Hans", "크기说明"], ["zh-Hant", "크기說明"]];
  for (const [locale, name] of names) {
    const html = render({ locale, label: "크기" });
    assert.match(html, /<button [^>]*type="button"/, locale);
    assert.ok(html.includes(`aria-label="${name}"`), `${locale}: ${html}`);
    assert.ok(html.includes('aria-expanded="false"'), locale);
    assert.ok(!html.includes("info-tip__panel") && !html.includes("explanation text"), `${locale}: no panel while closed`);
    assert.ok(!html.includes("aria-controls"), `${locale}: nothing to control while closed`);
  }
});

test("describedById keeps the explanation reachable for aria-describedby while the panel is closed", async () => {
  const render = await renderer();
  const html = render({ locale: "ko", label: "크기", describedById: "size-help" });
  assert.match(html, /<span id="size-help" hidden="">explanation text<\/span>/);
});
