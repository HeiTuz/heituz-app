import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { insideDialog } from "../ui/src/lib/insideDialog.ts";
import { escapeLeavesSelect } from "../ui/src/components/library/selectModel.ts";

// insideDialog (plan v2 2.3-3): a key pressed inside an open dialog, modal surface, menu or listbox belongs to that surface.
// A target here is a chain of attribute maps, innermost first; closest() answers the way the DOM does for a list of [attr="value"] selectors.

type Attrs = Record<string, string>;
function target(...chain: Attrs[]) {
  const [self] = chain;
  const matches = (selector: string, attrs: Attrs) => selector.split(",").some((part) => {
    const found = /\[([\w-]+)="([^"]*)"\]/.exec(part.trim());
    return found !== null && attrs[found[1]!] === found[2];
  });
  return { attrs: self, closest: (selector: string) => chain.find((attrs) => matches(selector, attrs)) ?? null } as unknown as EventTarget;
}

describe("insideDialog", () => {
  it("recognises a dialog, an alert dialog and a modal surface", () => {
    assert.equal(insideDialog(target({ id: "field" }, { role: "dialog" })), true);
    assert.equal(insideDialog(target({ id: "field" }, { role: "alertdialog" })), true);
    assert.equal(insideDialog(target({ id: "field" }, { "aria-modal": "true" })), true);
  });

  it("recognises an open menu and a listbox", () => {
    assert.equal(insideDialog(target({ role: "menuitem" }, { role: "menu" })), true);
    assert.equal(insideDialog(target({ role: "option" }, { role: "listbox" })), true);
    assert.equal(insideDialog(target({ role: "listbox" })), true);
  });

  it("is false for a plain page element, a non-modal aria-modal and no target", () => {
    assert.equal(insideDialog(target({ role: "button" }, { role: "main" })), false);
    assert.equal(insideDialog(target({ "aria-modal": "false" })), false);
    assert.equal(insideDialog(null), false);
    assert.equal(insideDialog({} as EventTarget), false);
  });
});

describe("escapeLeavesSelect (library select mode)", () => {
  const escape = (node: EventTarget | null, defaultPrevented = false) => ({ key: "Escape", defaultPrevented, target: node });

  it("leaves select mode on a plain Escape in the grid", () => {
    assert.equal(escapeLeavesSelect(escape(target({ role: "button" }, { class: "library-grid" }))), true);
    assert.equal(escapeLeavesSelect(escape(null)), true);
  });

  it("does not leave select mode for another key, an Escape something took, or one inside a dialog, menu or listbox", () => {
    assert.equal(escapeLeavesSelect({ key: "Enter", defaultPrevented: false, target: null }), false);
    assert.equal(escapeLeavesSelect(escape(null, true)), false);
    assert.equal(escapeLeavesSelect(escape(target({ id: "x" }, { role: "dialog" }))), false);
    assert.equal(escapeLeavesSelect(escape(target({ role: "menuitem" }, { role: "menu" }))), false);
    assert.equal(escapeLeavesSelect(escape(target({ role: "option" }, { role: "listbox" }))), false);
  });
});
