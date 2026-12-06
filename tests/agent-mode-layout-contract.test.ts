import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertMobileNavFitsTabs } from "./_cssLength.ts";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

describe("Agent Mode layout contract", () => {
  it("lays the screen out as the conversation beside its results, by window width alone", () => {
    const hook = readSource("ui/src/hooks/useAgentWorkspaceLayout.ts");
    const workspace = readSource("ui/src/components/agent/AgentWorkspace.tsx");
    const css = readSource("ui/src/styles/agent-workspace.css");

    // Which layout a width gets is run in tests/talk-create-stage2.test.ts; here: the hook asks that rule and nothing else.
    assert.match(hook, /resolveAgentLayout\(\{ width: windowWidth\(\) \}\)/);
    assert.match(workspace, /useAgentWorkspaceLayout/);
    assert.doesNotMatch(workspace, /panePreference/);
    // The conversation is 420-520px wide and the results take the rest; alone, the conversation takes the screen.
    assert.match(css, /\.agent-workspace--two-pane\s*\{\s*grid-template-columns: clamp\(420px, [^,]+, 520px\) minmax\(0, 1fr\);/);
    assert.match(css, /\.agent-workspace\s*\{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/);
    // Two regions only: no thumbnail rail column and no tools column.
    assert.doesNotMatch(css, /agent-rail|agent-right-sidebar|tools-docked/);
  });

  it("does not have pane switcher or sidebar collapse toggle", () => {
    const header = readSource("ui/src/components/agent/AgentChatHeader.tsx");
    const css = readSource("ui/src/styles/agent-workspace.css");

    assert.doesNotMatch(header, /AgentPaneToggle/);
    assert.doesNotMatch(header, /UIModeSwitch/);
    assert.doesNotMatch(header, /onToggleSidebar/);
    assert.doesNotMatch(css, /agent-workspace--collapsed/);
  });

  it("reserves the fixed mobile tab bar strip so the composer send button stays clickable", () => {
    const css = readSource("ui/src/styles/agent-workspace.css");
    const navRailCss = readSource("ui/src/styles/nav-rail.css");

    // The mobile tab bar is fixed to the bottom of the viewport and paints above
    // the workspace, so a full-height agent workspace would hide the composer's
    // send button behind the nav icons and make submit unclickable.
    assert.match(navRailCss, /\.nav-rail--mobile\s*\{[\s\S]*?position:\s*fixed[\s\S]*?bottom:\s*0/);
    assert.match(navRailCss, /\.nav-rail--mobile\s*\{[\s\S]*?z-index:\s*160/);
    // The bar's own height (--mobile-nav-h, which carries the safe area) and the offline preview's strip above it.
    assertMobileNavFitsTabs(navRailCss, assert.equal);
    assert.match(
      css,
      /\.app\[data-ui-mode="agent"\]\[data-mobile="1"\] \.agent-workspace\s*\{[\s\S]*?height:\s*calc\(100dvh - var\(--mobile-nav-h\) - var\(--preview-banner-h, 0px\)\)/,
      "agent mode must subtract the mobile tab bar height from the workspace height",
    );
  });
});
