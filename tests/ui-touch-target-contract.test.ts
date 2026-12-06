import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toPx, touchLen } from "./_cssLength.ts";

const STYLES = join(import.meta.dirname, "..", "ui", "src", "styles");
const read = (name: string) => readFileSync(join(STYLES, name), "utf8");

/** Selectors that must have a 44px ::after hit area. */
const AFTER_TARGETS = [
  { file: "composer-flow.css", selector: ".composer__prompt-chip-remove" },
  { file: "progress-composer.css", selector: ".composer__prompt-chip-remove" },
  { file: "canvas-annotations.css", selector: ".canvas-toolbar__button--split-menu" },
  { file: "viewer-workflow.css", selector: ".viewer-control-btn" },
  { file: "sidebar.css", selector: ".settings-button" },
  { file: "canvas-background-cleanup.css", selector: ".canvas-toolbar__zoom-button" },
  { file: "capability-facts.css", selector: ".capability-facts__more" },
  { file: "result-restore.css", selector: ".run-steps__dismiss" },
  { file: "result-restore.css", selector: ".composer__tray-origin" },
  { file: "result-restore.css", selector: ".gallery__parent" },
  { file: "result-restore.css", selector: ".history-strip__chain .gallery__chain-btn" },
];

/** Selectors with actual 44px dimensions. */
const SIZE_TARGETS = [
  { file: "assets-workspace.css", pattern: new RegExp(String.raw`width: ${touchLen()}; height: ${touchLen()}`), note: "asset-element-toggle" },
  { file: "agent-workspace-panels.css", pattern: new RegExp(String.raw`width: ${touchLen()}`), note: "agent-result-thumb--compact" },
  { file: "canvas-annotations.css", pattern: new RegExp(String.raw`input\[type="color"\][^}]*width: ${touchLen()}`), note: "color input" },
  { file: "control-shapes.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[^}]*\.ctl-select__trigger,[^}]*\.action-btn,[^}]*\.settings-action-btn,[^}]*\.option-btn,[^}]*\.ctl-duration__head \.option-btn\.ctl-duration__auto\s*\{\s*min-height:\s*${touchLen()}`), note: "the shared controls the app still draws itself (select, buttons, option button) on phones" },
  // The switch, toggle button and segmented control are astryx's: their phone height is a rule on the astryx classes, in the one file that may name them.
  { file: "ui-astryx-adapt.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[\s\S]*?\.astryx-switch-field\s*\{\s*min-height:\s*${touchLen()};\s*\}[\s\S]*?\.astryx-toggle-button\s*\{\s*min-height:\s*${touchLen()};\s*\}[\s\S]*?\.astryx-segmented-control-item\s*\{\s*min-height:\s*${touchLen()};\s*\}`), note: "switch, toggle button and segmented control segment on phones" },
  { file: "ui-astryx-adapt.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[\s\S]*?\.ui-info-tip > button\s*\{\s*min-width:\s*${touchLen()};\s*min-height:\s*${touchLen()}`), note: "the (i) button of an InfoTip on phones" },
  // The credit confirmation on a phone: the answers, the "Details" row and the exits of a block are 44px, and the confirm's words wrap instead of being cut off.
  { file: "run-plan-dialog.css", pattern: new RegExp(String.raw`\.run-plan__more > button,\s*\.run-plan \.run-plan__blocked button,\s*\.run-plan \.run-plan__exits button\s*\{\s*min-height:\s*${touchLen()}`), note: "the credit confirmation's details row and block exits on phones" },
  { file: "run-plan-dialog.css", pattern: /\.run-plan__actions > button span\s*\{\s*white-space:\s*normal;\s*overflow:\s*visible;\s*text-overflow:\s*clip/, note: "the credit confirmation's confirm wraps its words on phones, never an ellipsis" },
  // The common area of the shell (the continue chip, the notice) and the lost-connection band: kit buttons the phone rule above does not reach.
  { file: "ui-model-picker.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{\s*\.model-picker__control\s*\{\s*min-height:\s*${touchLen()};`), note: "the closed lane and model selects of the create form on phones" },
  { file: "ui-model-picker.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{\s*\.generation-summary__item\s*\{\s*min-height:\s*${touchLen()};`), note: "the footer summary's items, each a button that moves focus to its control, on phones" },
  { file: "ui-shell.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{\s*\.shell-chip--continue button,\s*\.shell-notice button\s*\{\s*min-height:\s*${touchLen()};\s*min-width:\s*${touchLen()}`), note: "the shell's continue chip and notice buttons on phones" },
  { file: "connection-status.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{\s*\.connection-status button\s*\{\s*min-height:\s*${touchLen()}`), note: "the reconnect button of the lost-connection band on phones" },
  // Every button on a workflow node (the footer's generate, branch and "..." among them) is 44px on a phone; the footer no longer draws its own delete button with a 44px hit area.
  { file: "workflow-node.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\) \{ \.image-node button, \.image-node select, \.image-node textarea, \.workflow-node button, \.workflow-node select \{ min-height: ${touchLen()}; min-width: ${touchLen()}; \} \}`), note: "the buttons on a workflow node on phones" },
  { file: "gallery-modal.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[^@]*\.gallery__chain-btn\s*\{\s*width:\s*${touchLen()};\s*height:\s*${touchLen()}`), note: "result chain buttons on phones" },
  { file: "ui-results.css", pattern: new RegExp(String.raw`\.result-actions__pending button\s*\{[^}]*min-height:\s*${touchLen()}`), note: "extend/edit cancel buttons in the result row" },
  { file: "ui-results.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{\s*\.result-actions button,\s*\.sequence-cell__actions button,[^{}]*\{\s*min-height:\s*${touchLen()}`), note: "the result row's and a sequence cell's buttons on phones" },
  { file: "ui-results.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[^@]*\.result-actions__offer button,\s*\.library-compare header button\s*\{\s*min-height:\s*${touchLen()}`), note: "the credit offer under a result (not inside the row) and the compare dialog's close on phones" },
  { file: "ui-results.css", pattern: new RegExp(String.raw`\.library-compare header button\s*\{\s*min-width:\s*${touchLen()}`), note: "the compare dialog's close is a 44px-wide target on phones" },
  { file: "library-viewer.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{\s*\.library-select-toggle,\s*\.library-selectbar button\s*\{\s*min-height:\s*${touchLen()}`), note: "the selection bar's buttons on phones" },
  // The photo editor's head on a phone (B8): the tool, zoom and sheet buttons are astryx buttons on the screen's own classes.
  { file: "photo-edit.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.photo-edit-editor__head button\s*\{\s*min-height:\s*${touchLen()};\s*min-width:\s*${touchLen()}`), note: "the photo editor's tool and zoom buttons on phones" },
  { file: "photo-edit.css", pattern: new RegExp(String.raw`\.photo-edit-editor__sheet-toggle\s*\{[^}]*min-height:\s*${touchLen()}`), note: "the photo editor's sheet toggle on phones" },
  // Talk to create: its phone rules follow the width the tab bar follows (800px), so nothing between a phone and a desktop is left with desktop-sized targets above a tab bar.
  // The 800px block is the last one in the file and holds a container query, so the patterns reach past an "@" inside it.
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-chat-header button,[^{}]*\{\s*min-width:\s*${touchLen()};\s*min-height:\s*${touchLen()}`), note: "talk-to-create header, viewer close and composer buttons on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-session-row__actions > button\s*\{\s*width:\s*${touchLen()};\s*height:\s*${touchLen()}`), note: "talk-to-create conversation row menu button on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-progress-card__stop,\s*\.agent-failure-card__actions button,\s*\.agent-message__note button,[^{}]*\{\s*min-height:\s*${touchLen()}`), note: "talk-to-create stop, retry, account and cancel buttons inside the conversation on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-result-actions__action,\s*\.agent-result-actions__more,\s*\.agent-edit-target,[^{}]*\{\s*min-height:\s*${touchLen()}`), note: "talk-to-create result buttons (under a result card and in the viewer) on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-settings \.ctl-select__trigger,\s*\.agent-settings__search\s*\{\s*min-height:\s*${touchLen()}`), note: "talk-to-create settings sheet controls on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-panel__head button,\s*\.agent-composer--locked button\s*\{\s*min-width:\s*${touchLen()};\s*min-height:\s*${touchLen()}`), note: "talk-to-create settings close and connect buttons on phones" },
  { file: "agent-compact.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[\s\S]*?\.agent-settings__advanced summary\s*\{\s*min-height:\s*${touchLen()}`), note: "talk-to-create settings sheet 'advanced' fold on phones" },
  // The create screen on a phone (B3b): the bar under the result opens the prompt sheet, the sheet's close button, and the preset details' buttons (a sheet there, too).
  { file: "ui-create.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{\s*\.create-basis__item > \*\s*\{\s*min-height:\s*${touchLen()};\s*\}\s*\.create-basis__item button\s*\{\s*width:\s*${touchLen()};\s*height:\s*${touchLen()}`), note: "the '... image basis' chip's row and its cross on phones" },
  { file: "ui-create.css", pattern: new RegExp(String.raw`\.create-bar__open\s*\{[^}]*min-height:\s*${touchLen()}`), note: "the create screen's 'edit the prompt' bar on phones" },
  { file: "ui-create.css", pattern: new RegExp(String.raw`\.create-sheet__close\s*\{[^}]*min-height:\s*${touchLen()}`), note: "the prompt sheet's close button on phones" },
  { file: "preset-feed.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{[^@]*\.preset-detail__btn,\s*\.preset-detail__source\s*\{\s*min-height:\s*${touchLen()}`), note: "the preset details' buttons on phones" },
  { file: "agent-viewer.css", pattern: new RegExp(String.raw`\.agent-stage__page\s*\{[^}]*width:\s*${touchLen()};\s*height:\s*${touchLen()}`), note: "talk-to-create viewer previous/next buttons" },
  // B5: the home screen's and the styles screen's buttons on a phone (astryx draws them 32 to 36px; these rules lift them).
  { file: "ui-home.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\)\s*\{\s*\.home-connect__action, \.home-account-balance, \.home-attention__all \{ min-height: ${touchLen()}; \}`), note: "the home account card's action, the balance button and the waiting-requests button on phones" },
  { file: "ui-home.css", pattern: new RegExp(String.raw`\.home-what__asset-link \{ min-height: ${touchLen()}; \}`), note: "the home asset generation link on phones" },
  { file: "styles-studio.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\) \{[\s\S]*\.styles-studio__primary \{ min-height: ${touchLen()}; \}`), note: "the styles screen's one button on phones" },
  { file: "styles-studio.css", pattern: new RegExp(String.raw`@media \(max-width: 800px\) \{[\s\S]*\.styles-studio__next button \{ min-height: ${touchLen()}; \}`), note: "the styles screen's result actions and their more-menu trigger on phones" },
  // The workflow screen's run bar (its astryx buttons and its selects) and the sidebar's tabs on a phone (B7a).
  { file: "node-studio-shell.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[\s\S]*?\.node-run-bar \.node-run-bar__row button\s*\{\s*min-height:\s*${touchLen()};\s*\}\s*\.node-run-bar \.ui-select__control\s*\{\s*min-height:\s*${touchLen()};`), note: "the run bar's buttons and selects on phones" },
  { file: "node-studio-shell.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[\s\S]*?\.node-studio-sidebar__panel button\s*\{\s*min-height:\s*${touchLen()}`), note: "the workflow sidebar panels' buttons (add a node, open or save a workflow) on phones" },
  { file: "assetgen-workspace.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[^@]*\.assetgen-project__actions button\s*\{\s*min-height:\s*${touchLen()}`), note: "the asset generation screen's new-project and search buttons on phones" },
  { file: "node-studio-shell.css", pattern: new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[\s\S]*?\.node-studio-sidebar__tab\s*\{[^}]*min-width:\s*${touchLen()};\s*height:\s*${touchLen()};`), note: "the workflow sidebar's tabs on phones" },
];

describe("ui-touch-target-contract", () => {
  for (const { file, selector } of AFTER_TARGETS) {
    it(selector + " in " + file + " has 44px ::after hit area", () => {
      const css = read(file);
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const afterRe = new RegExp(escaped + String.raw`::after[^}]*width:\s*${touchLen()}`);
      assert.ok(afterRe.test(css), selector + "::after should have width: 44px in " + file);
      const posRe = new RegExp(escaped + "\\s*\\{[^}]*position:\\s*relative");
      assert.ok(posRe.test(css), selector + " should have position: relative in " + file);
    });
  }

  for (const { file, pattern, note } of SIZE_TARGETS) {
    it(note + " has 44px actual dimensions", () => {
      const css = read(file);
      assert.ok(pattern.test(css), note + " should match " + pattern + " in " + file);
    });
  }

  it("the gallery delete button, hidden until hover, is also shown for keyboard focus", () => {
    const css = read("gallery-modal.css");
    assert.ok(/\.gallery__tile-wrap:focus-within \.gallery__delete[^{]*\{\s*opacity:\s*1/.test(css), "focus-within reveals the delete button");
    assert.ok(/\.gallery__delete:focus-visible/.test(css), "the button itself reveals on :focus-visible");
  });

  it("element-mention-chip has min-height 44px and remove button width 44px", () => {
    const css = read("element-mention.css");
    assert.ok(new RegExp(String.raw`min-height: ${touchLen()}`).test(css), "chip should have min-height: 44px");
    assert.ok(new RegExp(String.raw`element-mention-chip__remove[^}]*width: ${touchLen()}`).test(css), "remove should be 44px wide");
  });

  it("the create form's disclosure summaries (.form-detail > summary, .form-steps__summary) meet the 24px AA minimum", () => {
    const rule = read("form-run.css").match(/\.form-detail > summary,\s*\.form-steps__summary\s*\{([^}]*)\}/);
    assert.ok(rule, "the summaries share one rule");
    const height = rule[1]!.match(/min-height:\s*(\d+)px/);
    assert.ok(height && parseInt(height[1]!) >= 24, "summary min-height >= 24px");
  });

  it("the create tools and settings notes keep their folded summaries at the 24px AA minimum with a mouse too", () => {
    assert.match(read("create-workspace.css"), /\.create-workspace__tools summary \{[^}]*min-height: 24px;/);
    const settings = read("canvas-accordion.css");
    const desktop = settings.slice(0, settings.indexOf("@media (pointer: coarse), (max-width: 680px)"));
    assert.match(desktop, /details\.settings-row__microcopy > summary \{[^}]*min-height: 24px;/);
  });

  it("agent-session-row actions are at least 24px on both axes", () => {
    const css = read("agent-workspace.css");
    // The row's one action is its menu button; its own rule carries the size.
    const rule = css.match(/\.agent-session-row__actions > button \{([^}]*)\}/)?.[1] ?? "";
    const width = toPx(rule.match(/(?<![-\w])width:\s*([^;]+);/)?.[1] ?? "");
    const height = toPx(rule.match(/(?<![-\w])height:\s*([^;]+);/)?.[1] ?? "");
    assert.ok(width !== null && width >= 24, "session action width >= 24");
    assert.ok(height !== null && height >= 24, "session action height >= 24");
  });
});
