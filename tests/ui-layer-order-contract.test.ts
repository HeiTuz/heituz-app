import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

// The CSS layer contract of the astryx connection (phase P1).
//
// Order, lowest to highest: reset, theme, base, app-base, astryx-base, astryx-theme, components, utilities.
// Tailwind fills theme/base/components/utilities, astryx fills reset/astryx-base/astryx-theme, and the app's three global
// rules plus the prose neutralisation sit in app-base. Everything else in the app is unlayered and so outranks every layer.
// The built entry stylesheet does not start with the layer statement (Tailwind emits its own `@layer properties` first and the
// minifier splits the statement), so the order is judged on the FIRST APPEARANCE of each name, which is what the cascade uses.
const ROOT = join(import.meta.dirname, "..");
const UI_SRC = join(ROOT, "ui", "src");
const DIST = join(ROOT, "ui", "dist");
const LAYER_ORDER = ["reset", "theme", "base", "app-base", "astryx-base", "astryx-theme", "components", "utilities"];
const LAYER_STATEMENT = `@layer ${LAYER_ORDER.join(", ")};`;

interface Node {
  type: string;
  name?: string;
  params?: string;
  selector?: string;
  selectors?: string[];
  prop?: string;
  value?: string;
  nodes?: Node[];
  parent?: Node;
  source?: { start?: { line: number } };
  walkRules?(cb: (rule: Node) => void): void;
  walkAtRules?(name: string, cb: (rule: Node) => void): void;
  walkDecls?(cb: (decl: Node) => void): void;
  each?(cb: (child: Node) => void): void;
}
const require = createRequire(import.meta.url);
const postcss = require("../ui/node_modules/postcss") as { parse(css: string, opts?: { from?: string }): Node };

const parse = (path: string) => postcss.parse(readFileSync(path, "utf8"), { from: path });
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const rel = (path: string) => relative(ROOT, path).split(sep).join("/");

function cssFiles(dir: string, skip: string[] = []): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (skip.includes(rel(full))) continue;
    if (entry.isDirectory()) out.push(...cssFiles(full, skip));
    else if (entry.name.endsWith(".css")) out.push(full);
  }
  return out.sort();
}

/** Names of @layer blocks and statements in order of first appearance, restricted to the contract's names. */
function firstAppearance(css: string): string[] {
  const seen: string[] = [];
  for (const match of css.matchAll(/@layer\s+([^{;]+)[{;]/g)) {
    for (const name of match[1].split(",").map((part) => part.trim())) {
      if (LAYER_ORDER.includes(name) && !seen.includes(name)) seen.push(name);
    }
  }
  return seen;
}

const isSubsequence = (small: string[], big: string[]) => {
  let at = 0;
  for (const item of small) {
    at = big.indexOf(item, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
};

/** Rules declared directly inside `@layer app-base` of index.css, as [selector, declarations]. */
function appBaseRules(): Array<{ selector: string; decls: Array<[string, string]> }> {
  const out: Array<{ selector: string; decls: Array<[string, string]> }> = [];
  parse(join(UI_SRC, "index.css")).walkAtRules?.("layer", (layer) => {
    if (layer.params !== "app-base" || !layer.nodes) return;
    for (const rule of layer.nodes) {
      if (rule.type !== "rule") continue;
      const decls: Array<[string, string]> = [];
      rule.each?.((child) => { if (child.type === "decl") decls.push([child.prop ?? "", squash(child.value ?? "")]); });
      out.push({ selector: squash(rule.selector ?? ""), decls });
    }
  });
  return out;
}

/** "tag | property" for every bare-element property the generated theme paints in its `reset` layer. */
function paintedProseProperties(): Set<string> {
  const built = join(UI_SRC, "theme", "built", "imggen2.css");
  assert.ok(existsSync(built), "run npm --prefix ui run theme:build");
  const painted = new Set<string>();
  parse(built).walkAtRules?.("layer", (layer) => {
    if (layer.params !== "reset" || !layer.nodes) return;
    layer.walkRules?.((rule) => {
      const tags = new Set<string>();
      for (const selector of rule.selectors ?? []) {
        const where = /^:where\((.*)\)$/.exec(selector.trim());
        for (const tag of (where ? where[1] : selector).split(",")) tags.add(tag.trim());
      }
      rule.each?.((child) => {
        if (child.type !== "decl" || (child.prop ?? "").startsWith("--")) return;
        for (const tag of tags) painted.add(`${tag} | ${child.prop}`);
      });
    });
  });
  return painted;
}

/** "tag | property" for every `:where(tags) { property: inherit }` in app-base. */
function neutralisedProperties(): Set<string> {
  const neutralised = new Set<string>();
  for (const rule of appBaseRules()) {
    const where = /^:where\((.*)\)$/.exec(rule.selector);
    if (!where) continue;
    for (const tag of where[1].split(",").map((part) => part.trim())) {
      for (const [prop, value] of rule.decls) if (value === "inherit") neutralised.add(`${tag} | ${prop}`);
    }
  }
  return neutralised;
}

/** selector -> properties declared by Tailwind's preflight (a shorthand there covers its longhands here). */
function preflightProperties(): Map<string, Set<string>> {
  const preflight = new Map<string, Set<string>>();
  parse(join(ROOT, "ui", "node_modules", "tailwindcss", "preflight.css")).walkRules?.((rule) => {
    rule.each?.((child) => {
      if (child.type !== "decl") return;
      for (const selector of rule.selectors ?? []) {
        const tag = selector.trim();
        const props = preflight.get(tag) ?? new Set<string>();
        props.add(child.prop ?? "");
        preflight.set(tag, props);
      }
    });
  });
  return preflight;
}

describe("css layer contract", () => {
  it("line 1 of index.css declares the layer order, before the Tailwind import", () => {
    const lines = readFileSync(join(UI_SRC, "index.css"), "utf8").split("\n");
    assert.equal(lines[0], LAYER_STATEMENT);
    assert.equal(lines[1], '@import "tailwindcss";');
  });

  it("app-base holds the three global rules and the prose neutralisation, nothing else", () => {
    const rules = appBaseRules();
    const selectors = rules.map((rule) => rule.selector).sort();
    assert.deepEqual(selectors, [
      "*, *::before, *::after",
      "button, input, select, textarea, summary",
      ":focus-visible",
      ":where(h1, h2, h3, h4, h5, h6, p, small, code, pre)",
      ":where(h1, h2, h3, h4, h5, h6, p, small)",
      ":where(h1, h2, h3, h4, h5, h6, p)",
      ":where(p, small)",
      ":where(p)",
    ].sort());
    // The three global rules keep their values; every neutralisation declaration is `inherit`.
    const byName = new Map(rules.map((rule) => [rule.selector, rule.decls]));
    assert.deepEqual(byName.get("*, *::before, *::after"), [["box-sizing", "border-box"], ["margin", "0"], ["padding", "0"]]);
    assert.deepEqual(byName.get("button, input, select, textarea, summary"), [
      ["font-family", "var(--font)"], ["font-size", "var(--fs-body)"], ["letter-spacing", "normal"],
    ]);
    assert.deepEqual(byName.get(":focus-visible")?.map(([prop]) => prop), ["outline", "outline-offset", "box-shadow", "border-radius"]);
    for (const [selector, decls] of byName) {
      if (!selector.startsWith(":where(")) continue;
      for (const [prop, value] of decls) assert.equal(value, "inherit", `${selector} ${prop}`);
    }
  });

  it("no class-less or :where() rule outside the layer declares anything the test has not been told about", () => {
    // An unlayered rule like this would outrank astryx components (they live in layers) whatever its specificity: a bare `svg { width: 1em }`
    // or `button { line-height: 1 }` would flatten an astryx Icon or Button. Every property counts, so a new one fails until it is listed.
    // The listed rules were checked by hand: none of them can reach an astryx component's box, type or colour.
    const KNOWN = new Set([
      "ui/src/index.css :: fieldset > legend", // a legend astryx does not use
      "ui/src/styles/themes.css :: body", // the page's own font and colour, which astryx components override per element
      "ui/src/index.css :: :root", // color-scheme only
      "ui/src/index.css :: body::before", // decorative overlays on the page body
      "ui/src/index.css :: body::after",
      // reduced motion: shortens every animation on purpose, astryx included
      "ui/src/index.css :: *:not([data-motion-essential]):not([data-motion-essential] *), *:not([data-motion-essential]):not([data-motion-essential] *)::before, *:not([data-motion-essential]):not([data-motion-essential] *)::after",
      // zero-specificity floors on app classes (:where keeps them overridable); astryx components do not carry these classes
      "ui/src/styles/control-shapes.css :: :where(.ctl-select__trigger, .action-btn, .settings-action-btn)",
      "ui/src/styles/control-shapes.css :: :where(.option-btn)",
    ]);
    const inKeyframes = (rule: Node): boolean => {
      for (let parent = rule.parent; parent; parent = parent.parent) {
        if (parent.type === "atrule" && /keyframes$/i.test(parent.name ?? "")) return true;
      }
      return false;
    };
    const stray: string[] = [];
    for (const file of cssFiles(UI_SRC, ["ui/src/theme/built"])) {
      parse(file).walkRules?.((rule) => {
        if (inKeyframes(rule)) return;
        const bare = (rule.selectors ?? []).some((selector) => {
          const outer = selector.replace(/:where\([^)]*\)/g, "X").replace(/:not\([^)]*\)/g, "").replace(/:is\([^)]*\)/g, "");
          return !/[.#[]/.test(outer) || /:where\(/.test(selector);
        });
        if (!bare) return;
        const declares: string[] = [];
        // Custom properties alone are harmless: only a declaration astryx could read through its own cascade counts.
        rule.each?.((child) => { if (child.type === "decl" && !(child.prop ?? "").startsWith("--")) declares.push(child.prop ?? ""); });
        if (!declares.length) return;
        for (let parent = rule.parent; parent; parent = parent.parent) {
          if (parent.type === "atrule" && parent.name === "layer") return;
        }
        const key = `${rel(file)} :: ${squash(rule.selector ?? "")}`;
        if (!KNOWN.has(key)) stray.push(`${key} (${declares.join(", ")})`);
      });
    }
    assert.deepEqual(stray, []);
  });

  it("every element property the astryx reset layer paints is beaten by Tailwind preflight or neutralised in app-base", () => {
    const painted = paintedProseProperties();
    assert.ok(painted.size > 30, "the reset layer paints bare elements");
    const neutralised = neutralisedProperties();
    const preflight = preflightProperties();
    // Tailwind preflight lives in `base`, above astryx's `reset`, so a property it also sets on the element wins there.
    const beatenByPreflight = (tag: string, prop: string) => {
      const sets = [preflight.get(tag), preflight.get("*")].filter((set): set is Set<string> => Boolean(set));
      return sets.some((set) => [...set].some((have) => have === prop || prop.startsWith(`${have}-`)));
    };
    const unhandled = [...painted].filter((pair) => {
      const [tag, prop] = pair.split(" | ");
      return !neutralised.has(pair) && !beatenByPreflight(tag, prop);
    });
    assert.deepEqual(unhandled, [], "astryx paints a bare element property that neither preflight nor app-base covers: add it to app-base");
  });

  it("the built entry stylesheet keeps the layers in the contract order", () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const sheets = [...html.matchAll(/href="\/(assets\/[^"]+\.css)"/g)].map((match) => match[1]);
    assert.ok(sheets.length > 0, "index.html links no stylesheet");
    const entry = sheets.map((sheet) => readFileSync(join(DIST, sheet), "utf8")).join("\n");
    assert.deepEqual(firstAppearance(entry), LAYER_ORDER);
  });

  it("every lazy stylesheet that names a layer is consistent with that order", () => {
    const entrySheets = new Set([...readFileSync(join(DIST, "index.html"), "utf8").matchAll(/href="\/(assets\/[^"]+\.css)"/g)].map((match) => match[1]));
    let astryx = 0;
    for (const name of readdirSync(join(DIST, "assets")).filter((file) => file.endsWith(".css"))) {
      if (entrySheets.has(`assets/${name}`)) continue;
      const order = firstAppearance(readFileSync(join(DIST, "assets", name), "utf8"));
      assert.ok(isSubsequence(order, LAYER_ORDER), `${name} orders its layers as ${order.join(" > ")}`);
      if (order.includes("astryx-base")) astryx += 1;
    }
    assert.equal(astryx, 1, "exactly one lazy stylesheet carries the astryx layers (the provider chunk)");
  });
});
