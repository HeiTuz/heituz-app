import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

/**
 * A render error stays where it happened (F4). React calls an error boundary only while it draws in a browser, and this repo's tests have no DOM, so the behaviour on a page is
 * ui/e2e/node-layout.spec.ts; what is checked here is what does not need one: the pure decisions, the card a boundary leaves, and where the boundaries are put.
 */
const noCss: Plugin = { name: "no-css", setup(build) { build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })); } };

interface Module {
  resetKeysChanged(before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): boolean;
  errorLine(error: unknown): string;
  RenderBoundary: { getDerivedStateFromError(error: unknown): { failure: { error: unknown } | null } };
  markup(scope: string, label: string | undefined, error: unknown, floating?: boolean): string;
}

const load = () => loadUiModule<Module>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { RenderBoundary, RenderBoundaryFallback, errorLine, resetKeysChanged } from "./ui/src/components/RenderBoundary.tsx";
  export { RenderBoundary, errorLine, resetKeysChanged };
  export const markup = (scope, label, error, floating) => renderToStaticMarkup(createElement(RenderBoundaryFallback, { scope, label, error, onRetry() {}, floating }));
`, [noCss]);

test("a boundary tries its children again only when its keys changed", async () => {
  const { resetKeysChanged } = await load();
  const data = { a: 1 };
  assert.equal(resetKeysChanged(undefined, undefined), false);
  assert.equal(resetKeysChanged([data], [data]), false, "the same data is the same node");
  assert.equal(resetKeysChanged([data], [{ a: 1 }]), true, "new data is a new chance");
  assert.equal(resetKeysChanged(["node", false], ["node", true]), true);
  assert.equal(resetKeysChanged([1], [1, 2]), true, "a different number of keys is a change");
  assert.equal(resetKeysChanged(undefined, [1]), true);
});

test("the error is told as one short line", async () => {
  const { errorLine } = await load();
  assert.equal(errorLine(new Error("a\n  b")), "a b");
  assert.equal(errorLine("plain text"), "plain text");
  assert.equal(errorLine(new TypeError("")), "TypeError", "no message: the name of the error");
  const long = errorLine(new Error("x".repeat(500)));
  assert.ok(long.length <= 200 && long.endsWith("…"));
});

test("an error that is thrown while drawing is kept as the state of the boundary", async () => {
  const { RenderBoundary } = await load();
  const error = new Error("boom");
  assert.deepEqual(RenderBoundary.getDerivedStateFromError(error), { failure: { error } });
});

test("every scope leaves an alert card with a retry; the page and the screen also offer a reload, a panel or a node does not", async () => {
  const { markup } = await load();
  for (const scope of ["node", "panel", "screen"]) {
    const html = markup(scope, scope === "node" ? "n1" : undefined, new Error("boom"));
    assert.match(html, /role="alert"/);
    assert.match(html, new RegExp(`data-scope="${scope}"`));
    assert.match(html, /data-testid="render-boundary-retry"/);
    if (scope === "screen") assert.match(html, /data-testid="render-boundary-reload"/, "a screen whose lazy chunk failed to load can only recover by a reload");
    else assert.doesNotMatch(html, /render-boundary-reload/, `${scope} does not reload the page`);
  }
  const app = markup("app", undefined, new Error("boom"));
  assert.match(app, /data-testid="render-boundary-retry"/);
  assert.match(app, /data-testid="render-boundary-reload"/);
  assert.match(markup("node", "n1", new Error("boom")), /n1/, "the node's id is told");
  assert.match(markup("panel", undefined, new Error("boom"), true), /render-boundary--floating/);
});

test("each scope names what could not be drawn; the page's buttons are the dialogs' styled ones, the others' are the kit's (retry the primary, reload the secondary)", async () => {
  const { markup } = await load();
  const titleOf = (html: string) => /<h2[^>]*>([^<]*)<\/h2>/.exec(html)?.[1];
  const titles = ["app", "screen", "panel", "node"].map((scope) => titleOf(markup(scope, undefined, new Error("boom"))));
  assert.equal(new Set(titles).size, titles.length, `a screen is not called a panel: ${titles.join(" | ")}`);
  // The whole page is plain elements: when it fails the astryx layer may be what failed.
  const app = markup("app", undefined, new Error("boom"));
  assert.match(app, /<button[^>]*class="modal__btn[^"]*"[^>]*data-testid="render-boundary-retry"/);
  assert.match(app, /<button[^>]*class="modal__btn modal__btn--secondary"[^>]*data-testid="render-boundary-reload"/);
  assert.doesNotMatch(app, /astryx-/, "the page's card needs no astryx");
  for (const scope of ["screen", "panel", "node"]) {
    const html = markup(scope, undefined, new Error("boom"));
    assert.match(html, /astryx-empty-state/, `${scope}: the reason and the way to try again are an EmptyState`);
    assert.match(html, /<button[^>]*data-variant="primary"[^>]*data-testid="render-boundary-retry"/, `${scope}: the retry is the primary button`);
    if (/render-boundary-reload/.test(html)) assert.match(html, /<button[^>]*data-variant="secondary"[^>]*data-testid="render-boundary-reload"/);
  }
});

test("the card is plain markup: its text is not built into the component", async () => {
  const { markup } = await load();
  const html = markup("node", "n1", new Error("boom"));
  assert.doesNotMatch(html, /errorBoundary\./, "every key resolved to a text");
});

const read = (path: string) => readFileSync(path, "utf8");

test("every node kind of the canvas is drawn behind its own boundary", () => {
  const canvas = read("ui/src/components/NodeCanvas.tsx");
  const types = /const nodeTypes = \{([\s\S]*?)\n\};/.exec(canvas)?.[1];
  assert.ok(types, "nodeTypes is made once, outside the component");
  const entries = types.split(/[,\n]/).map((entry) => entry.trim()).filter((entry) => /^\w+:/.test(entry));
  assert.ok(entries.length >= 11, `${entries.length} node kinds`);
  for (const entry of entries) assert.match(entry, /:\s*(guardNode\(|Guarded\w+)/, `${entry} is not guarded`);
  assert.match(canvas, /const GuardedPromptNode = guardNode\(PromptWorkflowNode\)/);
  const guard = read("ui/src/components/node-canvas/guardNode.tsx");
  assert.match(guard, /scope="node"/);
  assert.match(guard, /resetKeys=\{\[props\.data\]\}/, "a node tries again when its data changes");
});

test("the page, the screen, the right panel and the canvas overlays each have a boundary", () => {
  assert.match(read("ui/src/main.tsx"), /<RenderBoundary scope="app"><App \/><\/RenderBoundary>/);
  assert.match(read("ui/src/App.tsx"), /<RenderBoundary scope="screen" resetKeys=\{\[uiMode, settingsOpen\]\}>/);
  assert.match(read("ui/src/components/RightPanel.tsx"), /<RenderBoundary scope="panel" resetKeys=\{\[activeTab, nodeMode\]\}>/);
  assert.match(read("ui/src/components/NodeCanvas.tsx"), /<RenderBoundary scope="panel" floating>/);
});

test("the page boundary is loaded with the app, so the sign-in screen does not carry the dictionaries", () => {
  const main = read("ui/src/main.tsx");
  assert.doesNotMatch(main, /import \{ RenderBoundary \}/, "not a static import of the entry");
  assert.match(main, /import\("\.\/components\/RenderBoundary"\)/);
});
