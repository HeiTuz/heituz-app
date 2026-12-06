import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The rail and the library screen (library unification, L1): every enabled screen is a button on the rail itself, with no
 * disclosure that hides some of them, the build flags that switch screens off still hide them, and the library is the one
 * screen of the generated results and the shelf.
 */

interface Rendered {
  setState(patch: Record<string, unknown>): void;
  rail(): string;
  shelf(): string;
}

async function load(buildEnv = "{}"): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { NavRail } from "./ui/src/components/NavRail.tsx";
    import { LibraryShell } from "./ui/src/components/library/LibraryShell.tsx";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const rail = () => renderToStaticMarkup(createElement(NavRail));
    export const shelf = () => renderToStaticMarkup(createElement(LibraryShell, { nav: "nav-body", info: "info-panel" }, "stage-body"));`, [], buildEnv);
}

/** The rail's own names, read from the dictionary the stand-in store renders with (ko). */
const nav = JSON.parse(readFileSync(new URL("../ui/src/i18n/ko.json", import.meta.url), "utf8")).nav as Record<string, string>;

/** The rail's screens and settings by name. The account item (its name carries the state of the connection) is the shell's, not a screen. */
const labelsOf = (html: string): string[] => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((match) => match[1]!).filter((label) => !label.startsWith("계정"));

test("every enabled screen is a button on the rail, with no disclosure hiding any of them", async () => {
  const view = await load();
  const html = view.rail();
  assert.doesNotMatch(html, /<details|<summary/);
  assert.deepEqual(labelsOf(html), ["홈", "만들기", "스타일", nav.agent, "편집", "라이브러리", "워크플로", "설정"]);
});

test("the library button is the current page on the library screen, whichever tab it is on", async () => {
  const view = await load();
  view.setState({ uiMode: "library", libraryTab: "assets" });
  const html = view.rail();
  assert.match(html, /<button[^>]*aria-label="라이브러리"[^>]*aria-current="page"/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
});

test("a product build that switches the agent and the workflow off leaves them off the rail", async () => {
  const view = await load('{"VITE_IMGGEN2_AGENT_MODE":"0","VITE_IMGGEN2_NODE_MODE":"0"}');
  assert.deepEqual(labelsOf(view.rail()), ["홈", "만들기", "스타일", "편집", "라이브러리", "설정"]);
});

test("the library frame has places for the tabs, the stage and the information, and a strip only when one is given", async () => {
  const view = await load();
  view.setState({ libraryPanels: { nav: true, info: true } });
  const html = view.shelf();
  assert.match(html, /class="library library--info"/);
  assert.match(html, /role="tablist"/);
  assert.equal(html.match(/role="tab"/g)?.length, 2);
  // The tabs are the kit's: each is found by its test id, and names the panel it opens.
  assert.match(html, /data-testid="library-tab-results"[^>]*role="tab"/);
  assert.match(html, /data-testid="library-tab-trash"[^>]*role="tab"/);
  assert.equal(html.match(/aria-controls="library-panel"/g)?.length, 2);
  assert.doesNotMatch(html, /library-tab-assets|보관함/);
  assert.match(html, /role="tabpanel"[^>]*>stage-body</);
  assert.match(html, /info-panel/);
  assert.doesNotMatch(html, /library__strip/);
});
