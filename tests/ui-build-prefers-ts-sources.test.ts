import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { preferTsSources } from "../ui/dev/preferTsSources.mjs";

// build:server emits gitignored .js beside lib/**/*.ts. A stale emit must never be the UI build's input,
// whether the UI imports the module without an extension or lib files import each other with ".js".
type ViteBuild = (config: Record<string, unknown>) => Promise<unknown>;

async function loadViteBuild(): Promise<ViteBuild> {
  const viteEntry = createRequire(new URL("../ui/package.json", import.meta.url)).resolve("vite");
  return (await import(pathToFileURL(viteEntry).href)).build as ViteBuild;
}

function writeTree(files: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), "imggen2-prefer-ts-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  }
  return repo;
}

const STALE = "export const staleOnly = 'STALE_JS_MARKER';\n";
const tree = {
  "ui/src/main.ts": "import { fresh } from '../../lib/fal/size';\nimport { viaJsSpecifier } from '../../lib/kie/options';\nconsole.log(fresh, viaJsSpecifier);\n",
  "lib/fal/size.ts": "export const fresh = 'FRESH_TS_MARKER';\n",
  "lib/fal/size.js": STALE,
  "lib/kie/options.ts": "import { base } from './schema.js';\nexport const viaJsSpecifier = base + 'OPTIONS_TS';\n",
  "lib/kie/options.js": STALE,
  "lib/kie/schema.ts": "export const base = 'SCHEMA_TS_MARKER';\n",
  "lib/kie/schema.js": STALE,
};

async function bundle(repo: string, plugins: unknown[]): Promise<string> {
  const build = await loadViteBuild();
  const result = (await build({
    root: join(repo, "ui"),
    configFile: false,
    logLevel: "silent",
    plugins,
    build: { write: false, minify: false, lib: { entry: "src/main.ts", formats: ["es"] } },
  })) as Array<{ output: Array<{ type: string; code?: string }> }>;
  return result.flatMap((r) => r.output).map((chunk) => chunk.code ?? "").join("\n");
}

test("ui build reads lib .ts sources even when a stale .js sits beside them", async () => {
  const repo = writeTree(tree);
  try {
    const code = await bundle(repo, [preferTsSources()]);
    assert.match(code, /FRESH_TS_MARKER/);
    assert.match(code, /SCHEMA_TS_MARKER/);
    assert.match(code, /OPTIONS_TS/);
    assert.doesNotMatch(code, /STALE_JS_MARKER/);
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("without the plugin vite takes the stale .js (the trap this plugin removes)", async () => {
  const repo = writeTree(tree);
  try {
    await assert.rejects(bundle(repo, []), /fresh|STALE|not exported/);
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ui/vite.config.ts installs preferTsSources", async () => {
  const { readFileSync } = await import("node:fs");
  const config = readFileSync(new URL("../ui/vite.config.ts", import.meta.url), "utf8");
  assert.match(config, /import \{ preferTsSources \} from "\.\/dev\/preferTsSources\.mjs"/);
  assert.match(config, /^\s*preferTsSources\(\),$/m);
});
