import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

// V4 for the screens (plan P5-0b 3): every stylesheet rule outside the feedback/overlay primitives that paints with a --state-* token is
// listed with the signal that tells its state apart from its neighbours once the colour is grey. The list is a review record, so a new
// rule has to be classified before it ships; only `shape` (a drawn edge or pattern) and `dead` (no element uses the class) are checkable
// by a machine, and are checked. A shape is a drawn edge at least 2px thick (a bar, a ring, a dashed or dotted line) or a pattern: a 1px inset hairline at 20% alpha is a tint, not a shape. The rest (icon, word, number, weight, destructive, decor) are the author's reading of the component.
//   decor       the token is an ordinary accent (--state-info only): no state is being told, so no second signal is owed.
//   destructive the control's own label names the action (--state-error only); the colour is a reinforcement.

const ROOT = join(import.meta.dirname, "..");
const STYLES = join(ROOT, "ui", "src", "styles");
const SKIP = /^(ui-feedback|ui-overlay|state-tokens)/;
const KINDS = new Set(["icon", "word", "shape", "weight", "number", "destructive", "decor", "dead"]);
const STATE_TOKEN = /var\(--state-(error|warning|success|info)\b[^)]*\)/g;
const SHAPE = /border-(left|inline-start|top)(-\w+)?\s*:|border(-style)?\s*:[^;]*(dashed|dotted)|box-shadow\s*:[^;]*?(?:inset\s+)?(?:0 0 0 [2-9]px|(?<![\d.])-?[2-9]px 0 0|0 (?<![\d.])-?[2-9]px 0)|\bfill\b|conic-gradient|repeating-linear-gradient/;

const fixture = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "contracts", "state-signal-inventory.json"), "utf8")) as Record<string, string>;

function scanRules(): Map<string, string> {
  const rules = new Map<string, string>();
  for (const file of readdirSync(STYLES).filter((name) => name.endsWith(".css") && !SKIP.test(name)).sort()) {
    const css = readFileSync(join(STYLES, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/var\(--state-(error|warning|success|info)\b/.test(match[2]!)) continue;
      rules.set(`${file} :: ${match[1]!.trim().replace(/\s+/g, " ")}`, match[2]!);
    }
  }
  return rules;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rules = scanRules();
const tokensOf = (body: string): Set<string> => new Set([...body.matchAll(STATE_TOKEN)].map((m) => m[1]!));

describe("the state-signal inventory of the screens", () => {
  it("lists exactly the rules that paint with a state token", () => {
    assert.deepEqual([...rules.keys()].sort(), Object.keys(fixture).sort());
  });

  it("gives every rule a known signal (none is not one)", () => {
    for (const [key, kind] of Object.entries(fixture)) assert.ok(KINDS.has(kind), `${key}: "${kind}" is not a signal kind`);
  });

  it("draws a shape where a rule says shape", () => {
    for (const [key, kind] of Object.entries(fixture)) if (kind === "shape") assert.match(rules.get(key)!, SHAPE, `${key} claims a shape the rule does not draw`);
  });

  it("counts as a shape only an edge or ring of 2px or more, a dashed or dotted line, or a pattern, never a 1px alpha hairline", () => {
    assert.doesNotMatch("box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 20%, transparent);", SHAPE);
    assert.doesNotMatch("box-shadow: 0 1px 2px var(--state-error);", SHAPE);
    assert.doesNotMatch("box-shadow: 0 12px 0 0 var(--state-error);", SHAPE, "12px is not 2px");
    for (const body of ["box-shadow: inset 0 0 0 2px var(--state-error);", "box-shadow: inset 4px 0 0 var(--state-success);", "box-shadow: inset 0 -3px 0 var(--state-warning);", "border: 1px dashed var(--state-error);", "border-left: 3px solid var(--state-error);"]) assert.match(body, SHAPE, body);
  });

  it("lists as icon every inline error and warning line that state-marks.css gives its drawn mark", () => {
    const css = readFileSync(join(STYLES, "state-marks.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const marked = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((rule) => rule[1]!.split(",")).map((part) => part.trim()).filter((part) => part.endsWith("::before") && /error|problem|warning|notice/.test(part))
      .map((part) => part.replace(/::before$/, "").replace(/ > p$/, "").replace(/^p\./, "."));
    assert.ok(marked.length >= 10, "the mark rule names the inline error and warning lines");
    for (const selector of new Set(marked)) {
      const keys = Object.keys(fixture).filter((key) => key.split(" :: ")[1]!.split(",").some((item) => item.trim().endsWith(selector)));
      assert.ok(keys.length > 0, `${selector} has the mark but no inventory rule`);
      for (const key of keys) assert.equal(fixture[key], "icon", `${key} draws a mark, so its signal is the icon`);
    }
  });

  it("keeps decor to the info token and destructive to the error token", () => {
    for (const [key, kind] of Object.entries(fixture)) {
      const tokens = tokensOf(rules.get(key)!);
      if (kind === "decor") assert.deepEqual([...tokens], ["info"], `${key}: decor may only use --state-info`);
      if (kind === "destructive") assert.deepEqual([...tokens], ["error"], `${key}: destructive may only use --state-error`);
    }
  });

  it("lists as dead only classes no component uses", () => {
    const source = walk(join(ROOT, "ui", "src")).filter((file) => !file.includes("/styles/")).map((file) => readFileSync(file, "utf8")).join("\n");
    for (const [key, kind] of Object.entries(fixture)) {
      if (kind !== "dead") continue;
      for (const [, name] of key.split(" :: ")[1]!.matchAll(/\.([A-Za-z][\w-]*)/g)) if (!/^is-/.test(name!)) assert.ok(!source.includes(name!), `${key}: ${name} is used, so the rule is not dead`);
    }
  });
});
