import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("work settings uses form dismissal and lets an unchanged draft close", async () => {
  const view = await loadUiModule<{ purpose: string; escaped: boolean }>(`
    import { Children, createElement, isValidElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { WorkSettingsPopup } from "./ui/src/components/WorkSettingsPopup";
    import { Modal } from "./ui/src/components/ui";
    export let escaped = false;
    let modal;
    function Capture() {
      const tree = WorkSettingsPopup({ first: false, onClose() { escaped = true; }, onBack() {}, onSaved() {} });
      modal = Children.toArray(tree.props.children).find(child => isValidElement(child) && child.type === Modal);
      modal.props.onClose("escape");
      return null;
    }
    renderToStaticMarkup(createElement(Capture));
    export const purpose = modal.props.purpose;
  `);
  assert.equal(view.purpose, "form", "the shared form policy blocks accidental backdrop dismissal");
  assert.equal(view.escaped, true, "a clean draft still closes normally");
});
