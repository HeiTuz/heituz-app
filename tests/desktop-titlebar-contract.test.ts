import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { touchLen } from "./_cssLength.ts";

// Contract for the integrated titlebar (Codex-style): no separate titlebar
// WebContentsView, macOS traffic lights share the UI's own 40px top row, and
// the served web UI gets only a minimal preload bridge.
const root = dirname(dirname(fileURLToPath(import.meta.url)));

function src(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("integrated titlebar", () => {
  it("removes the separate titlebar WebContentsView and its page", () => {
    const windows = src("desktop/lib/windows.mjs");
    assert.equal(existsSync(join(root, "desktop/lib/titlebar.mjs")), false);
    assert.equal(existsSync(join(root, "desktop/pages/titlebar.html")), false);
    assert.equal(existsSync(join(root, "desktop/pages/titlebar.js")), false);
    assert.ok(!windows.includes("WebContentsView"), "main window must render the UI in its own webContents");
  });

  it("keeps hiddenInset and centers traffic lights in the UI's top row", () => {
    const windows = src("desktop/lib/windows.mjs");
    assert.ok(windows.includes('"hiddenInset"'), "macOS must keep the hidden title bar");
    const pos = windows.match(/TRAFFIC_LIGHT_POSITION = \{ x: (\d+), y: (\d+) \}/);
    assert.ok(pos, "TRAFFIC_LIGHT_POSITION must stay a pinned literal");
    const [x, y] = [Number(pos[1]), Number(pos[2])];

    const css = src("ui/src/styles/top-strip.css");
    // Both are divided by the page zoom so ⌘−/⌘+ cannot slide the row off the lights.
    const row = css.match(/--chrome-top-h:\s*calc\((\d+)px \/ var\(--chrome-zoom, 1\)\)/);
    const inset = css.match(/\.app--macos \{ --tl-inset: calc\((\d+)px \/ var\(--chrome-zoom, 1\)\); \}/);
    assert.ok(row && inset, "top-strip.css must pin --chrome-top-h and the macOS --tl-inset");
    assert.ok(src("ui/src/App.tsx").includes("syncDesktopChromeZoom()"),
      "App must publish --chrome-zoom for the zoom-independent title row");
    assert.ok(css.includes(".panel-top"), "the mirrored right-panel strip must exist");
    assert.ok(/\.panel-top \{[^}]*height: var\(--chrome-top-h\)/s.test(css),
      ".panel-top must share the same row height as the left strip");
    const rowH = Number(row[1]);
    // Traffic lights are ~12-14px tall: y is their TOP edge, so centering them
    // in the row means y + ~7 == rowH / 2. Bound generously, pin the row math.
    assert.ok(y >= Math.floor(rowH / 2) - 8 && y <= Math.floor(rowH / 2),
      `trafficLightPosition.y=${y} does not center a ~14px cluster in the ${rowH}px strip`);
    assert.ok(x >= 8 && x <= 24, `trafficLightPosition.x=${x} drifts from the left corner`);
    assert.equal(Number(inset[1]), 80, "macOS strip inset must cover the traffic-light cluster");
  });

  it("shares the same 40px row with overlay caption buttons on Windows", () => {
    const windows = src("desktop/lib/windows.mjs");
    // Only Windows hides the native caption and overlays min/max/close into the
    // web strip; Linux keeps the native default frame (overlay unverified there).
    assert.ok(/titleBarStyle: process\.platform === "darwin" \? "hiddenInset" : process\.platform === "win32" \? "hidden" : "default"/.test(windows),
      "only win32 may drop the native caption; other non-mac stays on the default frame");
    assert.ok(windows.includes('process.platform === "win32" ? { titleBarOverlay: TITLE_BAR_OVERLAY, autoHideMenuBar: true } : {}'),
      "titleBarOverlay and the auto-hidden menu bar must be win32-only");
    const overlay = windows.match(/TITLE_BAR_OVERLAY = \{ height: (\d+), color: "(#[0-9a-fA-F]+)", symbolColor: "(#[0-9a-fA-F]+)" \}/);
    assert.ok(overlay, "Windows main window needs a pinned titleBarOverlay literal");
    assert.ok(windows.includes("autoHideMenuBar: true"),
      "the native menu bar must not render a second row (Alt still reveals it)");

    const loading = src("desktop/pages/loading.css");
    assert.ok(!loading.includes('data-platform="linux"'),
      "loading page keeps its native frame on Linux — no drag strip there");

    const css = src("ui/src/styles/top-strip.css");
    const row = css.match(/--chrome-top-h:\s*calc\((\d+)px \/ var\(--chrome-zoom, 1\)\)/);
    const inset = css.match(/\.app--windows \{ --wc-inset: calc\((\d+)px \/ var\(--chrome-zoom, 1\)\); \}/);
    assert.ok(row && inset, "top-strip.css must pin --chrome-top-h and the Windows --wc-inset");
    assert.equal(Number(overlay[1]), Number(row[1]),
      "overlay height must equal the web strip's row height");
    assert.ok(Number(inset[1]) >= 46 * 3,
      `--wc-inset=${inset[1]} must clear the 3 caption buttons (~46px each)`);
    assert.ok(/\.app--windows \.panel-top \{[^}]*var\(--wc-inset\)/s.test(css),
      "the right-strip toggle must sit clear of the overlay buttons");
    assert.ok(css.includes("app--settings-open:not(.app--windows) .panel-top"),
      "on Windows .panel-top must stay mounted as the drag surface under the overlay");

    assert.ok(src("ui/src/App.tsx").includes('" app--windows"'),
      "App must tag the windows desktop shell like app--macos");
    const shell = src("ui/src/lib/desktopShell.ts");
    assert.ok(shell.includes('platform === "win32"'),
      "desktopShell must expose a Windows check off the bridge platform");
  });

  it("keeps sidebar-less workspaces and the node toolbar clear of the strip", () => {
    const css = src("ui/src/styles/top-strip.css");
    assert.ok(
      new RegExp(String.raw`\.app--rp-collapsed \.node-canvas \.node-studio-toolbar \{[^}]*margin-right: calc\(15px \+ ${touchLen()} \+ var\(--wc-inset\)\)`, "s").test(css),
      "the node canvas toolbar must clear the floating panel toggle when collapsed",
    );
  });

  it("keeps the collapsed rail the browser's width in the macOS window and clears the strip with the shared tokens", () => {
    const shell = src("ui/src/styles/ui-shell.css");
    // The lights and the toggle reach past the 48px rail into the screen; the rail itself is not widened for them.
    assert.ok(!/app--macos[^{}]*\{[^}]*--nav-rail-w/.test(shell), "no macOS override of --nav-rail-w");
    assert.ok(/--chrome-strip-clear:\s*max\(0px, calc\(var\(--chrome-strip-w\) - var\(--nav-rail-w\)\)\)/.test(shell),
      "--chrome-strip-clear is how far the strip reaches past the rail");
    assert.ok(/--chrome-head-inset:\s*calc\(var\(--chrome-strip-clear\) \+ var\(--sp-2\)\)/.test(shell), "--chrome-head-inset is the clear plus a gap");
    assert.ok(/--chrome-head-drop:\s*min\(/.test(shell), "--chrome-head-drop is 0 wherever the strip clears");
    assert.ok(/--chrome-head-drop:[^;]*var\(--tl-inset\)/.test(shell), "only the traffic lights push a page down, not the update button's few px");
    // Every screen whose head sits in the top-left corner reads the tokens; none keeps a number of its own.
    const readers: Record<string, string[]> = {
      "agent-workspace.css": ["--chrome-head-inset"], "create-workspace.css": ["--chrome-head-inset"],
      "photo-edit.css": ["--chrome-head-inset", "--chrome-head-drop"], "studio-home.css": ["--chrome-head-drop"],
      "canvas-workspace-shell.css": ["--chrome-head-inset"], "node-studio-shell.css": ["--chrome-head-drop"],
    };
    for (const [file, tokens] of Object.entries(readers)) {
      const css = src(`ui/src/styles/${file}`);
      for (const token of tokens) assert.ok(css.includes(`var(${token})`), `${file} reads ${token}`);
    }
    assert.ok(!src("ui/src/styles/agent-workspace.css").includes("var(--chrome-strip-w) - var(--nav-rail-w)"),
      "the agent header uses the shared token, not its own subtraction");
  });

  it("exposes only a minimal bridge to the served UI", () => {
    const preload = src("desktop/preload.cjs");
    const served = preload.slice(preload.indexOf("} else {"));
    const shared = preload.slice(preload.indexOf("const appSettingsBridge"), preload.indexOf("\n};", preload.indexOf("const appSettingsBridge")));
    assert.ok(served.includes('"desktop:open-settings"'), "served UI needs the settings button");
    // Settings > Desktop app (B6, approved Q1): the native settings window's items reach the app window through one shared object.
    assert.ok(served.includes("...appSettingsBridge"), "served UI gets the app settings bridge");
    for (const ch of [
      "desktop:settings:text", "desktop:open-app", "desktop:open-generated", "desktop:close-self",
      "desktop:open-in-browser", "desktop:quit", "desktop:tray:snapshot", "desktop:tray:hide", "desktop:tray:visibility",
    ]) {
      assert.ok(!served.includes(ch), `served UI must not reach ${ch}`);
      assert.ok(!shared.includes(ch), `the shared settings bridge must not carry ${ch}`);
    }
  });

  it("gates served-UI ipc channels on the local server origin", () => {
    const ipc = src("desktop/lib/ipc.mjs");
    assert.ok(ipc.includes("isLocalServerUrl(url, supervisor.url)"),
      "allowServed must compare the sender origin (scheme+host+port) with the local server");
    assert.ok(ipc.includes('handle("desktop:open-settings", () => actions.openSettings(), { allowServed: true })'));
    /** The handle(...) call of a channel, up to the next top-level handle( (a handler can span lines). */
    const channelBlock = (ch: string) => {
      const start = ipc.indexOf(`handle("${ch}"`);
      assert.ok(start >= 0, `${ch} is registered`);
      const next = ipc.indexOf("\n  handle(", start + 1);
      return ipc.slice(start, next < 0 ? undefined : next);
    };
    // the app settings (B6) are served-UI channels; the rest of the shell stays file://-only
    for (const ch of [
      "desktop:status", "desktop:settings:get", "desktop:settings:save", "desktop:settings:pending", "desktop:settings:claim-open", "desktop:info",
      "desktop:phone:get", "desktop:phone:set", "desktop:phone:rotate", "desktop:phone:copy",
      "desktop:server:restart", "desktop:server:use-bundled", "desktop:open-logs", "desktop:open-config-dir",
    ]) assert.ok(channelBlock(ch).includes("allowServed: true"), `${ch} is an app settings channel`);
    for (const ch of [
      "desktop:settings:text", "desktop:quit", "desktop:open-in-browser", "desktop:open-app", "desktop:open-generated",
      "desktop:tray:snapshot", "desktop:tray:hide", "desktop:close-self",
    ]) assert.ok(!channelBlock(ch).includes("allowServed"), `${ch} must remain file://-only`);
  });
});
