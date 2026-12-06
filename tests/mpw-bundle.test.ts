import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundledMpwSource, MpwBundleError, verifyMpwBundle, type MpwBundleSource } from "../lib/mpw/bundle.ts";
import { createImggen2MpwService } from "../lib/mpw/imggen2-enhancer.ts";
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from "../lib/mpw/installed-policy.ts";
import { PINNED_MPW } from "../lib/mpw/pinned.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";

/**
 * The MPW payload the app ships (resources/mpw) is read only after it has been verified against a manifest that is itself
 * pinned in code. Anything that differs - an edited byte, a missing or extra file, a symlink, a swapped manifest - stops
 * the MPW step before a model request is made.
 */

const repo = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "imggen2-mpw-bundle-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let counter = 0;
const fresh = (name: string) => join(work, `${name}-${counter++}`);

async function rejectsClosed(source: MpwBundleSource, why: string) {
  await assert.rejects(verifyMpwBundle(source), MpwBundleError, why);
  await assert.rejects(loadInstalledMpwWritingPolicy(source), { code: "MPW_ASSET_UNAVAILABLE" }, why);
  let calls = 0;
  const service = createImggen2MpwService({ oauthReadyState: "ready" } as never, async () => { calls += 1; throw new Error("no model request may be made"); }, () => loadInstalledMpwPolicy(source));
  await assert.rejects(service.prepare("input", true, { engine: "codex", model: "gpt-6-sol" }), { code: "MPW_ASSET_UNAVAILABLE" }, why);
  assert.equal(calls, 0, `${why}: a model request was made`);
}

describe("the shipped bundle (resources/mpw)", () => {
  it("verifies against the pin in code, and says which MPW it is", async () => {
    const bundle = await verifyMpwBundle();
    assert.equal(bundle.version, PINNED_MPW.version);
    assert.equal(bundle.manifestSha256, PINNED_MPW.manifestSha256);
    assert.match(PINNED_MPW.commit, /^[0-9a-f]{40}$/);
    const manifest = JSON.parse(readFileSync(join(repo, "resources/mpw/manifest.json"), "utf8"));
    assert.equal(manifest.source.commit, PINNED_MPW.commit);
    assert.equal(manifest.source.tag, PINNED_MPW.tag);
    assert.equal(manifest.source.repository, "https://github.com/HeiTuz/MPW");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.files.length, bundle.files.size);
    assert.ok(bundle.files.has("skills/mpw/SKILL.md"));
    assert.ok(bundle.files.has("skills/mpw/references/image/surface-contracts.md"));
    assert.ok(bundle.files.has("skills/mpw/references/image/from-image.md"));
    assert.equal(bundledMpwSource().pin, PINNED_MPW);
  });

  it("holds nothing the app could execute, and no installed-plugin or credential lookup is left in the loaders", () => {
    const files = readdirSync(join(repo, "resources/mpw/plugin"), { recursive: true }).map(String);
    assert.deepEqual(files.filter((file) => /(^|\/)(scripts|contracts|examples|assets)(\/|$)/.test(file)), []);
    assert.deepEqual(files.filter((file) => /\.(m?js|cjs|py|sh|ts|node|dylib|so)$/.test(file)), []);
    for (const loader of ["lib/mpw/installed-policy.ts", "lib/mpw/installed-claude.ts", "lib/mpw/active.ts"]) {
      const source = readFileSync(join(repo, loader), "utf8");
      assert.doesNotMatch(source, /\.codex|plugins["',/ ]+cache|IMGGEN2_MPW_PLUGIN_ROOT|IMGGEN2_MPW_CLAUDE_PLUGIN_ROOT/, loader);
    }
    for (const file of ["lib/mpw/installed-policy.ts", "lib/mpw/active.ts"]) assert.doesNotMatch(readFileSync(join(repo, file), "utf8"), /homedir|process\.env/, file);
    // The active source only holds what it is handed: it imports nothing that could find, fetch or read a payload itself.
    const imports = [...readFileSync(join(repo, "lib/mpw/active.ts"), "utf8").matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(imports, ["./bundle.js"]);
  });

  it("produces the writing, native and reference policies from the shipped files", async () => {
    const writing = await loadInstalledMpwWritingPolicy();
    assert.match(writing, /## 작성과 검수/);
    assert.match(writing, /MPW asset license:\nMIT License/);
    assert.doesNotMatch(writing, /Output exactly one JSON/);
    const withReferences = await loadInstalledMpwWritingPolicy(undefined, true);
    assert.match(withReferences, /## 1\. 입력 역할/);
    assert.ok(withReferences.length > writing.length);
    const native = await loadInstalledMpwPolicy(undefined, true);
    assert.match(native, /Output exactly one JSON object/);
  });

  it("is listed for packaging, and its licences travel with the app", () => {
    const builder = readFileSync(join(repo, "desktop/electron-builder.yml"), "utf8");
    assert.match(builder, /^ {2}- resources\/mpw\/\*\*$/m);
    // The licences ride inside the pinned payload itself (packaged by the line above), so the app carries them wherever
    // the files go; they are not repeated in THIRD_PARTY_NOTICES.md.
    for (const path of ["resources/mpw/plugin/LICENSE", "resources/mpw/plugin/skills/mpw/LICENSE"]) {
      const licence = readFileSync(join(repo, path), "utf8");
      assert.match(licence, /^MIT License\s+Copyright \(c\) \d{4} /, path);
      assert.match(licence, /Permission is hereby granted, free of charge/, path);
    }
    const soul = readFileSync(join(repo, "resources/mpw/plugin/skills/mpw/references/licenses/promptwhat-soul2.txt"), "utf8").split("\n---\n")[0]!;
    assert.match(soul, /Copyright \(c\) \d{4} promptwhat/);
    assert.match(soul, /Permission is hereby granted, free of charge/);
  });
});

describe("verification fails closed", () => {
  const copyOfShipped = () => {
    const root = fresh("shipped");
    cpSync(join(repo, "resources/mpw"), root, { recursive: true });
    return { root, pin: PINNED_MPW } satisfies MpwBundleSource;
  };

  it("accepts an unchanged copy", async () => {
    const source = copyOfShipped();
    assert.equal((await verifyMpwBundle(source)).version, PINNED_MPW.version);
  });

  it("rejects one changed byte in the kernel and in a reference", async () => {
    for (const file of ["skills/mpw/SKILL.md", "skills/mpw/references/image/from-image.md", "LICENSE", ".claude-plugin/plugin.json"]) {
      const source = copyOfShipped();
      const path = join(source.root, "plugin", file);
      const bytes = readFileSync(path);
      bytes[Math.floor(bytes.length / 2)] ^= 1;
      writeFileSync(path, bytes);
      await rejectsClosed(source, `changed ${file}`);
    }
  });

  it("rejects a file of the same size with other content, a truncated file, an extra file and a missing file", async () => {
    const edits: Array<[string, (root: string) => void]> = [
      ["truncated", (root) => { const path = join(root, "plugin/skills/mpw/references/image/surface-contracts.md"); writeFileSync(path, readFileSync(path).subarray(0, 100)); }],
      ["extra file", (root) => writeFileSync(join(root, "plugin/skills/mpw/references/extra.md"), "added")],
      ["extra script", (root) => { mkdirSync(join(root, "plugin/scripts")); writeFileSync(join(root, "plugin/scripts/run.mjs"), "process.exit(0)"); }],
      ["missing file", (root) => rmSync(join(root, "plugin/skills/mpw/references/image/from-image.md"))],
      ["missing kernel", (root) => rmSync(join(root, "plugin/skills/mpw/SKILL.md"))],
      ["symlink instead of a file", (root) => { const path = join(root, "plugin/skills/mpw/references/image/from-image.md"); const bytes = readFileSync(path); rmSync(path); writeFileSync(join(root, "elsewhere.md"), bytes); symlinkSync(join(root, "elsewhere.md"), path); }],
      ["symlinked directory", (root) => { const path = join(root, "plugin/skills/mpw/references/licenses"); cpSync(path, join(root, "licenses-copy"), { recursive: true }); rmSync(path, { recursive: true }); symlinkSync(join(root, "licenses-copy"), path); }],
    ];
    for (const [why, edit] of edits) {
      const source = copyOfShipped();
      edit(source.root);
      await rejectsClosed(source, why);
    }
  });

  it("rejects a manifest that is not the pinned one, even when it is consistent with the files", async () => {
    // An attacker (or a careless edit) changes a reference and regenerates the manifest to match: the pin in code still differs.
    const source = await writeMpwFixtureBundle(fresh("self-consistent"));
    const forged = { root: source.root, pin: { ...source.pin, manifestSha256: PINNED_MPW.manifestSha256 } };
    await rejectsClosed(forged, "self-consistent forgery");
    const manifestPath = join(source.root, "manifest.json");
    writeFileSync(manifestPath, `${readFileSync(manifestPath, "utf8")} `);
    await rejectsClosed(source, "manifest changed after pinning");
  });

  it("rejects a malformed manifest", async () => {
    const mutate = async (edit: (manifest: Record<string, unknown>) => void) => {
      const source = await writeMpwFixtureBundle(fresh("manifest"));
      const manifestPath = join(source.root, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      edit(manifest);
      const text = `${JSON.stringify(manifest, null, 2)}\n`;
      writeFileSync(manifestPath, text);
      const { createHash } = await import("node:crypto");
      return { root: source.root, pin: { ...source.pin, manifestSha256: createHash("sha256").update(text).digest("hex") } };
    };
    const files = (manifest: Record<string, unknown>) => manifest.files as Array<Record<string, unknown>>;
    await rejectsClosed(await mutate((m) => { m.schema = "other/1"; }), "schema");
    await rejectsClosed(await mutate((m) => { m.license = "GPL-3.0"; }), "license");
    await rejectsClosed(await mutate((m) => { m.version = "0.0.1"; }), "version differs from the pin");
    await rejectsClosed(await mutate((m) => { files(m)[0]!.path = "../escape.md"; }), "path escape");
    await rejectsClosed(await mutate((m) => { files(m)[0]!.path = "/abs.md"; }), "absolute path");
    await rejectsClosed(await mutate((m) => { files(m).push({ ...files(m)[0]! }); }), "duplicate entry");
    await rejectsClosed(await mutate((m) => { files(m).reverse(); }), "out of order");
    await rejectsClosed(await mutate((m) => { files(m)[0]!.sha256 = "xyz"; }), "bad hash");
    await rejectsClosed(await mutate((m) => { files(m)[0]!.bytes = -1; }), "bad size");
    await rejectsClosed(await mutate((m) => { m.files = []; }), "empty");
  });

  it("rejects a bundle whose plugin identity or licence is not MPW under MIT", async () => {
    await rejectsClosed(await writeMpwFixtureBundle(fresh("name"), { files: { ".claude-plugin/plugin.json": JSON.stringify({ name: "other", version: "3.3.13", license: "MIT" }) } }), "name");
    await rejectsClosed(await writeMpwFixtureBundle(fresh("lic"), { files: { LICENSE: "All rights reserved" } }), "licence text");
    await rejectsClosed(await writeMpwFixtureBundle(fresh("ver"), { files: { "skills/mpw/SKILL.md": "---\nversion: \"1.0.0\"\n---\n## 작성과 검수" } }), "kernel version");
    await rejectsClosed(await writeMpwFixtureBundle(fresh("gone"), { omit: ["skills/mpw/LICENSE"] }), "required file");
    await rejectsClosed({ root: fresh("absent"), pin: PINNED_MPW }, "no bundle at all");
  });

  it("rejects a bundle that is consistent with its pin but whose version is not major.minor.patch", async () => {
    // The Claude lane refuses such a version (tests/mpw-claude.test.mjs); the server loader must not accept what it refuses.
    for (const version of ["3.4.0-rc.1", "3.4.0+build", "3.4", "3.4.0.1", "v3.4.0", " 3.4.0"]) {
      await rejectsClosed(await writeMpwFixtureBundle(fresh("form"), { version }), JSON.stringify(version));
    }
    assert.equal((await verifyMpwBundle(await writeMpwFixtureBundle(fresh("form"), { version: "3.4.0" }))).version, "3.4.0");
  });
});

describe("scripts/sync-mpw.mjs", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-C", cwd, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: work } }).trim();

  // A canonical checkout in miniature: its own scripts/build_plugin.mjs builds plugins/mpw, as the real one does.
  function canonical(files: Record<string, string>, tag = "v1.2.3") {
    const dir = fresh("canonical");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts/build_plugin.mjs"), `import fs from "node:fs"; import path from "node:path";
const out = process.argv[process.argv.indexOf("--out") + 1];
const files = ${JSON.stringify(files)};
for (const [name, text] of Object.entries(files)) { const target = path.join(out, "plugins/mpw", name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
`);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "release");
    git(dir, "tag", tag);
    return dir;
  }
  const MIT = "MIT License\n\nPermission is hereby granted, free of charge";
  const built = (version: string) => ({
    ".codex-plugin/plugin.json": JSON.stringify({ name: "mpw", version, license: "MIT" }),
    ".claude-plugin/plugin.json": JSON.stringify({ name: "mpw", version, license: "MIT" }),
    LICENSE: MIT, "assets/icon.png": "not shipped", "skills/mpw/LICENSE": MIT,
    "skills/mpw/SKILL.md": `---\nversion: "${version}"\n---\n## 작성과 검수`,
    "skills/mpw/references/a.md": "reference a", "skills/mpw/references/sub/b.md": "reference b",
    "skills/mpw/scripts/run.mjs": "not shipped", "skills/mpw/README.md": "not shipped",
  });
  const sync = (source: string, dest: string, pinned: string, ...extra: string[]) => spawnSync(process.execPath, [join(repo, "scripts/sync-mpw.mjs"), "--source", source, "--tag", "v1.2.3", "--dest", dest, "--pinned", pinned, ...extra],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: work } });
  const pinOf = (pinned: string): MpwBundleSource["pin"] => ({
    version: /version: "([^"]+)"/.exec(readFileSync(pinned, "utf8"))![1]!,
    manifestSha256: /manifestSha256: "([0-9a-f]{64})"/.exec(readFileSync(pinned, "utf8"))![1]!,
  });

  it("builds the bundle from a tag without touching the canonical checkout, keeps only what the app reads, and records where it came from", async () => {
    const source = canonical(built("1.2.3"));
    const before = { head: git(source, "rev-parse", "HEAD"), status: git(source, "status", "--porcelain", "--ignored"), refs: git(source, "for-each-ref") };
    const dest = fresh("dest"), pinned = join(fresh("pin"), "pinned.ts");
    const run = sync(source, dest, pinned);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual({ head: git(source, "rev-parse", "HEAD"), status: git(source, "status", "--porcelain", "--ignored"), refs: git(source, "for-each-ref") }, before, "the canonical checkout is untouched");
    const onDisk = readdirSync(join(dest, "plugin"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(join(dest, "plugin").length + 1)).sort();
    assert.deepEqual(onDisk, [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "LICENSE", "skills/mpw/LICENSE", "skills/mpw/SKILL.md", "skills/mpw/references/a.md", "skills/mpw/references/sub/b.md"]);
    const manifest = JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8"));
    assert.equal(manifest.source.commit, git(source, "rev-parse", "v1.2.3^{commit}"));
    assert.equal(manifest.source.tag, "v1.2.3");
    assert.equal(manifest.version, "1.2.3");
    const bundle = await verifyMpwBundle({ root: dest, pin: pinOf(pinned) });
    assert.equal(bundle.version, "1.2.3");
    assert.match(readFileSync(pinned, "utf8"), new RegExp(`commit: "${manifest.source.commit}"`));
    // Running it again gives the same bytes.
    const again = sync(source, dest, pinned);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(join(dest, "manifest.json"), "utf8"), `${JSON.stringify(manifest, null, 2)}\n`);
  });

  it("--check passes on a matching copy and fails on drift, without writing", () => {
    const source = canonical(built("1.2.3"));
    const dest = fresh("dest"), pinned = join(fresh("pin"), "pinned.ts");
    assert.equal(sync(source, dest, pinned).status, 0);
    assert.equal(sync(source, dest, pinned, "--check").status, 0);
    writeFileSync(join(dest, "plugin/skills/mpw/references/a.md"), "edited");
    const drift = sync(source, dest, pinned, "--check");
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /references\/a\.md/);
    assert.equal(readFileSync(join(dest, "plugin/skills/mpw/references/a.md"), "utf8"), "edited", "--check does not repair");
  });

  it("refuses a release whose dist tag differs from the build", () => {
    const source = canonical(built("1.2.3"));
    // A dist tag whose plugin tree differs from what the build produces.
    for (const [name, text] of Object.entries({ ...built("1.2.3"), "skills/mpw/references/a.md": "tampered in the release" })) {
      mkdirSync(join(source, "plugins/mpw", name, ".."), { recursive: true });
      writeFileSync(join(source, "plugins/mpw", name), text);
    }
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "dist");
    git(source, "tag", "mpw-plugin-v1.2.3");
    const run = sync(source, fresh("dest"), join(fresh("pin"), "pinned.ts"));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /differs between the build of v1\.2\.3 and the released plugin/);
  });

  it("refuses an unknown tag and a malformed one", () => {
    const source = canonical(built("1.2.3"));
    const missing = spawnSync(process.execPath, [join(repo, "scripts/sync-mpw.mjs"), "--source", source, "--tag", "v9.9.9", "--dest", fresh("d"), "--pinned", join(fresh("p"), "pinned.ts")], { encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /no tag v9\.9\.9/);
    const malformed = spawnSync(process.execPath, [join(repo, "scripts/sync-mpw.mjs"), "--source", source, "--tag", "main"], { encoding: "utf8" });
    assert.equal(malformed.status, 1);
  });
});
