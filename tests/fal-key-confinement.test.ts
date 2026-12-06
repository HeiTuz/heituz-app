import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

/**
 * fal is retired and no code sends a request to it, so no key is read or sent: this keeps the transport gone. The only trace of fal's
 * addresses is the default base a stored queue address is rebuilt on (lib/fal/lookup.ts), which no request is ever sent to; the key
 * file the development build reads is KIE's alone (lib/providerKeys/developmentKey.ts).
 */

const root = process.cwd();
const SOURCE_DIRS = ["lib", "routes", "shared", "bin", "cloud"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|mjs)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

const files = [...SOURCE_DIRS.flatMap((dir) => sources(join(root, dir))), join(root, "server.ts"), join(root, "config.ts")]
  .map((path) => ({ path: relative(root, path), text: readFileSync(path, "utf8") }));
const withCode = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const filesWith = (pattern: RegExp) => files.filter((file) => pattern.test(withCode(file.text))).map((file) => file.path);

test("fal's queue and file hosts are named only where a stored queue address is rebuilt", () => {
  assert.deepEqual(filesWith(/queue\.fal\.run|falrun\.com|fal\.media|api\.fal\.ai|rest\.fal\.ai/), ["lib/fal/lookup.ts"]);
});

test("no source builds an Authorization header with a fal key", () => {
  assert.deepEqual(filesWith(/Authorization:\s*`Key /), []);
  assert.deepEqual(filesWith(/["']Key ["']|`Key \$\{/), []);
});

test("no FAL key is read: no FAL_KEY, FAL_API_KEY or IMGGEN2_FAL_DEVELOPMENT lookup, and the development key file is read in one place", () => {
  assert.deepEqual(filesWith(/\bFAL_(?:API_)?KEY\b|IMGGEN2_FAL_DEVELOPMENT|IMGGEN2_CLOUD_FAL_(?:KEY|ENABLED)/), [], "no code reads those environment variables");
  assert.deepEqual(filesWith(/heituz-development/), ["lib/providerKeys/developmentKey.ts"]);
  assert.deepEqual(filesWith(/falApiKey|falFetch|falHostPolicy|fal\.key/), [], "the runtime context carries no fal key or transport");
});
