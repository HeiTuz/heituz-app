import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { createRequire } from "node:module";

// wp2 (devlog/_plan/260831_ui_polish_round/010_wp2_radius_scale.md): every
// border-radius in ui/src resolves through one of eight scale tokens defined in
// exactly one place. A name-only check would pass a wrong token on a right
// selector, so the oracle is a frozen per-declaration manifest instead.
//
// postcss lives in ui/node_modules, not the root tree. Several contracts here
// already read the ui tree directly (typescript, @types/react), so this follows
// that precedent rather than adding a root dependency for one test.
export const require = createRequire(import.meta.url);
export type PostcssNode = {
  type: string;
  name?: string;
  params?: string;
  selector?: string;
  parent?: PostcssNode;
};
export type PostcssDecl = PostcssNode & {
  prop: string;
  value: string;
  important?: boolean;
  source?: { start?: { line: number } };
};
export type PostcssRoot = {
  walkDecls(cb: (decl: PostcssDecl) => void): void;
  walkAtRules(name: string, cb: (rule: { params: string }) => void): void;
};
export const postcss = require("../ui/node_modules/postcss") as {
  parse(css: string, opts?: { from?: string }): PostcssRoot;
};

export type RadiusRow = {
  file: string;
  atRule: string | null;
  selector: string;
  expected: string;
  important: boolean;
};

// The manifest is split into one shard per owning bundle (tests/fixtures/contracts/radius-scale/<bundle>.json, see
// scripts/ui/shard-manifests.mjs and tests/contract-manifest-shards.test.mjs) so parallel work does not touch the same lines. There
// is no length constant: the total is the sum of the shards, and the contract compares it with the CSS declarations.
const RADIUS_SHARD_DIR = "tests/fixtures/contracts/radius-scale";
export const MANIFEST: RadiusRow[] = readdirSync(RADIUS_SHARD_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .flatMap((name) => JSON.parse(readFileSync(join(RADIUS_SHARD_DIR, name), "utf8")) as RadiusRow[]);

export const SCALE = {
  "--r-xs": "4px",
  "--r-sm": "6px",
  "--r-md": "8px",
  "--r-lg": "10px",
  "--r-xl": "12px",
  "--r-2xl": "16px",
  "--r-3xl": "20px",
  "--r-pill": "999px",
} as const;

export const RADIUS_LONGHANDS = [
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-start-start-radius",
  "border-start-end-radius",
  "border-end-start-radius",
  "border-end-end-radius",
];

// Directories whose files a generator writes (the astryx theme build). The generator, not this repository's CSS, owns their
// content; tests/astryx-theme-contract.test.ts holds them to their own rules (every colour is a var(), no literal).
export const GENERATED_CSS_DIRS = ["ui/src/theme/built"];

export function cssFiles(dir = "ui/src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (GENERATED_CSS_DIRS.includes(path.split(sep).join("/"))) continue;
      out.push(...cssFiles(path));
    } else if (entry.name.endsWith(".css")) out.push(path);
  }
  return out.sort();
}

export function tsFiles(dir = "ui/src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFiles(path));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out.sort();
}

export function normalize(path: string): string {
  return path.split(sep).join("/");
}

export type Decl = {
  file: string;
  line: number;
  prop: string;
  value: string;
  important: boolean;
  atRule: string | null;
  selector: string;
};

export function radiusDecls(): Decl[] {
  const found: Decl[] = [];
  for (const file of cssFiles()) {
    const root = postcss.parse(readFileSync(file, "utf8"), { from: file });
    root.walkDecls((decl) => {
      if (!/radius/i.test(decl.prop)) return;
      let atRule: string | null = null;
      let parent: PostcssNode | undefined = decl.parent;
      while (parent) {
        if (parent.type === "atrule") {
          atRule = String(parent.name) + " " + String(parent.params);
          break;
        }
        parent = parent.parent;
      }
      found.push({
        file: normalize(file),
        line: decl.source?.start?.line ?? 0,
        prop: decl.prop.toLowerCase(),
        value: decl.value.trim(),
        important: Boolean(decl.important),
        atRule,
        selector: decl.parent?.selector ?? "",
      });
    });
  }
  return found;
}

export function keyOf(row: { file: string; atRule: string | null; selector: string }): string {
  return [row.file, row.atRule ?? "", row.selector].join("||");
}
