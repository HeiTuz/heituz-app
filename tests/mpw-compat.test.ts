import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { bundledMpwSource, MPW_BUNDLE_LIMITS, MPW_BUNDLE_REQUIRED_FILES, verifyMpwBundle, type MpwBundleSource } from "../lib/mpw/bundle.ts";
import { checkMpwBundleCompat, checkMpwPayloadEntries, isMpwPayloadPath } from "../lib/mpw/compat.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";

/**
 * Before a downloaded MPW is activated it must be one this build can read (lib/mpw/compat.ts): only the files the app
 * reads, verified against the pin, with the headings the server loader cuts by and the identity the Claude lane requires.
 */

const work = mkdtempSync(join(tmpdir(), "imggen2-mpw-compat-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let counter = 0;
const fresh = (name: string) => join(work, `${name}-${counter++}`);
type FixtureOptions = Parameters<typeof writeMpwFixtureBundle>[1];
const bundle = (options: FixtureOptions = {}): Promise<MpwBundleSource> => writeMpwFixtureBundle(fresh("bundle"), { version: "3.4.3", reference: true, ...options });
const outcome = async (source: MpwBundleSource, options?: Parameters<typeof checkMpwBundleCompat>[1]) => {
  const result = await checkMpwBundleCompat(source, options);
  return result.ok === false ? result.check : "ok";
};
const SURFACES = "skills/mpw/references/image/surface-contracts.md";
const FROM_IMAGE = "skills/mpw/references/image/from-image.md";

describe("what a payload may hold", () => {
  it("is the five root files and text under skills/mpw/references", () => {
    for (const path of [...MPW_BUNDLE_REQUIRED_FILES, "skills/mpw/references/a.md", "skills/mpw/references/image/from-image.md",
      "skills/mpw/references/licenses/promptwhat-soul2.txt", "skills/mpw/references/data/table.json", "skills/mpw/references/licenses/LICENSE",
      "skills/mpw/references/a/b/c/d.md", "skills/mpw/references/name with space.md"]) {
      assert.equal(isMpwPayloadPath(path), true, path);
    }
  });

  it("is nothing that leaves the plugin directory, is outside those places, or is not text", () => {
    for (const path of ["../escape.md", "skills/mpw/references/../../../escape.md", "skills/mpw/references/..", "/abs.md", "/etc/passwd",
      "skills/mpw/references//a.md", "skills/mpw/references/./a.md", "skills\\mpw\\references\\a.md", "skills/mpw/references/a\0.md", "",
      "README.md", "package.json", "scripts/run.mjs", "skills/mpw/README.md", "skills/mpw/scripts/run.mjs", "skills/other/SKILL.md",
      ".claude-plugin/hooks.json", ".claude-plugin/plugin.json/x.md", "skills/mpw/references", "skills/mpw/referencesX/a.md",
      "skills/mpw/references/run.sh", "skills/mpw/references/run.mjs", "skills/mpw/references/a.js", "skills/mpw/references/lib.dylib",
      "skills/mpw/references/a.md.sh", "skills/mpw/references/a.MD", "skills/mpw/references/noextension", "skills/mpw/references/License",
      "skills/mpw/references/.hidden.md", "skills/mpw/references/.git/config.json", "skills/mpw/references/.md",
      1, null, undefined, ["skills/mpw/SKILL.md"]]) {
      assert.equal(isMpwPayloadPath(path), false, JSON.stringify(path));
    }
  });

  const required = MPW_BUNDLE_REQUIRED_FILES.map((path) => ({ path, bytes: 10 }));

  it("is checked as a whole: every path, the required files, the count and the total size", () => {
    assert.equal(checkMpwPayloadEntries(required), null);
    assert.equal(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/a.md", bytes: 0 }]), null);
    assert.match(checkMpwPayloadEntries([...required, { path: "../escape.md", bytes: 1 }]) ?? "", /outside/);
    assert.match(checkMpwPayloadEntries([...required, { path: "/abs.md", bytes: 1 }]) ?? "", /outside/);
    assert.match(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/run.sh", bytes: 1 }]) ?? "", /outside/);
    assert.match(checkMpwPayloadEntries(required.slice(1)) ?? "", /lacks \.claude-plugin\/plugin\.json/);
    assert.match(checkMpwPayloadEntries([]) ?? "", /lacks/);
    assert.match(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/a.md", bytes: -1 }]) ?? "", /size/);
    assert.match(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/a.md", bytes: 1.5 }]) ?? "", /size/);
    assert.match(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/A.md", bytes: 1 }, { path: "skills/mpw/references/a.md", bytes: 1 }]) ?? "", /same name/);
    assert.match(checkMpwPayloadEntries([...required, { path: "skills/mpw/references/a.md", bytes: 1 }, { path: "skills/mpw/references/a.md", bytes: 1 }]) ?? "", /same name/);
  });

  it("stops at the bundle's own limits", () => {
    const big = { path: "skills/mpw/references/big.md", bytes: MPW_BUNDLE_LIMITS.totalBytes - 50 };
    assert.equal(checkMpwPayloadEntries([...required, big]), null, "exactly the limit");
    assert.match(checkMpwPayloadEntries([...required, { ...big, bytes: big.bytes + 1 }]) ?? "", /larger than allowed/);
    const many = (count: number) => Array.from({ length: count }, (_unused, index) => ({ path: `skills/mpw/references/f${index}.md`, bytes: 1 }));
    assert.equal(checkMpwPayloadEntries([...required, ...many(MPW_BUNDLE_LIMITS.files - required.length)]), null);
    assert.match(checkMpwPayloadEntries([...required, ...many(MPW_BUNDLE_LIMITS.files - required.length + 1)]) ?? "", /too many/);
  });
});

describe("the checks before activation", () => {
  it("pass for a payload this build can read, and for the one the app ships", async () => {
    assert.deepEqual(await checkMpwBundleCompat(await bundle()), { ok: true });
    assert.deepEqual(await checkMpwBundleCompat(bundledMpwSource()), { ok: true });
    for (const path of (await verifyMpwBundle()).files.keys()) assert.equal(isMpwPayloadPath(path), true, path);
  });

  it("refuse a bundle that does not verify against its pin", async () => {
    const source = await bundle();
    assert.equal(await outcome({ root: source.root, pin: { ...source.pin, manifestSha256: "0".repeat(64) } }), "bundle");
    assert.equal(await outcome({ root: source.root, pin: { ...source.pin, version: "3.4.4" } }), "bundle");
    assert.equal(await outcome({ root: fresh("absent"), pin: source.pin }), "bundle");

    const edited = await bundle();
    const path = join(edited.root, "plugin", SURFACES);
    const bytes = readFileSync(path);
    bytes[10]! ^= 1;
    writeFileSync(path, bytes);
    assert.equal(await outcome(edited), "bundle");

    const extra = await bundle();
    writeFileSync(join(extra.root, "plugin/skills/mpw/references/extra.md"), "not in the manifest");
    assert.equal(await outcome(extra), "bundle");

    const linked = await bundle();
    const target = join(linked.root, "plugin", FROM_IMAGE);
    writeFileSync(join(linked.root, "elsewhere.md"), readFileSync(target));
    rmSync(target);
    symlinkSync(join(linked.root, "elsewhere.md"), target);
    assert.equal(await outcome(linked), "bundle");
  });

  it("refuse a plugin that is not MPW, though its manifest and pin are consistent", async () => {
    const renamed = await bundle({ files: { ".claude-plugin/plugin.json": JSON.stringify({ name: "other", version: "3.4.3", license: "MIT" }) } });
    assert.deepEqual(await checkMpwBundleCompat(renamed), { ok: false, check: "bundle", reason: ".claude-plugin/plugin.json is not the pinned MPW 3.4.3 (MIT)" });
    assert.equal(await outcome(await bundle({ files: { ".codex-plugin/plugin.json": JSON.stringify({ name: "mpw-fork", version: "3.4.3", license: "MIT" }) } })), "bundle");
    assert.equal(await outcome(await bundle({ files: { LICENSE: "All rights reserved" } })), "bundle");
    assert.equal(await outcome(await bundle({ version: "3.4.3-rc1" })), "bundle");
  });

  it("refuse a verified bundle that holds a file a payload may not hold", async () => {
    // Listed in the manifest and hashed correctly, so verification alone passes: the path rule is what keeps these out.
    for (const path of ["skills/mpw/references/run.sh", "skills/mpw/references/tool.mjs", "scripts/run.mjs", "skills/mpw/README.md",
      "skills/mpw/references/.hidden.md", ".claude-plugin/hooks.json"]) {
      const source = await bundle({ files: { [path]: "#!/bin/sh\nexit 0\n" } });
      assert.ok(await verifyMpwBundle(source), path);
      assert.deepEqual(await checkMpwBundleCompat(source), { ok: false, check: "paths", reason: "a file is outside what a payload may hold" }, path);
    }
  });

  it("refuse a payload whose headings the server loader no longer finds", async () => {
    const surfaces = "## 2. S2\nCANARY_S2\n## 3. S3\nEXCLUDED\n## 4. 파라미터\nCANARY_PARAMETER\n### 4.1 색상\nEXCLUDED";
    const changes: Array<[string, FixtureOptions]> = [
      ["the S2 section was renumbered", { files: { [SURFACES]: surfaces.replace("## 2. S2", "## 2. Native text") } }],
      ["the parameter section lost its end", { files: { [SURFACES]: surfaces.replace("### 4.1 색상", "### 4.1 Colour") } }],
      ["the kernel lost its writing section", { files: { "skills/mpw/SKILL.md": "---\nversion: \"3.4.3\"\n---\n## Writing and review\nrenamed" } }],
      ["the surface contracts are gone", { omit: [SURFACES] }],
      // Only a request with reference images reads this file: the dry run asks for it too.
      ["the from-image sections were renamed", { files: { [FROM_IMAGE]: "## 1. Roles\nx\n## 3. 관찰 레코드\n### 3.2 상태\nx\n### 3.3 축\n## 5. 참조의 유지\nx\n## 6. 컴파일" } }],
      ["the from-image reference is gone", { omit: [FROM_IMAGE] }],
    ];
    for (const [why, options] of changes) {
      const source = await bundle(options);
      assert.ok(await verifyMpwBundle(source), `${why}: the bundle itself verifies`);
      assert.deepEqual(await checkMpwBundleCompat(source), { ok: false, check: "loader", reason: "the server loader cannot read this payload" }, why);
    }
  });

  it("refuse a plugin directory the Claude lane would not take, unless a server start asks without that check", async () => {
    // The server loader does not read this field; the Claude lane requires the default skills directory.
    const moved = await bundle({ files: { ".claude-plugin/plugin.json": JSON.stringify({ name: "mpw", version: "3.4.3", license: "MIT", skills: "./elsewhere/" }) } });
    assert.deepEqual(await checkMpwBundleCompat(moved), { ok: false, check: "claude", reason: "the Claude lane does not accept this plugin directory" });
    assert.equal(await outcome(moved, { claudeLane: false }), "ok");
    assert.equal(await outcome(moved, { claudeLane: true }), "claude");
    const usual = await bundle({ files: { ".claude-plugin/plugin.json": JSON.stringify({ name: "mpw", version: "3.4.3", license: "MIT", skills: "./skills/" }) } });
    assert.equal(await outcome(usual), "ok");
  });

  it("answer and never throw, whatever they are handed", async () => {
    const file = fresh("file");
    writeFileSync(file, "not a directory");
    for (const source of [{ root: file, pin: { version: "3.4.3", manifestSha256: "0".repeat(64) } }, { root: "", pin: { version: "", manifestSha256: "" } },
      { root: work, pin: null }, null] as unknown as MpwBundleSource[]) {
      assert.equal(await outcome(source), "bundle");
    }
  });
});
