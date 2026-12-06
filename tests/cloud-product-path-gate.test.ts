import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";

/**
 * P6a gate: the product path - cloud/, lib/cloud/ and what they import -
 * never reaches the credit fixture, KIE or the development-only fal module (directPort, which now holds only the result-file
 * download), except the server composition edge cloud/main.ts -> directPort. A static search over the
 * import graph, so a forbidden module cannot ride in through a helper.
 */

const root = process.cwd();
const ENTRY_DIRS = ["cloud", "lib/cloud", "shared/cloud"];
const FORBIDDEN = [
  /^lib\/fal\/directPort\.ts$/, /^lib\/fal\/runtime\.ts$/, /^lib\/kie\//, /^lib\/providers\/adapters\/kie\.ts$/,
  /^lib\/engine\/kieResume\.ts$/, /^routes\/kieDevelopment\.ts$/,
  /^lib\/credits\/(?:fixture[A-Za-z]*|service|store|settlement|types)\.ts$/,
];
const FORBIDDEN_WORDS = /directPort|creditMock|fixtureRuntime|fixtureSettings|fixtureArtifacts|lib\/kie\//;

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const tsFiles = (dir: string): string[] => (existsSync(join(root, dir)) ? readdirSync(join(root, dir), { withFileTypes: true }) : [])
  .flatMap((entry) => (entry.isDirectory() ? tsFiles(join(dir, entry.name))
    : /\.ts$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [join(dir, entry.name)] : []));

function importsOf(file: string): string[] {
  const text = code(readFileSync(join(root, file), "utf8"));
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]!);
  return specs.flatMap((spec) => {
    const target = relative(root, resolve(root, dirname(file), spec)).replace(/\.(?:js|ts|mjs)$/, "");
    return [".ts", "/index.ts"].map((ext) => target + ext).filter((path) => existsSync(join(root, path)));
  });
}

function closure(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...importsOf(file));
  }
  return seen;
}

const entries = ENTRY_DIRS.flatMap(tsFiles);
const reached = closure(entries);

test("the search covers the product path it claims to", () => {
  assert.ok(entries.includes("cloud/jobs.ts") && entries.includes("cloud/worker.ts") && entries.includes("lib/cloud/client.ts"));
  assert.ok(reached.has("lib/fal/failure.ts"), "the closure follows imports into lib/");
  assert.ok(reached.size > entries.length);
});

test("nothing the product path imports is the credit fixture, KIE or an unapproved transport", () => {
  const hits = [...reached].filter((file) => file !== 'lib/fal/directPort.ts' && FORBIDDEN.some((pattern) => pattern.test(file)));
  assert.deepEqual(hits, []);
});

test("no module on the product path names directPort, the credit mock or KIE code", () => {
  const hits = [...reached].filter((file) => {
    const text = code(readFileSync(join(root, file), "utf8"));
    return FORBIDDEN_WORDS.test(file === 'cloud/main.ts'
      ? text.replace(/import \{ fileDownload \} from '\.\.\/lib\/fal\/directPort\.js';/, '') : text);
  });
  assert.deepEqual(hits, []);
});

test("only the cloud server entry may import the result-file download (directPort.ts)", () => {
  const hits = [...reached].filter(file => importsOf(file).includes('lib/fal/directPort.ts'));
  assert.deepEqual(hits, ['cloud/main.ts']);
});

test("the product path is handed its fal queue as a port; it constructs none", () => {
  const hits = entries.filter((file) => /(?:^|\W)new\s+(?:Kie|Fal[A-Za-z]*Client)\b|createKie|kieClient/.test(code(readFileSync(join(root, file), "utf8"))));
  assert.deepEqual(hits, []);
});

test("the one KIE-named module on the product path is a price table: no imports, no network, no fs", () => {
  const catalog = "lib/credits/kieCostCatalog.ts";
  assert.ok(reached.has(catalog), "the cloud quote still prices from this table");
  const text = code(readFileSync(join(root, catalog), "utf8"));
  assert.doesNotMatch(text, /\bimport\b|\brequire\(|\bfetch\(|node:/);
});
