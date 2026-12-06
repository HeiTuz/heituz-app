import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { convertValue } from "../scripts/ui/rem-codemod.mjs";

// Ratchet for the px -> rem conversion (P6 R3): once a declaration is a token, a new raw px of the same kind must not come back.
// What is locked: spacing, 44px sizes and ladder font sizes (the three kinds the codemod converts), rem rounding, and px-keep reasons.
// What is not locked: follow-up values (grid-off spacing, sizes with no token) and permanent px (borders, shadows, radii, offsets).
const require = createRequire(import.meta.url);
type Node = { type: string; text?: string; prop?: string; value?: string; source?: { start?: { line: number }; end?: { line: number } }; next(): Node | undefined };
const postcss = require("../ui/node_modules/postcss") as {
  parse(css: string): { walkDecls(cb: (decl: Node) => void): void; walkComments(cb: (comment: Node) => void): void };
};

const UI_SRC = join(import.meta.dirname, "..", "ui", "src");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "built" || name === "generated") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".css")) out.push(path);
  }
  return out.sort();
};
const files = walk(UI_SRC);
const where = (path: string, node: Node) => `${relative(UI_SRC, path)}:${node.source?.start?.line}`;
const pxKept = (decl: Node) => {
  const next = decl.next();
  return next?.type === "comment" && /^\s*px-keep\b/.test(next.text ?? "") && next.source?.start?.line === decl.source?.end?.line;
};

// A rem literal that is not a half-pixel multiple at a 16px root would be a rounded conversion (0.813rem for 13px). None exist today.
const ROUNDED_REM_ALLOWED: string[] = [];

test("there are CSS files to check", () => {
  assert.ok(files.length > 100, `found ${files.length} css files`);
});

test("spacing, 44px sizes and ladder font sizes are tokens unless a px-keep comment says why", () => {
  const raw: string[] = [];
  for (const path of files) {
    postcss.parse(readFileSync(path, "utf8")).walkDecls((decl) => {
      if (pxKept(decl)) return;
      const converted = convertValue(decl.prop ?? "", decl.value ?? "");
      if (converted) raw.push(`${where(path, decl)} ${decl.prop}: ${decl.value} -> ${converted.value}`);
    });
  }
  assert.deepEqual(raw, [], "use the token, or keep the px with /* px-keep: <reason> */");
});

test("a rem literal is a half-pixel multiple at a 16px root (no rounded conversions)", () => {
  const rounded: string[] = [];
  for (const path of files) {
    postcss.parse(readFileSync(path, "utf8")).walkDecls((decl) => {
      for (const m of (decl.value ?? "").matchAll(/(?<![\w.-])(\d*\.?\d+)rem(?![\w-])/g)) {
        const px = Number(m[1]) * 16;
        if (Math.abs(px * 2 - Math.round(px * 2)) > 1e-9 && !ROUNDED_REM_ALLOWED.includes(`${where(path, decl)} ${m[0]}`)) rounded.push(`${where(path, decl)} ${m[0]}`);
      }
    });
  }
  assert.deepEqual(rounded, []);
});

test("every px-keep comment states a reason", () => {
  const bare: string[] = [];
  for (const path of files) {
    postcss.parse(readFileSync(path, "utf8")).walkComments((comment) => {
      if (/^\s*px-keep\b/.test(comment.text ?? "") && !/^\s*px-keep:\s*\S.{3,}/.test(comment.text ?? "")) bare.push(where(path, comment));
    });
  }
  assert.deepEqual(bare, []);
});

test("px-keep is not used to park a test that still reads a spelling (R1 leftovers are gone)", () => {
  const parked = files.filter((path) => /px-keep:\s*R1/.test(readFileSync(path, "utf8"))).map((path) => relative(UI_SRC, path));
  assert.deepEqual(parked, []);
});
