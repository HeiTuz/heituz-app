import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

// The generated astryx theme (ui/src/theme/built) follows the app's own tokens one way: every colour is a var(--token) the app
// defines, so the light/dark switch (html[data-theme]) and the monochrome phase reach astryx with no change here.
// The stylesheet the astryx core package ships still carries colour literals in its :root defaults; the theme variables
// override them inside @scope, so the contract is on `built/` only, and the coverage test below makes sure nothing is left
// that the core or the neutral theme would still paint.
const ROOT = join(import.meta.dirname, "..");
const UI = join(ROOT, "ui");
const BUILT = join(UI, "src", "theme", "built");
const require = createRequire(join(UI, "package.json"));

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const DECL = /(--[\w-]+)\s*:\s*([^;{}]+);/g;

function declarations(css: string): Array<[string, string]> {
  return [...strip(css).matchAll(DECL)].map((match) => [match[1], match[2].trim()] as [string, string]);
}

const HEX = /#[0-9a-fA-F]{3,8}\b/;
const COLOR_FN = /\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\(/i;
const NAMED = /\b(?:white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|teal|cyan)\b/i;

/** A colour literal in a value: hex, a colour function, a named colour, or a light-dark() whose arguments are not var(). */
function literalIn(value: string): boolean {
  const bare = value.replace(/var\([^)]*\)/g, "");
  if (HEX.test(bare) || COLOR_FN.test(bare) || NAMED.test(bare)) return true;
  for (const match of value.matchAll(/light-dark\(/g)) {
    let depth = 0;
    let end = match.index + "light-dark".length;
    for (; end < value.length; end += 1) {
      if (value[end] === "(") depth += 1;
      else if (value[end] === ")" && --depth === 0) break;
    }
    const inner = value.slice(match.index + "light-dark(".length, end);
    let level = 0;
    let cut = -1;
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === "(") level += 1;
      else if (inner[i] === ")") level -= 1;
      else if (inner[i] === "," && level === 0) { cut = i; break; }
    }
    const args = [inner.slice(0, cut), inner.slice(cut + 1)].map((part) => part.trim());
    if (!args.every((arg) => /^var\(--[\w-]+\)$/.test(arg))) return true;
  }
  return false;
}

const built = declarations(readFileSync(join(BUILT, "imggen2.css"), "utf8"));
const builtNames = new Set(built.map(([name]) => name));

function appCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (relative(UI, full).split(sep).join("/") === "src/theme/built") continue;
    if (entry.isDirectory()) out.push(...appCssFiles(full));
    else if (entry.name.endsWith(".css")) out.push(full);
  }
  return out;
}

describe("astryx theme contract", () => {
  it("the generated css and js carry no colour literal", () => {
    const offenders = built.filter(([, value]) => literalIn(value)).map(([name, value]) => `${name}: ${value}`);
    assert.deepEqual(offenders, []);
    const js = strip(readFileSync(join(BUILT, "imggen2.js"), "utf8"));
    const jsStrings = [...js.matchAll(/"(--[\w-]+)":\s*"([^"]*)"/g)].map((match) => `${match[1]}: ${match[2]}`);
    assert.ok(jsStrings.length > 200, "the generated module lists the tokens");
    assert.deepEqual(jsStrings.filter((entry) => literalIn(entry.split(": ").slice(1).join(": "))), []);
  });

  it("every --color-* token is one var() of an app or astryx token", () => {
    const colours = built.filter(([name]) => name.startsWith("--color-"));
    assert.ok(colours.length >= 170, `only ${colours.length} colour declarations`);
    const notVar = colours.filter(([, value]) => !/^var\(--[\w-]+\)$/.test(value)).map(([name, value]) => `${name}: ${value}`);
    assert.deepEqual(notVar, []);
  });

  it("every colour token the astryx core or the neutral theme would still paint with a literal is overridden", () => {
    const core = declarations(readFileSync(require.resolve("@astryxdesign/core/astryx.css"), "utf8"));
    const neutral = declarations(readFileSync(require.resolve("@astryxdesign/theme-neutral/theme.css"), "utf8"));
    const needing = new Set([...core, ...neutral].filter(([, value]) => literalIn(value)).map(([name]) => name));
    assert.ok(needing.size >= 160, `only ${needing.size} tokens carry a literal upstream`);
    const missing = [...needing].filter((name) => !builtNames.has(name));
    assert.deepEqual(missing, [], "a token with a colour literal upstream is not mapped: add it to ui/src/theme/imggen2Theme.ts and run theme:build");
  });

  it("every app token the theme points at is defined by the app", () => {
    const defined = new Set<string>();
    for (const file of appCssFiles(join(UI, "src"))) for (const [name] of declarations(readFileSync(file, "utf8"))) defined.add(name);
    const css = strip(readFileSync(join(BUILT, "imggen2.css"), "utf8"));
    const missing = new Set<string>();
    for (const match of css.matchAll(/var\((--[\w-]+)/g)) {
      const name = match[1];
      // --_* names are astryx's own runtime variables (its adopted stylesheet writes them), not app tokens.
      if (!name.startsWith("--_") && !builtNames.has(name) && !defined.has(name)) missing.add(name);
    }
    // Tokens astryx itself defines on a component (not in the theme) are resolved by its core stylesheet.
    const core = new Set(declarations(readFileSync(require.resolve("@astryxdesign/core/astryx.css"), "utf8")).map(([name]) => name));
    const undefinedTokens = [...missing].filter((name) => !core.has(name));
    assert.deepEqual(undefinedTokens, [], "the theme points at an app token that no stylesheet defines");
  });

  it("ui/src/theme/built is exactly what the theme source builds (theme:check)", () => {
    // built/ is outside eslint and the radius and typography contracts, so a hand edit (a radius or a font size in a component override) or a
    // source change without `npm --prefix ui run theme:build` would pass every other gate. The same command as the `theme:check` script,
    // run through the local binary so the isolated environment needs nothing from npm.
    const run = spawnSync(join(UI, "node_modules", ".bin", "astryx"), [
      "theme", "build", "src/theme/imggen2Theme.ts", "-o", "src/theme/built/imggen2.css", "--icons-specifier", "../appIcons", "--check",
    ], { cwd: UI, encoding: "utf8" });
    assert.equal(run.status, 0, `theme:check failed: run \`npm --prefix ui run theme:build\` and commit ui/src/theme/built\n${run.stdout}${run.stderr}${run.error?.message ?? ""}`);
  });

  it("the monochrome-phase tokens exist once, in state-tokens.css", () => {
    const states = declarations(readFileSync(join(UI, "src", "styles", "state-tokens.css"), "utf8")).map(([name]) => name);
    for (const kind of ["info", "success", "warning", "error"]) {
      for (const suffix of ["", "-muted", "-text"]) assert.ok(states.includes(`--state-${kind}${suffix}`), `--state-${kind}${suffix}`);
      assert.ok(states.includes(`--state-on-${kind}`), `--state-on-${kind}`);
    }
    assert.ok(states.includes("--on-dark") && states.includes("--on-light"));
  });
});
