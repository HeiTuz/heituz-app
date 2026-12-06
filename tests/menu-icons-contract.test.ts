import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { touchLen } from "./_cssLength.ts";

const read = (path: string) => readFileSync(new URL(`../ui/src/${path}`, import.meta.url), "utf8");

// Owner approved 2026-11-04: menu icons moved to the Phosphor family (filled 256-unit frame).
test("menu icons share one decorative Phosphor frame", () => {
  const frame = read("components/icons/MenuIcons.tsx");
  assert.match(frame, /size = 18/);
  assert.match(frame, /viewBox="0 0 256 256"/);
  assert.match(frame, /fill="currentColor" stroke="none"/);
  assert.match(frame, /aria-hidden="true" focusable="false"/);
  assert.match(read("components/shell/railItems.tsx"), /<(?:PhosphorIcon|MenuIcon) name=/);
  assert.match(read("components/agent/AgentIcons.tsx"), /<(?:SharedMenuIcon|PhosphorIcon) name=/);
});

test("delete actions use a trash icon rather than a close glyph", () => {
  for (const path of ["GalleryImageTile.tsx", "SessionPicker.tsx", "assets/AssetsGrid.tsx", "assets/AssetsFolderTree.tsx"]) {
    const source = read(`components/${path}`);
    assert.match(source, /<MenuIcon name="trash" \/>/, path);
    assert.doesNotMatch(source, /["']×["']|>\s*×\s*</, path);
  }
});

test("settings and workflow concepts reuse the same menu geometry", () => {
  assert.match(read("components/shell/railItems.tsx"), /<MenuIcon name="settings"[\s/]/);
  assert.match(read("components/SettingsButton.tsx"), /<MenuIcon name="settings" \/>/);
  assert.match(read("components/shell/railItems.tsx"), /<MenuIcon name="workflow"[\s/]/);
  // A result's "to a new workflow" is the dictionary's `toWorkflowNew`, drawn with the same flow glyph (the tile's row names it only through the dictionary's icon).
  assert.match(read("lib/resultActions/catalog.ts"), /def\("toWorkflowNew", "flow-arrow"\)/);
  // The node studio tab rail picks Phosphor names directly. Its Workflow tab is the list of saved workflows, not the rail's workflow screen, so it
  // names a glyph of its own: the rail and the sidebar are two lists on one screen and may not share an icon (B7a, S2).
  assert.match(read("components/icons/MenuIcons.tsx"), /workflow: "flow-arrow"/);
  assert.doesNotMatch(read("components/node-canvas/NodeStudioSidebar.tsx"), /"flow-arrow"|"squares-four"|"sliders-horizontal"/);
});

test("session icon-only controls have explicit localized accessible names", () => {
  const source = read("components/SessionPicker.tsx");
  for (const key of ["newSessionTitle", "renameTitle", "deleteTitle"]) {
    assert.ok(source.includes(`aria-label={t("session.${key}")}`));
  }
});

test("narrow pointer viewports keep favorite and delete targets at 44px", () => {
  const css = read("styles/favorite-star.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 680px)"));
  assert.match(narrow, new RegExp(String.raw`\.favorite-star\.favorite-star \{ width: ${touchLen()}; height: ${touchLen()};`));
  assert.match(narrow, new RegExp(String.raw`\.assets-tile__delete, \.gallery__delete \{ min-width: ${touchLen()}; width: ${touchLen()}; height: ${touchLen()};`));
});
