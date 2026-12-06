import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * U6 — starting from a template reads as what it does. The three start cards carry their description on the card itself, the
 * built-in template shows a plain name, the picker opens a card on double click or Enter, and the canvas hint describes the
 * node chooser the handle drag actually opens.
 */

const read = (path: string) => readFileSync(path, "utf8");
const locale = (name: string) => JSON.parse(read(`ui/src/i18n/${name}.json`)) as Record<string, any>;
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

const pickerSource = read("ui/src/components/node-canvas/NodeTemplatePicker.tsx");
const emptyStateSource = read("ui/src/components/node-canvas/NodeCanvasEmptyState.tsx");
const bannerSource = read("ui/src/components/node-canvas/FormGraphBanner.tsx");

interface Rendered {
  matches(template: Record<string, unknown>, query: string): boolean;
  emptyState(props: Record<string, unknown>): string;
}

// `matches` is pure: the picker is bundled only to reach it, and the empty state is rendered to static markup.
const load = () => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { matches } from "./ui/src/components/node-canvas/NodeTemplatePicker";
  import { NodeCanvasEmptyState } from "./ui/src/components/node-canvas/NodeCanvasEmptyState";
  export { matches };
  export const emptyState = (props) => renderToStaticMarkup(createElement(NodeCanvasEmptyState, { onStartBlank() {}, onOpenTemplates() {}, onResumeRecent: async () => {}, ...props }));`);

describe("U6a — start-from-template copy and behavior", () => {
  it("drops the internal basic-image version from the built-in template's name in every locale", () => {
    for (const name of LOCALES) {
      const value = locale(name).nodeStudio.templates.basicImage.name as string;
      assert.ok(value.trim().length > 0, `${name} basicImage.name is empty`);
      assert.doesNotMatch(value, /basic-image/i, `${name} basicImage.name still names the internal template`);
      assert.doesNotMatch(value, /\bv\d+\b/, `${name} basicImage.name still carries a version`);
    }
    assert.equal(locale("ko").nodeStudio.templates.basicImage.name, "기본 이미지");
  });

  it("says a blank canvas starts with one image generation node", () => {
    for (const name of LOCALES) {
      const value = locale(name).nodeStudio.empty.blankDescription as string;
      assert.ok(value.trim().length > 0, `${name} blankDescription is empty`);
    }
    assert.match(locale("ko").nodeStudio.empty.blankDescription, /이미지 생성 노드/);
    assert.match(locale("en").nodeStudio.empty.blankDescription, /image generation node/i);
  });

  it("describes the handle drag as picking the node to connect to, and keeps the delete notice", () => {
    const ko = locale("ko").nodeCanvas.hint as string;
    assert.doesNotMatch(ko, /분기|브랜치/);
    assert.match(ko, /핸들을 빈 곳으로 끌면 이어 붙일 노드를 고릅니다\./);
    assert.match(ko, /Delete 또는 Backspace/, "the delete notice stays");
    for (const name of LOCALES) {
      const value = locale(name).nodeCanvas.hint as string;
      assert.match(value, /Delete|Backspace|删除|刪除|삭제/, `${name} hint keeps the delete notice`);
      if (name === "en") assert.doesNotMatch(value, /branch/i);
    }
  });

  it("announces the template a new workflow was opened from, with the name filled in", () => {
    for (const name of LOCALES) {
      const value = locale(name).nodeStudio.templates.openedNew as string;
      assert.equal(typeof value, "string", `${name} openedNew must be a string`);
      assert.match(value, /\{name\}/, `${name} openedNew must interpolate the template name`);
    }
  });

  it("searches templates by description as well as name and tags", async () => {
    const ui = await load();
    const template = { id: "t", name: "Seeded", description: "a harbour at dusk", source: "seed", tags: ["night"] };
    assert.equal(ui.matches(template, "harbour"), true);
    assert.equal(ui.matches(template, "HARBOUR"), true);
    assert.equal(ui.matches(template, "seeded"), true);
    assert.equal(ui.matches(template, "night"), true);
    assert.equal(ui.matches(template, "sunrise"), false);
    assert.doesNotMatch(pickerSource, /\[template\.name, \.\.\.template\.tags\]/, "the old name-and-tags-only filter must be gone");
  });

  it("shows each start choice's description inside the card and drops the duplicate title tooltip", async () => {
    const ui = await load();
    const html = ui.emptyState({ hasRecentGraph: false });
    assert.match(html, /class="node-empty-state__choice-description"/);
    assert.doesNotMatch(emptyStateSource, /title=\{description\}/, "the description must not also be a tooltip");
    assert.doesNotMatch(html, /class="node-empty-state__choice"[^>]*title=/, "no choice carries a title tooltip");
    // The recent card is disabled and shows its own reason as a line of card text (the dictionary value, whatever the locale).
    assert.match(emptyStateSource, /description=\{t\(hasRecentGraph \? "nodeStudio\.empty\.recentDescription" : "nodeStudio\.empty\.recentUnavailable"\)\}/);
    assert.ok(html.includes(`>${locale("ko").nodeStudio.empty.recentUnavailable}</span>`), "the recent card shows its reason as card text");
  });

  it("opens a card on double click or Enter while a single click still only selects it", () => {
    assert.match(pickerSource, /onDoubleClick=\{onOpen\}/);
    assert.match(pickerSource, /event\.key === "Enter"[\s\S]*onSelect\(\); onOpen\(\);/);
    assert.match(pickerSource, /onOpen\(\): void;/);
    assert.match(pickerSource, /setSelectedId\(template\.id\); void onCopy\(template\)/);
    // Every section's cards pass the open handler, so the built-in, user and seed lists all open the same way.
    assert.equal(pickerSource.match(/onOpen=\{\(\) => open\(template\)\}/g)?.length, 3);
  });

  it("keeps the form banner quiet for the canvas a built-in template just opened, until it is edited", () => {
    assert.match(bannerSource, /quiet\?: FormBannerQuiet \| null/);
    assert.match(bannerSource, /quietHolds\(quiet, sessionId, \{ nodes, edges \}\)/);
    assert.match(bannerSource, /if \(quiet && !holds\) onQuietEnd\?\.\(\)/, "the first edit or session change ends the quiet for good");
    assert.match(bannerSource, /if \(!banner \|\| \(banner === "same" && holds\)\) return null/);
    assert.match(read("ui/src/components/node-canvas/NodeStudioOverlays.tsx"), /<FormGraphBanner quiet=\{studio\.bannerQuiet\} onQuietEnd=\{studio\.endBannerQuiet\} \/>/);
    assert.match(read("ui/src/components/node-canvas/useNodeTemplateController.ts"), /setBannerQuiet\(quietOf\(opened\.activeSessionId, \{ nodes: opened\.graphNodes, edges: opened\.graphEdges \}\)\)/);
  });

  it("opens one template at a time and keeps the footer button off while one is opening", () => {
    const controller = read("ui/src/components/node-canvas/useNodeTemplateController.ts");
    assert.match(controller, /if \(opening\.current\) return;\s*opening\.current = true;\s*try \{ await copyTemplate\(template\); \} finally \{ opening\.current = false; \}/);
    assert.match(controller, /copyTemplate: copyTemplateOnce/, "every open goes through the lock");
    assert.match(pickerSource, /className="node-template-picker__copy" disabled=\{!selected \|\| loading\}/);
  });

  it("shows the opened-template notice only in the session it was about", () => {
    const studio = read("ui/src/components/node-canvas/useNodeStudioController.ts");
    assert.match(studio, /status: statusSession === null \|\| statusSession === activeSessionId \? status : ""/);
    assert.match(studio, /setStatus\(message\); setStatusSession\(useAppStore\.getState\(\)\.activeSessionId\)/);
  });
});
