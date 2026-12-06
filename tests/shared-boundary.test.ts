import test from "node:test";
import assert from "node:assert/strict";
import { builtinModules } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const SHARED = join(import.meta.dirname, "..", "shared");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/**
 * Module specifiers a file imports, re-exports or requires, including dynamic `import()`
 * and `require()` with any quote: `"x"`, `'x'` or a backtick string without `${}`.
 */
function specifiers(source: string): string[] {
  const found: string[] = [];
  const pattern = /(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)(["'`])([^"'`$\n]+)\1/g;
  for (const match of source.matchAll(pattern)) found.push(match[2]!);
  // A computed specifier cannot be checked at all, so it is not allowed.
  for (const match of source.matchAll(/(?:import|require)\s*\(\s*(?![\s"'`])[^)]/g)) found.push(`<computed: ${match[0]}>`);
  for (const match of source.matchAll(/(?:import|require)\s*\(\s*`[^`]*\$\{/g)) found.push(`<computed: ${match[0]}>`);
  return found;
}

const NODE_BUILTINS = new Set(builtinModules.map((name) => name.replace(/^node:/, "").split("/")[0]));

test("shared/ has sources to check", () => {
  assert.ok(sourceFiles(SHARED).length >= 10);
});

test("shared/ imports no node: module, Node builtin or Electron", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SHARED)) {
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      const bare = specifier.replace(/^node:/, "").split("/")[0]!;
      if (specifier.startsWith("node:") || NODE_BUILTINS.has(bare) || bare === "electron") {
        offenders.push(`${relative(SHARED, file)} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("shared/ reaches only itself and zod", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SHARED)) {
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      const local = specifier.startsWith("./") || specifier.startsWith("../");
      if (!local) {
        if (specifier !== "zod") offenders.push(`${relative(SHARED, file)} -> ${specifier}`);
        continue;
      }
      // A relative import is fine only while the resolved path stays inside shared/.
      if (relative(SHARED, resolve(dirname(file), specifier)).startsWith("..")) offenders.push(`${relative(SHARED, file)} -> ${specifier}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("shared/ does not touch process, window or document", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SHARED)) {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    if (/\b(process|window|document|globalThis\.process)\./.test(source)) offenders.push(relative(SHARED, file));
  }
  assert.deepEqual(offenders, []);
});

test("the boundary check does catch a node: import", () => {
  assert.deepEqual(specifiers(`import { x } from "node:fs";\nexport * from "../a.js";`), ["node:fs", "../a.js"]);
  assert.deepEqual(specifiers(`const m = await import("electron");`), ["electron"]);
});

test("the boundary check catches backtick, single-quote and require forms, and escapes with ../", () => {
  assert.deepEqual(specifiers("const fs = await import(`node:fs`);"), ["node:fs"]);
  assert.deepEqual(specifiers("const fs = await import( `node:fs/promises` );"), ["node:fs/promises"]);
  assert.deepEqual(specifiers("const fs = require(`fs`); const p = require('path');"), ["fs", "path"]);
  assert.deepEqual(specifiers("export * from`../../lib/db.js`;"), ["../../lib/db.js"]);
  assert.deepEqual(specifiers("import type { A } from '../../ui/src/x';"), ["../../ui/src/x"]);
  // `../` that stays inside shared/ is fine; one that leaves it is not.
  const inside = relative(SHARED, resolve(SHARED, "workflow", "../capability/schema.js"));
  const outside = relative(SHARED, resolve(SHARED, "workflow", "../../lib/db.js"));
  assert.equal(inside.startsWith(".."), false);
  assert.equal(outside.startsWith(".."), true);
});

test("a computed import specifier is reported, not skipped", () => {
  assert.ok(specifiers("const name = 'node:fs'; await import(name);").some((value) => value.startsWith("<computed")));
  assert.ok(specifiers("await import(`node:${name}`);").some((value) => value.startsWith("<computed")));
  assert.ok(specifiers("require(path.join('a', 'b'));").some((value) => value.startsWith("<computed")));
  assert.deepEqual(specifiers("await import(`node:fs`);"), ["node:fs"]);
});

// ── The renderer bundle must not pull in zod ────────────────────────────────────────────
// The UI may take pure helpers from shared/ by value, but never a module that imports zod
// (the schemas), and never the shared/index barrel, which re-exports them. Types are free:
// `import type` is erased at build time.

const UI_SRC = join(import.meta.dirname, "..", "ui", "src");
const REPOSITORY = join(import.meta.dirname, "..");

function uiFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return uiFiles(path);
    return /\.(ts|tsx)$/.test(path) ? [path] : [];
  });
}

/** `import`/`export ... from` statements with their `import type` and per-name `type` parts removed. */
function valueImports(source: string): string[] {
  const found: string[] = [];
  const statement = /(?:^|[;\n])\s*(import|export)\s+(type\s+)?([^;]*?)\s*from\s*(["'`])([^"'`\n]+)\4/g;
  for (const match of source.matchAll(statement)) {
    if (match[2]) continue; // `import type {...}` / `export type {...}`
    const clause = match[3]!.trim();
    if (clause.startsWith("{") && clause.endsWith("}")) {
      const names = clause.slice(1, -1).split(",").map((name) => name.trim()).filter(Boolean);
      if (names.length > 0 && names.every((name) => name.startsWith("type "))) continue; // all inline `type`
    }
    found.push(match[5]!);
  }
  for (const match of source.matchAll(/(?:^|[;\n])\s*import\s*(["'`])([^"'`\n]+)\1/g)) found.push(match[2]!); // bare `import "x"`
  for (const match of source.matchAll(/\bimport\s*\(\s*(["'`])([^"'`$\n]+)\1/g)) found.push(match[2]!); // dynamic import()
  return found;
}

const FORBIDDEN_FOR_UI = [/^shared\/index\.ts$/, /^shared\/workflow\/schema\.ts$/, /^shared\/capability\/schema\.ts$/];

function resolveShared(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(from), specifier).replace(/\.[cm]?js$/, "");
  for (const candidate of [`${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Every shared/ file reached by value imports from `entry`, with the chain that led there. */
function valueReach(entry: string, seen = new Map<string, string[]>(), chain: string[] = []): Map<string, string[]> {
  if (seen.has(entry)) return seen;
  seen.set(entry, chain);
  for (const specifier of valueImports(readFileSync(entry, "utf8"))) {
    const target = resolveShared(entry, specifier);
    if (target && relative(REPOSITORY, target).startsWith("shared")) valueReach(target, seen, [...chain, relative(REPOSITORY, entry)]);
  }
  return seen;
}

test("UI code does not import shared/index, workflow/schema or capability/schema by value", () => {
  const offenders: string[] = [];
  for (const file of uiFiles(UI_SRC)) {
    for (const specifier of valueImports(readFileSync(file, "utf8"))) {
      const target = specifier.startsWith(".") ? resolve(dirname(file), specifier).replace(/\.[cm]?js$/, "") : null;
      if (!target) continue;
      const fromRoot = relative(REPOSITORY, target);
      if (!fromRoot.startsWith("shared")) continue;
      if (fromRoot === "shared" || FORBIDDEN_FOR_UI.some((pattern) => pattern.test(`${fromRoot}.ts`))) {
        offenders.push(`${relative(REPOSITORY, file)} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("nothing the UI takes from shared/ by value reaches zod or a schema module", () => {
  const offenders: string[] = [];
  const entries = new Set<string>();
  for (const file of uiFiles(UI_SRC)) {
    for (const specifier of valueImports(readFileSync(file, "utf8"))) {
      const target = resolveShared(file, specifier);
      if (target && relative(REPOSITORY, target).startsWith("shared")) entries.add(target);
    }
  }
  assert.ok(entries.size >= 3, "the UI really does import shared/ helpers; the check has something to follow");
  for (const entry of entries) {
    for (const [reached, chain] of valueReach(entry)) {
      const name = relative(REPOSITORY, reached);
      if (FORBIDDEN_FOR_UI.some((pattern) => pattern.test(name))) offenders.push(`${[...chain, name].join(" -> ")}`);
      if (valueImports(readFileSync(reached, "utf8")).includes("zod")) offenders.push(`${[...chain, name].join(" -> ")} -> zod`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the UI value-import check tells a value import from a type import", () => {
  assert.deepEqual(valueImports(`import type { A } from "../../../shared/capability/schema";`), []);
  assert.deepEqual(valueImports(`import { type A, type B } from "../../../shared/capability/schema";`), []);
  assert.deepEqual(valueImports(`export type { A } from "../../../shared/index";`), []);
  assert.deepEqual(valueImports(`import { ModelCapabilitySchema, type A } from "../../../shared/capability/schema";`), ["../../../shared/capability/schema"]);
  assert.deepEqual(valueImports(`import * as shared from "../../../shared/index";`), ["../../../shared/index"]);
  assert.deepEqual(valueImports(`export * from "../../../shared/index";`), ["../../../shared/index"]);
  assert.deepEqual(valueImports("const m = await import(`../../../shared/workflow/schema`);"), ["../../../shared/workflow/schema"]);
  assert.deepEqual(valueImports(`import "../../../shared/workflow/schema";`), ["../../../shared/workflow/schema"]);
  assert.deepEqual(valueImports(`import { z } from 'zod';`), ["zod"]);
});
