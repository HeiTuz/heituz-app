import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const cssBlock = (source: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\s*\\{[\\s\\S]*?\\}`).exec(source)?.[0] ?? "";
};

describe("create workspace header and prompt toolbar (SG-7, SG-8, SG-10)", () => {
  const workspace = read("ui/src/components/classic/CreateWorkspace.tsx");
  const header = read("ui/src/components/classic/CreateHeader.tsx");
  const output = read("ui/src/components/classic/CreateOutput.tsx");
  const inputs = read("ui/src/components/classic/CreateInputs.tsx");
  const toolbar = read("ui/src/components/composer/PromptComposerToolbar.tsx");
  const tray = read("ui/src/components/composer/ReferenceTray.tsx");
  const composerCss = read("ui/src/styles/progress-composer.css");
  const workspaceCss = read("ui/src/styles/create-workspace.css");

  it("names the screen with the rail's own name (nav.create) in the page header's h1, and switches result and style with the Segmented control", () => {
    assert.match(header, /<PageHeader[\s\S]*?title=\{t\("nav\.create"\)\}/);
    assert.match(workspace, /aria-labelledby=\{CREATE_TITLE_ID\}/);
    assert.match(workspaceCss, /\.create-workspace__header\s*\{/);
    assert.doesNotMatch(output, /aria-pressed/);
    assert.match(output, /<Segmented<CreateView>[\s\S]*?value=\{view\} onChange=\{next => void runLeaveGuarded\(\(\) => onView\(next\)\)\}/);
  });

  it("has no input toggle: the form is the column beside the result, and on a phone the sheet the bar opens", () => {
    for (const source of [workspace, header, output, inputs]) assert.doesNotMatch(source, /inputsCollapse|inputsExpand|create-workspace__input-toggle/);
    assert.doesNotMatch(workspaceCss, /input-toggle/);
  });

  it("keeps the header in the order it is drawn: the page header (title, then its actions), with no CSS order", () => {
    assert.ok(header.indexOf("<PageHeader") < header.indexOf("actions={"));
    assert.ok(header.indexOf("create-workflow-reason") < header.indexOf("openWorkflow"), "the reason is read before the button it explains");
    assert.doesNotMatch(workspaceCss, /\border:\s*\d/);
    assert.doesNotMatch(workspaceCss, /button\[aria-pressed/);
  });

  it("gives the MPW switch no section title of its own", () => {
    assert.match(inputs, /<FormSection id="form-mpw"><MpwToggle \/><\/FormSection>/);
  });

  it("keeps every tool and the storyboard toggle in one wrapping flex group", () => {
    assert.match(cssBlock(composerCss, ".composer__toolbar"), /display:\s*flex;\s*flex-wrap:\s*wrap/);
    assert.doesNotMatch(composerCss, /composer__storyboard-row/);
    const group = toolbar.slice(toolbar.indexOf('<div className="composer__toolbar">\n        {part'), toolbar.indexOf("MpwToggle />"));
    assert.match(group, /composer__tool--storyboard/);
    assert.match(toolbar, /t\("prompt\.attach"\)/);
    assert.match(group, /t\("prompt\.video"\)/);
  });

  it("shows the dashed add slot only once something is attached", () => {
    assert.match(tray, /if \(items\.length === 0\) return null;/);
  });
});
