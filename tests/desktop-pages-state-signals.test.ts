import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The helper windows (loading, tray, desktop settings) show server state with a dot. Colour alone must not carry it:
// each state has its own shape, and the chromatic values live in :root --state-* tokens until P5 turns them grey.
const read = (name: string) => readFileSync(new URL(`../desktop/pages/${name}`, import.meta.url), "utf8");
const css = (name: string) => read(name).replace(/\/\*[\s\S]*?\*\//g, "");
const rootBlock = (source: string) => [...source.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
const rest = (source: string) => source.replace(/:root\s*\{[^}]*\}/g, "");
const COLOUR = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;

describe("desktop helper window state signals", () => {
  it("keeps colour literals out of rule bodies; the state values sit in :root tokens", () => {
    for (const name of ["desktop.css", "tray.css", "loading.css"]) {
      const lines = rest(css(name)).split("\n").filter((line) => COLOUR.test(line) && !/#fff\b|rgba\(255, 255, 255/.test(line));
      assert.deepEqual(lines, [], `${name}: a state colour literal sits in a rule`);
    }
    const tokens = rootBlock(css("desktop.css"));
    for (const token of ["--state-success", "--state-warning", "--state-error"]) assert.match(tokens, new RegExp(`${token}:`));
    assert.doesNotMatch(css("desktop.css") + css("tray.css") + css("loading.css"), /--danger|--ok\b/);
  });

  it("tells running, starting, error and stopped apart by shape in the settings dot and the tray dot", () => {
    const desktop = css("desktop.css");
    const tray = css("tray.css");
    const rule = (source: string, selector: string) => source.match(new RegExp(`${selector.replace(/[.\[\]"()=:]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    const dot = { running: rule(desktop, ".dot.running"), starting: rule(desktop, ".dot.starting"), error: rule(desktop, ".dot.error"), stopped: rule(desktop, ".dot") };
    assert.match(dot.running, /background: var\(--state-success\)/);
    assert.match(dot.starting, /border: 2px solid var\(--state-warning\)/);
    assert.match(dot.error, /border-radius: 2px/);
    assert.match(dot.stopped, /dashed/);
    const before = (state: string) => rule(tray, `.tray__status[data-state="${state}"]::before`);
    assert.match(before("running"), /background: var\(--state-success\)/);
    assert.match(before("starting"), /border: 2px solid/);
    assert.match(before("error"), /border-radius: 2px/);
    assert.match(rule(tray, ".tray__status::before"), /dashed/);
  });

  it("pulses the starting dot only when motion is allowed", () => {
    const desktop = css("desktop.css");
    assert.match(desktop, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.dot\.starting\s*\{\s*animation:/);
    assert.doesNotMatch(desktop.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[^}]*\}\s*\}/, ""), /\.dot\.starting[^}]*animation/);
  });

  it("hides the settings dot from assistive tech (the status word names the state) and keeps styles out of the markup", () => {
    const html = read("settings.html");
    assert.match(html, /<span id="dot" class="dot" aria-hidden="true">/);
    assert.match(html, /id="status-label"/);
    for (const name of ["settings.html", "tray.html", "loading.html"]) assert.doesNotMatch(read(name), /\sstyle="/, name);
  });

  it("adds a second signal to the error box and the quit button besides colour", () => {
    assert.match(rest(css("desktop.css")), /\.error-box \{[^}]*font-weight: 600[^}]*border-left-width: 4px/s);
    assert.match(css("tray.css"), /\.tray__quit \{[^}]*font-weight: 600[^}]*text-decoration: underline/);
  });
});
