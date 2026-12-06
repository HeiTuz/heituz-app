import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

// Length helpers for CSS contract tests, so a test states a size ("44") and not a spelling ("44px").
// "Computed" here means the length at a 16px root, resolved statically: rem = root, var() substitution, max()/min().
// % and calc() other than a plain sum of lengths are not resolved (toPx returns null); the real browser value is the e2e specs' job.
const require = createRequire(import.meta.url);
const postcss = require("../ui/node_modules/postcss") as {
  parse(css: string): { walkRules(cb: (rule: { selector: string; walkDecls(cb: (decl: { prop: string; value: string }) => void): void }) => void): void };
};

const INDEX_CSS = join(import.meta.dirname, "..", "ui", "src", "index.css");
let cached: Record<string, string> | null = null;

/** Custom properties declared on the bare `:root` rules of ui/src/index.css (the app token source). */
export function rootTokens(): Record<string, string> {
  if (cached) return cached;
  const tokens: Record<string, string> = {};
  postcss.parse(readFileSync(INDEX_CSS, "utf8")).walkRules((rule) => {
    if (rule.selector.trim() !== ":root") return;
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) tokens[decl.prop] = decl.value.trim();
    });
  });
  cached = tokens;
  return tokens;
}

function splitArgs(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts.map((p) => p.trim());
}

/** Resolves `Npx`, `Nrem`, `var(--x[, fallback])`, `max()`, `min()` and `calc(a + b + ...)` to CSS px. Anything else (calc, %, keywords) is null. */
export function toPx(value: string, { root = 16, tokens = rootTokens() }: { root?: number; tokens?: Record<string, string> } = {}): number | null {
  const v = value.trim();
  const unit = /^(-?\d*\.?\d+)(px|rem)$/.exec(v);
  if (unit) return Number(unit[1]) * (unit[2] === "rem" ? root : 1);
  const sum = /^calc\((.*)\)$/s.exec(v);
  if (sum) {
    const terms = sum[1].split(/\s+\+\s+/).map((t) => toPx(t, { root, tokens }));
    return terms.some((t) => t === null) ? null : (terms as number[]).reduce((a, b) => a + b, 0);
  }
  const fn = /^(var|max|min)\((.*)\)$/s.exec(v);
  if (!fn) return null;
  const args = splitArgs(fn[2]);
  if (fn[1] === "var") {
    const raw = tokens[args[0]] ?? args.slice(1).join(",");
    return raw ? toPx(raw, { root, tokens }) : null;
  }
  const nums = args.map((a) => toPx(a, { root, tokens }));
  if (nums.some((n) => n === null)) return null;
  return (fn[1] === "max" ? Math.max : Math.min)(...(nums as number[]));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A regex source fragment that matches every spelling of `px` CSS px at a 16px root: `44px`, `2.75rem`,
 * and `var(--token)` for every root token that resolves to that size. Use it inside `new RegExp(String.raw`...`)`.
 * `fixed` keeps only spellings that stay `px` when the root font size changes (a literal `px` or a token that still resolves
 * to at least `px` at a 12px root, like `--touch-min`), so a floor such as the touch minimum cannot be met by a bare rem value.
 */
export function len(px: number, { fixed = false }: { fixed?: boolean } = {}): string {
  const spellings = [`${px}px`];
  if (!fixed) spellings.push(`${px / 16}rem`);
  for (const [name, value] of Object.entries(rootTokens())) {
    if (!name.startsWith("--") || toPx(value) !== px) continue;
    if (!fixed || ((toPx(value, { root: 12 }) ?? 0) >= px)) spellings.push(`var(${name})`);
  }
  return `(?:${[...new Set(spellings)].map(escapeRe).join("|")})`;
}

/** The touch-target floor: 44px or a token that holds at least 44px at a small root (`--touch-min`), never a bare rem value. */
export const touchLen = (): string => len(44, { fixed: true });

/** The phone tab bar's `--mobile-nav-h` (nav-rail.css) at a given root, with the safe-area term at its 6px floor (no notch); null when it is not a plain sum. */
export function mobileNavHeight(navRailCss: string, root = 16): number | null {
  const decl = /--mobile-nav-h:\s*([^;]+);/.exec(navRailCss);
  return decl ? toPx(decl[1].replace(/max\(6px, env\(safe-area-inset-bottom\)\)/, "6px"), { root }) : null;
}

/** Asserts the tab bar holds its tabs at every root size: 6px above, the touch target, the 1px border and 6px below. 57px at a 16px root. */
export function assertMobileNavFitsTabs(navRailCss: string, equal: (actual: unknown, expected: unknown, message?: string) => void): void {
  equal(mobileNavHeight(navRailCss, 16), 57, "unchanged from the 51px + 6px floor at the default root");
  for (const root of [12, 16, 20, 32]) {
    equal(mobileNavHeight(navRailCss, root), 13 + (toPx("var(--touch-min)", { root }) ?? NaN), `the bar is as tall as its tab plus 13px of padding and border at a ${root}px root`);
  }
}
