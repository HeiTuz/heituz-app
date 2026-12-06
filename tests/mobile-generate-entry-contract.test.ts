import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { readSourceTree } from "./_readTree.mjs";

const controls = readFileSync("ui/src/components/GenerationControlsPanel.tsx", "utf8");
const rightPanel = readFileSync("ui/src/components/RightPanel.tsx", "utf8");
const css = readSourceTree("ui/src/index.css");

// The phone's top bar and compose sheet were never drawn (the bar's own condition excluded every screen App mounted it on), so the
// generation entry on a phone is the create form itself. What is left to keep: the controls panel the right panel shows is one component.
test("the phone has no separate generate entry: the top bar and the compose sheet are gone", () => {
  assert.equal(existsSync("ui/src/components/MobileAppBar.tsx"), false);
  assert.equal(existsSync("ui/src/components/MobileComposeSheet.tsx"), false);
});

test("the generation controls are one component, and the right panel stays off a phone", () => {
  assert.match(controls, /export function GenerationControlsPanel/);
  assert.match(rightPanel, /<GenerationControlsPanel \/>/, "desktop right panel should reuse the same controls component");
  assert.match(css, /@media \(max-width:\s*800px\)[\s\S]*\.right-panel\s*\{[\s\S]*display:\s*none/);
});
