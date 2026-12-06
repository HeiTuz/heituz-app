import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The undo toast of a removal from the "needs a check" list is drawn over the sheet it is usually pressed in (the sheet is fixed to the right edge
 * and the toast sits in the bottom right corner), and under the dialogs. Read from the stylesheets: the last z-index each selector's own rule sets.
 */
const css = (file: string) => readFileSync(`ui/src/styles/${file}`, "utf8");
function zIndexOf(source: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const values = [...source.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))]
    .flatMap((rule) => [...(rule[1] ?? "").matchAll(/z-index:\s*(\d+)/g)].map((match) => Number(match[1])));
  const value = values.at(-1);
  assert.ok(value !== undefined, `${selector} sets a z-index`);
  return value;
}

test("the undo toast of a removal lies over the needs-a-check sheet and under the dialogs", () => {
  const toast = zIndexOf(css("toast-modal.css"), ".hold-undo-toast");
  const sheet = zIndexOf(css("hold.css"), ".hold-center");
  // The dialog that asks before a removal (and every run-plan question) is the run-plan dialog, a Modal: a native dialog in the top layer, which no
  // app z-index can pass, so the toast is under it without a number to compare.
  const dialog = readFileSync(new URL("../ui/src/components/run-plan/RunPlanDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /<Modal\b/, "the run-plan dialog is the Modal primitive (top layer)");
  assert.doesNotMatch(css("run-plan-dialog.css"), /z-index/, "and sets no z-index of its own for the toast to compete with");
  assert.ok(toast > sheet, `toast ${toast} over sheet ${sheet}`);
});
