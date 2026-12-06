import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// WCAG AA on the colour tokens, in both themes (plan V3): text 4.5:1, non-text 3:1. The values are read from the stylesheets
// (ui/src/index.css, ui/src/styles/state-tokens.css, desktop/pages/desktop.css) and resolved through their var() chains, so a token that
// is moved or re-pointed is measured where it lands. A pair that cannot be met by one token fails here instead of being argued away.
//
// Out of scope on purpose: --text-faint (meant for disabled text, which WCAG exempts, but some screens also read it as a hint or caption: an unmeasured exception, listed in the P5 result), --border and --border-strong (decoration: a control's
// own edge is --control-edge), --canvas-dot (decoration) and the desktop --switch-off track (tracked as a known gap in the P5 result).
const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Rgba = readonly [number, number, number, number];
type Decls = Map<string, string>;

function blocks(source: string, selector: RegExp): Decls {
  const out: Decls = new Map();
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selector.test(match[1]!.trim())) continue;
    for (const decl of match[2]!.split(";")) {
      const at = decl.indexOf(":");
      if (at > 0 && decl.trim().startsWith("--")) out.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim());
    }
  }
  return out;
}

function theme(files: readonly string[], light: boolean): Decls {
  const merged: Decls = new Map();
  for (const file of files) for (const [k, v] of blocks(read(file), /^:root$/)) merged.set(k, v);
  if (light) for (const file of files) for (const [k, v] of blocks(read(file), /^:root\[data-theme="light"\]$/)) merged.set(k, v);
  return merged;
}

function parse(value: string, decls: Decls, depth = 0): Rgba {
  assert.ok(depth < 12, `var() chain too deep: ${value}`);
  const v = value.trim();
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    const next = decls.get(ref[1]!);
    assert.ok(next !== undefined, `${ref[1]} is not defined`);
    return parse(next, decls, depth + 1);
  }
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.replace(/./g, (c) => c + c) : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const fn = v.match(/^rgba?\(([^)]*)\)$/);
  if (fn) {
    const p = fn[1]!.split(",").map((s) => Number(s.trim()));
    return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
  }
  assert.fail(`cannot read the colour "${value}"`);
}

const over = (top: Rgba, ground: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + ground[i]! * (1 - top[3])).concat(1) as unknown as Rgba;
const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (c: Rgba) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const APP = ["ui/src/index.css", "ui/src/styles/state-tokens.css"];
const GROUNDS = ["--bg", "--surface", "--surface-2", "--surface-3"] as const;

for (const mode of ["dark", "light"] as const) {
  describe(`${mode} theme contrast`, () => {
    const decls = theme(APP, mode === "light");
    const colour = (name: string) => parse(`var(${name})`, decls);
    const ground = (name: string) => over(colour(name), colour("--bg"));
    const worst = (fg: string, grounds: readonly string[] = GROUNDS) => Math.min(...grounds.map((g) => ratio(over(colour(fg), ground(g)), ground(g))));

    it("text tokens hold 4.5:1 on every surface", () => {
      for (const token of ["--text", "--text-dim", "--text-muted"]) assert.ok(worst(token) >= 4.5, `${token} ${worst(token).toFixed(2)}:1`);
    });

    it("the status texts hold 4.5:1: error and warning are the ink, done and info the dim ink", () => {
      for (const token of ["--state-error-text", "--state-warning-text", "--state-success-text", "--state-info-text"]) assert.ok(worst(token) >= 4.5, `${token} ${worst(token).toFixed(2)}:1`);
    });

    it("a status fill carries its on-colour at 4.5:1 (hover fills, filled badges)", () => {
      for (const tone of ["error", "warning", "success", "info"]) {
        const fill = colour(`--state-${tone}`);
        const r = ratio(colour(`--state-on-${tone}`), fill);
        assert.ok(r >= 4.5, `--state-on-${tone} on --state-${tone} ${r.toFixed(2)}:1`);
      }
    });

    it("the control edge and the focus ring hold 3:1 on every surface", () => {
      for (const token of ["--control-edge", "--focus-ring", "--focus-ring-strong"]) assert.ok(worst(token) >= 3, `${token} ${worst(token).toFixed(2)}:1`);
    });

    it("the selected ink reads on the selected fill over every surface, and the accent fill carries its ink", () => {
      for (const g of GROUNDS) {
        const fill = over(colour("--state-selected-bg"), ground(g));
        const r = ratio(colour("--state-selected-ink"), fill);
        assert.ok(r >= 4.5, `--state-selected-ink on selected fill over ${g} ${r.toFixed(2)}:1`);
      }
      assert.ok(ratio(colour("--accent-ink"), colour("--accent")) >= 4.5);
    });
  });
}

describe("desktop helper windows contrast (dark only)", () => {
  const decls = blocks(read("desktop/pages/desktop.css"), /^:root$/);
  const colour = (name: string) => parse(`var(${name})`, decls);

  it("text, muted text and the status tokens hold 4.5:1 on the window and the panel", () => {
    for (const token of ["--text", "--muted", "--state-success", "--state-warning", "--state-error"]) {
      for (const ground of ["--bg", "--panel"]) {
        const r = ratio(colour(token), colour(ground));
        assert.ok(r >= 4.5, `${token} on ${ground} ${r.toFixed(2)}:1`);
      }
    }
  });

  it("the error box line holds 3:1 on the window once its wash is laid over it", () => {
    const wash = over(colour("--state-error-bg"), colour("--bg"));
    const r = ratio(colour("--state-error-line"), wash);
    assert.ok(r >= 3, `--state-error-line on the error box ${r.toFixed(2)}:1`);
  });
});
