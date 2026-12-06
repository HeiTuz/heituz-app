import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { touchLen } from "./_cssLength.ts";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("create workspace on a phone (SG-5, SG-9, Q25)", () => {
  const css = read("ui/src/styles/create-workspace.css");
  const phone = css.slice(css.indexOf("@media (max-width: 800px)"));

  it("keeps the last row above the tab bar and the preview strip", () => {
    assert.match(phone, /\.create-workspace \{ padding-bottom: calc\(var\(--mobile-nav-h\) \+ var\(--preview-banner-h, 0px\)\); \}/);
  });

  it("makes the screen's own controls 44px high, and the readiness button 44px wide", () => {
    const rule = new RegExp(String.raw`\.create-workspace :is\(([^)]*)\) \{ min-height: ${touchLen()}; \}`).exec(phone)?.[1] ?? "";
    for (const selector of [".ctl-select__trigger", ".action-btn", ".option-btn", ".composer__tool", ".multimode-toggle__button", ".generate-row__readiness", ".create-workspace__action", ".mpw-switch__toggle", ".web-search-toggle--label"]) {
      assert.ok(rule.includes(selector), selector);
    }
    assert.match(phone, new RegExp(String.raw`\.create-workspace :is\([^)]*summary[^)]*\) \{ min-height: ${touchLen()};`));
    assert.match(phone, new RegExp(String.raw`\.create-workspace \.generate-row \{ grid-template-columns: minmax\(0, 1fr\) ${touchLen()}; \}`));
  });

  it("shows the result alone and opens the form as a sheet from a bar under it (S4): the form is not in the page on a phone", () => {
    const workspace = read("ui/src/components/classic/CreateWorkspace.tsx");
    assert.match(workspace, /\{phone \? null : <CreateInputs submit=\{submit\} firstRun=\{firstRun\} placement="column" \/>\}\s*<CreateOutput[^>]*\/>\s*\{phone \? <PromptBar hasResult=\{hasResult\} open=\{sheetOpen\} onOpen=\{\(\) => setSheetOpen\(true\)\} \/> : null\}/);
    assert.match(workspace, /\{phone \? <PromptSheet hasResult=\{hasResult\} open=\{sheetOpen\} submit=\{submit\} firstRun=\{firstRun\} onClose=\{\(\) => setSheetOpen\(false\)\} \/> : null\}/);
    // Whoever asks for the cursor in the prompt (a variation, a restored setting, a style) is asking for the form: on a phone that opens the sheet.
    assert.match(workspace, /usePromptFocusRequest\(s => s\.pending\);/);
    // The same goes for a request for the generate button ("make it again with another model" ends there): the button is in the sheet, so the sheet opens.
    assert.match(workspace, /useGenerateFocusRequest\(s => s\.pending\);\s*useEffect\(\(\) => \{ if \(phone && \(promptWanted \|\| generateWanted\)\) setSheetOpen\(true\); \}, \[phone, promptWanted, generateWanted\]\);/);
    const sheet = read("ui/src/components/classic/CreatePromptSheet.tsx");
    assert.match(sheet, /<Sheet open=\{open\}/);
    assert.match(sheet, /<CreateInputs submit=\{submit\} firstRun=\{firstRun\} placement="sheet" \/>/);
  });

  it("puts the screen's bar above the tab bar and the preview strip, at 44px", () => {
    const create = read("ui/src/styles/ui-create.css");
    assert.match(create, /\.create-bar \{[^}]*position: sticky; bottom: calc\(var\(--mobile-nav-h\) \+ var\(--preview-banner-h, 0px\)\)/);
    assert.match(create, new RegExp(String.raw`\.create-bar__open \{[^}]*min-height: ${touchLen()}`));
    assert.match(create, new RegExp(String.raw`\.create-sheet__close \{[^}]*min-height: ${touchLen()}`));
  });

  it("closes the sheet and focuses the stage (without scrolling the page) on a phone, once the submit has really started", () => {
    const hook = read("ui/src/components/classic/useRevealOutput.ts");
    assert.match(hook, /PHONE_QUERY = "\(max-width: 800px\)"/);
    assert.match(hook, /watchRunStart\(useAppStore, \(\) => \{/);
    assert.doesNotMatch(hook, /scrollIntoView/);
    assert.match(hook, /stageRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    const workspace = read("ui/src/components/classic/CreateWorkspace.tsx");
    assert.match(workspace, /const stop = revealWhenStarted\(\(\) => \{ setView\("results"\); setSheetOpen\(false\); \}\);\s*void generate\(\)\.finally\(stop\);/);
    assert.match(read("ui/src/components/classic/CreateOutput.tsx"), /<div ref=\{stageRef\} className="create-workspace__stage" role="region" aria-label=\{t\("createWorkspace\.results"\)\} tabIndex=\{-1\}>/);
  });

  it("draws the stage's focus ring inset and only for keyboard focus", () => {
    assert.match(css, /\.create-workspace__stage:focus \{ outline: none; \}/);
    assert.match(css, /\.create-workspace__stage:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: -2px; \}/);
  });

  it("shows the same row on a phone: vary, edit, save and one more menu, which the kit draws as a sheet on a touch screen", () => {
    const actions = read("ui/src/components/ResultActions.tsx");
    // There is no second, shorter row for the phone: the row is the dictionary's, and the menu is the kit's adaptive one.
    assert.doesNotMatch(actions, /useIsMobile|ResultMenuLead|ResultChainButtons/);
    const row = read("ui/src/components/result/ResultActionRow.tsx");
    assert.match(row, /groups\.primary\.map/);
    assert.match(row, /groups\.secondary\.map/);
    assert.match(row, /<MoreMenu\b/);
    assert.match(read("ui/src/components/ui/Menu.tsx"), /presentation = useAnchorSupported\(\) \? "adaptive" : "bottom-sheet"|"adaptive"/);
    assert.match(read("ui/src/components/Canvas.tsx"), /<ResultActions onAfterDeleteFocus=\{restoreResultFocus\} compactOnPhone \/>/);
  });
});
