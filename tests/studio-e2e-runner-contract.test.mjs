import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expandSpecs, globToRegExp, listSpecs, parseTestMatch } from "../scripts/lib/studioSpecList.mjs";

// scripts/run-studio-e2e.sh runs one fresh offline preview server per spec. Its spec list comes from testMatch, whose globs
// (flow-*.spec.ts) must be expanded to files first, and its port comes from IMGGEN2_E2E_PORT through ui/e2e/_origin.ts.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = join(root, "ui", "playwright.studio.config.ts");
const e2eDir = join(root, "ui", "e2e");
const runner = join(root, "scripts", "run-studio-e2e.sh");

test("testMatch is read across lines, comments and both quote styles", () => {
  const text = `export default defineConfig({\n  testMatch: [\n    "a.spec.ts", // why a\n    'b-*.spec.ts',\n    /* gone */ "c.spec.ts",\n  ],\n  workers: 1 });`;
  assert.deepEqual(parseTestMatch(text), ["a.spec.ts", "b-*.spec.ts", "c.spec.ts"]);
  assert.deepEqual(parseTestMatch("export default {};"), []);
  assert.deepEqual(parseTestMatch('export default defineConfig({ testDir: "./e2e", testMatch: "segments-panel.spec.ts", use: { baseURL: "http://127.0.0.1:1" } });'), ["segments-panel.spec.ts"], "a single string is a list of one");
});

test("globs expand to files in name order, names stay, duplicates collapse, an empty glob is reported", () => {
  const files = ["flow-b.spec.ts", "flow-a.spec.ts", "ui-x.spec.ts", "other.spec.ts", "flow-a.spec.ts.bak"];
  const { specs, empty } = expandSpecs(["other.spec.ts", "flow-*.spec.ts", "ui-*.spec.ts", "ui-x.spec.ts", "zz-*.spec.ts", "missing.spec.ts"], files);
  assert.deepEqual(specs, ["other.spec.ts", "flow-a.spec.ts", "flow-b.spec.ts", "ui-x.spec.ts", "missing.spec.ts"]);
  assert.deepEqual(empty, ["zz-*.spec.ts"]);
  assert.ok(globToRegExp("flow-*.spec.ts").test("flow-first-run.spec.ts"));
  assert.ok(!globToRegExp("flow-*.spec.ts").test("flow-a/b.spec.ts"), "a glob does not cross a path separator");
});

test("the studio config lists only files that exist, and every flow-* and ui-* spec on disk is in the list", () => {
  const { patterns, specs } = listSpecs(config, e2eDir);
  assert.ok(patterns.includes("flow-*.spec.ts") && patterns.includes("ui-*.spec.ts"), "the config registers the flow and ui globs");
  const onDisk = new Set(readdirSync(e2eDir));
  for (const spec of specs) {
    assert.ok(!spec.includes("*"), `${spec} was not expanded`);
    assert.ok(onDisk.has(spec), `testMatch names ${spec}, which is not in ui/e2e`);
  }
  for (const file of onDisk) {
    if (/^(flow|ui)-.*\.spec\.ts$/.test(file)) assert.ok(specs.includes(file), `${file} matches a registered glob but is not in the run list`);
  }
});

test("the runner lists the same specs the helper expands, and rejects bad arguments before doing anything", () => {
  const listed = spawnSync("bash", [runner, "--list"], { encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(listed.stdout.trim().split("\n"), listSpecs(config, e2eDir).specs);
  const unknown = spawnSync("bash", [runner, "--no-such-flag"], { encoding: "utf8" });
  assert.equal(unknown.status, 2);
  const missing = spawnSync("bash", [runner, "--config", "no-such-config"], { encoding: "utf8" });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /config not found/);
  const badPort = spawnSync("bash", [runner, "--port", "nope", "x.spec.ts"], { encoding: "utf8" });
  assert.equal(badPort.status, 2);
  assert.match(badPort.stderr, /--port must be a number or auto/);
  // The other configs name one spec as a string, and the ones that pin their own baseURL fix the server's port.
  for (const [name, spec] of [["segments", "segments-panel.spec.ts"], ["retouch", "retouch-worker.spec.ts"], ["charsheet", "character-sheet.spec.ts"]]) {
    const other = spawnSync("bash", [runner, "--config", name, "--list"], { encoding: "utf8" });
    assert.equal(other.status, 0, `${name}: ${other.stderr}`);
    assert.equal(other.stdout.trim(), spec);
  }
  const pinned = spawnSync("bash", [runner, "--config", "retouch", "--port", "40001", "retouch-worker.spec.ts"], { encoding: "utf8" });
  assert.equal(pinned.status, 2);
  assert.match(pinned.stderr, /pins its server to port 34490/);
  const help = spawnSync("bash", [runner, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  for (const flag of ["--port", "--config", "--reuse-build"]) assert.ok(help.stdout.includes(flag), `--help does not mention ${flag}`);
});

test("the port comes from IMGGEN2_E2E_PORT: only e2e/_origin.ts knows 34334, and the config reads it", () => {
  const origin = readFileSync(join(e2eDir, "_origin.ts"), "utf8");
  assert.match(origin, /IMGGEN2_E2E_PORT/);
  assert.match(origin, /DEFAULT_PORT = 34334/);
  const stray = [];
  for (const file of readdirSync(e2eDir, { recursive: true })) {
    const name = String(file);
    if (!/\.(ts|tsx)$/.test(name) || name === "_origin.ts") continue;
    if (/127\.0\.0\.1:34334|localhost:34334/.test(readFileSync(join(e2eDir, name), "utf8"))) stray.push(name);
  }
  assert.deepEqual(stray, [], "these files hard-code the studio port; use E2E_ORIGIN from ./_origin");
  const text = readFileSync(config, "utf8");
  assert.match(text, /from "\.\/e2e\/_origin"/);
  assert.match(text, /baseURL: E2E_ORIGIN/);
  assert.ok(!text.includes("34334"), "the config does not repeat the default port");
  const runnerText = readFileSync(runner, "utf8");
  assert.match(runnerText, /IMGGEN2_E2E_PORT="\$port"/, "the runner passes the port to Playwright through the isolated environment");
});
