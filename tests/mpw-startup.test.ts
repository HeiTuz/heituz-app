import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { activeMpwSource, freezeActiveMpwSource, resetActiveMpwSourceForTests } from "../lib/mpw/active.ts";
import { bundledMpwSource, type MpwBundleSource } from "../lib/mpw/bundle.ts";
import { createInstalledClaudeEnhancer } from "../lib/mpw/installed-claude.ts";
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from "../lib/mpw/installed-policy.ts";
import type { ClaudeEnhancementPlan } from "../lib/mpw/local-claude.ts";
import { resolveStartupMpwSource, type MpwStartupOptions } from "../lib/mpw/startup.ts";
import { EMPTY_MPW_STATE, mpwStatePath, mpwUpdateDir, mpwVersionDirName, readMpwState, writeMpwState, type MpwUpdateState } from "../lib/mpw/update-state.ts";
import { MPW_LEFTOVER_MAX_AGE_MS } from "../lib/mpw/update-store.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";
import { installMpwFixtureRelease, KEY_A, KEY_B, KEY_C, mpwPointer, signMpwChannel } from "./_mpwChannelFixture.mjs";
import { SHIPPED_FIXTURE_MARK, SHIPPED_FIXTURE_VERSION, writeShippedMpwFixture } from "./_mpwUpdateHarness.ts";

/**
 * Which MPW a server works with is decided once at its start (lib/mpw/startup.ts). A downloaded release is used only
 * when its signed channel file, its version and its files all check out again; anything else falls back to the payload
 * the app ships, and with updates off the state folder is not read at all.
 */

const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-startup-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterEach(() => resetActiveMpwSourceForTests());
let counter = 0;
const freshConfigDir = () => join(work, `config-${counter++}`);
const TRUSTED = [KEY_A.trusted];
const ETAG = '"channel-etag"';
type Release = Awaited<ReturnType<typeof installMpwFixtureRelease>>;

// A stand-in shipped payload of a fixed version: what counts as newer here does not move when the pin in code does.
const SHIPPED = await writeShippedMpwFixture(join(work, "shipped"));
// Releases nothing refers to are collected once they are an hour old; these starts happen after that hour unless a test says when.
const LATER = () => Date.now() + 2 * MPW_LEFTOVER_MAX_AGE_MS;
const start = (configDir: string, options: Partial<MpwStartupOptions> = {}) => resolveStartupMpwSource({ enabled: true, configDir, keys: TRUSTED, bundled: SHIPPED, now: LATER, ...options });
const save = (configDir: string, state: Partial<MpwUpdateState>) => writeMpwState(configDir, { ...EMPTY_MPW_STATE, etag: ETAG, ...state });
const versionDirs = (configDir: string) => readdirSync(join(mpwUpdateDir(configDir), "versions")).sort();
const dirOf = (release: Release) => mpwVersionDirName(release.pin);
/** Every path under a folder with its content, to show that nothing was read into a change. */
const snapshot = (dir: string) => (readdirSync(dir, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
  .map((entry) => `${join(entry.parentPath, entry.name)}${entry.isFile() ? `=${readFileSync(join(entry.parentPath, entry.name), "hex")}` : "/"}`).sort();
const shipped = { source: SHIPPED, origin: "bundled", promoted: false, dropped: [] };
// With no `bundled` handed in, the payload is the one the app really ships.
const reallyShipped = { ...shipped, source: bundledMpwSource() };
const droppedOf = (resolution: Awaited<ReturnType<typeof start>>) => resolution.dropped.map((entry) => `${entry.slot} ${entry.version}: ${entry.reason}`);

describe("the MPW source at server start", () => {
  it("is the shipped payload when nothing was ever downloaded, and creates nothing", async () => {
    const configDir = freshConfigDir();
    assert.deepEqual(await start(configDir), shipped);
    assert.equal(existsSync(configDir), false);
    mkdirSync(configDir);
    assert.deepEqual(await start(configDir), shipped);
    assert.deepEqual(readdirSync(configDir), []);
  });

  it("does not read the state folder while updates are off, whatever waits there", async () => {
    const configDir = freshConfigDir();
    const pending = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: pending.pin });
    mkdirSync(join(mpwUpdateDir(configDir), "staging-old"));
    utimesSync(join(mpwUpdateDir(configDir), "staging-old"), new Date(0), new Date(0));
    const before = snapshot(configDir);
    assert.deepEqual(await resolveStartupMpwSource({ enabled: false, configDir, keys: TRUSTED }), reallyShipped);
    assert.deepEqual(snapshot(configDir), before, "nothing promoted, dropped or collected");
    // The folder need not even be readable as one.
    const file = freshConfigDir();
    writeFileSync(file, "not a folder");
    assert.deepEqual(await resolveStartupMpwSource({ enabled: false, configDir: file }), reallyShipped);
  });

  it("promotes a waiting release, and keeps it at the starts after", async () => {
    const configDir = freshConfigDir();
    const pending = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: pending.pin });

    const first = await start(configDir);
    assert.deepEqual(first, { source: { root: pending.root, pin: pending.pin }, origin: "updated", promoted: true, dropped: [] });
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, active: pending.pin, etag: ETAG, floor: "3.4.3" });

    const second = await start(configDir);
    assert.deepEqual(second, { ...first, promoted: false });
    assert.deepEqual(versionDirs(configDir), [dirOf(pending)]);
  });

  it("keeps the release it replaced as the previous one, and collects the one before that", async () => {
    const configDir = freshConfigDir();
    const a = await installMpwFixtureRelease(configDir, { version: "3.4.1" });
    const b = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
    const c = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: a.pin, pending: b.pin });
    assert.equal((await start(configDir)).source.root, b.root);
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, active: b.pin, previous: a.pin, etag: ETAG, floor: "3.4.2" });
    assert.deepEqual(versionDirs(configDir), [dirOf(a), dirOf(b)], "the release not in the state is collected");

    const c2 = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    assert.equal(c2.root, c.root);
    await save(configDir, { active: b.pin, previous: a.pin, pending: c.pin });
    assert.equal((await start(configDir)).source.root, c.root);
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, active: c.pin, previous: b.pin, etag: ETAG, floor: "3.4.3" });
    assert.deepEqual(versionDirs(configDir), [dirOf(b), dirOf(c)]);
  });

  it("stops every MPW call of the run in which an active release was changed, and falls back at the next start", async () => {
    const configDir = freshConfigDir();
    const pending = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: pending.pin });
    freezeActiveMpwSource((await start(configDir)).source);
    assert.match(await loadInstalledMpwWritingPolicy(), /CANARY_MPWPOLICY/);

    const path = join(pending.root, "plugin/skills/mpw/references/image/surface-contracts.md");
    const bytes = readFileSync(path);
    bytes[3]! ^= 1;
    writeFileSync(path, bytes);
    // The process keeps the source it fixed: it does not move to the shipped payload half-way.
    for (let call = 0; call < 3; call += 1) {
      await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
      await assert.rejects(loadInstalledMpwPolicy(undefined, true), { code: "MPW_ASSET_UNAVAILABLE" });
    }
    assert.equal(activeMpwSource().root, pending.root);

    resetActiveMpwSourceForTests();
    const next = await start(configDir);
    assert.deepEqual({ ...next, dropped: droppedOf(next) }, { ...shipped, dropped: [`active 3.4.3: bundle: skills/mpw/references/image/surface-contracts.md differs from the manifest`] });
    // The dropped release is forgotten, with the ETag: the next check asks the channel afresh and fetches it again.
    // What stays is how high this install has been, so the channel cannot hand it anything older.
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, floor: "3.4.3" });
    assert.deepEqual(versionDirs(configDir), []);
    freezeActiveMpwSource(next.source);
    const policy = await loadInstalledMpwWritingPolicy();
    assert.ok(policy.includes(SHIPPED_FIXTURE_MARK) && !policy.includes("CANARY_MPWPOLICY"));
  });

  it("falls back to the active release when the waiting one is damaged, and to the shipped payload when both are", async () => {
    const configDir = freshConfigDir();
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
    const pending = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin, pending: pending.pin });
    rmSync(join(pending.root, "plugin/LICENSE"));
    const first = await start(configDir);
    assert.deepEqual({ ...first, dropped: droppedOf(first) }, { source: { root: active.root, pin: active.pin }, origin: "updated", promoted: false,
      dropped: ["pending 3.4.3: bundle: plugin directory does not hold exactly the listed files"] });
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, active: active.pin, floor: "3.4.2" });
    assert.deepEqual(versionDirs(configDir), [dirOf(active)]);

    const again = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin, pending: again.pin });
    rmSync(join(again.root, "manifest.json"));
    writeFileSync(join(active.root, "plugin/skills/mpw/SKILL.md"), "edited");
    const second = await start(configDir);
    assert.deepEqual({ ...second, dropped: droppedOf(second).map((line) => line.split(":")[0]) }, { ...shipped, dropped: ["pending 3.4.3", "active 3.4.2"] });
    assert.deepEqual(await readMpwState(configDir), EMPTY_MPW_STATE);
  });

  it("refuses a release whose channel file no trusted key signed", async () => {
    const forgeries: Array<[string, (release: Release) => string, string]> = [
      // Consistent in itself - manifest, files and pointer all agree - but signed with a key the app does not trust.
      ["an untrusted key under its own id", (release) => signMpwChannel(release.pointer, KEY_C), "channel-unknown-kid"],
      ["an untrusted key under a trusted id", (release) => signMpwChannel(release.pointer, KEY_C, { kid: "test-a" }), "channel-signature"],
      ["no signature", (release) => JSON.stringify({ pointer: JSON.stringify(release.pointer), kid: "test-a", sig: "" }), "channel-signature"],
      ["no channel file", () => "", "channel-not-json"],
      ["a trusted signature for another release", () => signMpwChannel(mpwPointer({ version: "3.4.4" })), "channel-mismatch"],
      ["a trusted signature for other content of this version", () => signMpwChannel(mpwPointer({ version: "3.4.3", manifestSha256: "f".repeat(64) })), "channel-mismatch"],
    ];
    for (const slot of ["pending", "active"] as const) {
      for (const [why, forge, reason] of forgeries) {
        const configDir = freshConfigDir();
        const release = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
        writeFileSync(join(release.root, "channel.json"), forge(release));
        await save(configDir, { [slot]: release.pin });
        const resolution = await start(configDir);
        assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { ...shipped, dropped: [`${slot} 3.4.3: ${reason}`] }, `${slot}: ${why}`);
        assert.deepEqual(await readMpwState(configDir), EMPTY_MPW_STATE, why);
        assert.deepEqual(versionDirs(configDir), [], why);
      }
    }
    const missing = freshConfigDir();
    const release = await installMpwFixtureRelease(missing, { version: "3.4.3" });
    rmSync(join(release.root, "channel.json"));
    await save(missing, { active: release.pin });
    assert.deepEqual(droppedOf(await start(missing)), ["active 3.4.3: channel-unreadable"]);
    // A state that names a release that is not there at all.
    const absent = freshConfigDir();
    await save(absent, { pending: { version: "3.4.3", manifestSha256: "e".repeat(64) } });
    assert.deepEqual(droppedOf(await start(absent)), ["pending 3.4.3: folder-absent"]);
  });

  it("accepts nothing while the app has no key, and drops a release signed by a key that was removed", async () => {
    const configDir = freshConfigDir();
    const release = await installMpwFixtureRelease(configDir, { version: "3.4.3", key: KEY_B });
    await save(configDir, { active: release.pin });
    // While both keys are trusted the release signed by the older one stays in use.
    assert.equal((await start(configDir, { keys: [KEY_A.trusted, KEY_B.trusted] })).source.root, release.root);
    const removed = await start(configDir, { keys: [KEY_A.trusted] });
    assert.deepEqual({ ...removed, dropped: droppedOf(removed) }, { ...shipped, dropped: ["active 3.4.3: channel-unknown-kid"] });
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, floor: "3.4.3" });

    const keyless = freshConfigDir();
    const valid = await installMpwFixtureRelease(keyless, { version: "3.4.3" });
    await save(keyless, { pending: valid.pin });
    // No `keys`: the app's own list, which is empty.
    const resolution = await resolveStartupMpwSource({ enabled: true, configDir: keyless });
    assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { ...reallyShipped, dropped: ["pending 3.4.3: channel-no-keys"] });
  });

  it("uses the shipped payload once it is as new as the downloaded one, or of another major", async () => {
    const cases: Array<[string, string, string]> = [
      // Other content than the shipped payload is no reason to prefer the download: the app carries that version.
      [SHIPPED_FIXTURE_VERSION, "same-version-as-shipped", "the same version"],
      ["3.3.12", "version-older", "an older one"],
      ["3.2.99", "version-older", "an older minor"],
      ["4.0.0", "version-major", "the next major"],
      ["2.99.0", "version-major", "an earlier major"],
    ];
    for (const [version, reason, why] of cases) {
      const configDir = freshConfigDir();
      const release = await installMpwFixtureRelease(configDir, { version });
      await save(configDir, { active: release.pin });
      const resolution = await start(configDir);
      assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { ...shipped, dropped: [`active ${version}: ${reason}`] }, why);
      assert.deepEqual(versionDirs(configDir), [], why);
    }
    // After an app update: the payload the app now ships has caught up with what was downloaded, and with the one before it.
    const configDir = freshConfigDir();
    const previous = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin, previous: previous.pin });
    const bundled: MpwBundleSource = await writeMpwFixtureBundle(join(work, `shipped-${counter++}`), { version: "3.4.3", reference: true, files: { "skills/mpw/references/note.md": "shipped build" } });
    assert.notEqual(bundled.pin.manifestSha256, active.pin.manifestSha256);
    assert.equal((await start(configDir, { bundled: { root: bundled.root, pin: { ...bundled.pin, version: "3.4.1" } } })).source.root, active.root, "still newer than a 3.4.1 app");
    const resolution = await start(configDir, { bundled });
    assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { source: bundled, origin: "bundled", promoted: false, dropped: ["active 3.4.3: same-version-as-shipped"] });
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, floor: "3.4.3" });
    assert.deepEqual(versionDirs(configDir), []);
  });

  it("refuses a release of a loader contract this build does not read, and a waiting one that is not newer than the active one", async () => {
    const configDir = freshConfigDir();
    const release = await installMpwFixtureRelease(configDir, { version: "3.4.3", pointer: { loader: 2 } });
    await save(configDir, { pending: release.pin });
    assert.deepEqual(droppedOf(await start(configDir)), ["pending 3.4.3: version-loader"]);

    const other = freshConfigDir();
    const active = await installMpwFixtureRelease(other, { version: "3.4.3" });
    const older = await installMpwFixtureRelease(other, { version: "3.4.2" });
    await save(other, { active: active.pin, pending: older.pin });
    const resolution = await start(other);
    assert.equal(resolution.source.root, active.root);
    assert.deepEqual(droppedOf(resolution), ["pending 3.4.2: not-newer-than-active"]);
    assert.deepEqual(versionDirs(other), [dirOf(active)]);
  });

  it("refuses a downloaded release this build cannot read, though it is signed", async () => {
    const configDir = freshConfigDir();
    const release = await installMpwFixtureRelease(configDir, { version: "3.4.3", files: { "skills/mpw/references/image/surface-contracts.md": "## A new layout\nno section this build cuts by" } });
    await save(configDir, { pending: release.pin });
    assert.deepEqual(droppedOf(await start(configDir)), ["pending 3.4.3: loader: the server loader cannot read this payload"]);
    const scripted = freshConfigDir();
    const withScript = await installMpwFixtureRelease(scripted, { version: "3.4.3", files: { "skills/mpw/references/run.sh": "exit 0" } });
    await save(scripted, { active: withScript.pin });
    assert.deepEqual(droppedOf(await start(scripted)), ["active 3.4.3: paths: a file is outside what a payload may hold"]);
  });

  it("does not go back below the highest release it has held, whatever the state names", async () => {
    // 3.4.5 was in use and is gone; a release that was validly signed in its day is put in its place.
    for (const slot of ["active", "pending"] as const) {
      const configDir = freshConfigDir();
      const old = await installMpwFixtureRelease(configDir, { version: "3.4.1" });
      await save(configDir, { [slot]: old.pin, floor: "3.4.5" });
      const resolution = await start(configDir);
      assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { ...shipped, dropped: [`${slot} 3.4.1: version-older`] });
      assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, floor: "3.4.5" });
    }
    // The highest one itself is taken again, and a start raises the mark to the release it runs.
    const configDir = freshConfigDir();
    const same = await installMpwFixtureRelease(configDir, { version: "3.4.5" });
    await save(configDir, { pending: same.pin, floor: "3.4.5" });
    assert.equal((await start(configDir)).source.root, same.root);
    const newer = await installMpwFixtureRelease(configDir, { version: "3.4.6" });
    await save(configDir, { active: same.pin, pending: newer.pin, floor: "3.4.5" });
    assert.equal((await start(configDir)).source.root, newer.root);
    assert.equal((await readMpwState(configDir)).floor, "3.4.6");
  });

  it("leaves every release where it is when the state file is there but cannot be read", async () => {
    const configDir = freshConfigDir();
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin });
    const saved = readFileSync(mpwStatePath(configDir));
    // A folder where the file is: reading fails with something other than "no such file", whoever runs the test.
    rmSync(mpwStatePath(configDir));
    mkdirSync(mpwStatePath(configDir));
    const before = snapshot(configDir);
    assert.deepEqual(await start(configDir), shipped);
    assert.deepEqual(snapshot(configDir), before, "no release collected, nothing written");
    rmSync(mpwStatePath(configDir), { recursive: true });
    writeFileSync(mpwStatePath(configDir), saved);
    // The same for a file this user may not read (root reads every file, so not as root).
    if (process.getuid?.() !== 0) {
      chmodSync(mpwStatePath(configDir), 0o000);
      try { assert.deepEqual(await start(configDir), shipped); } finally { chmodSync(mpwStatePath(configDir), 0o600); }
      assert.deepEqual(versionDirs(configDir), [dirOf(active)]);
      assert.deepEqual(readFileSync(mpwStatePath(configDir)), saved);
    }
    // Readable again: the release is still there and still the active one.
    assert.equal((await start(configDir)).source.root, active.root);
  });

  it("keeps a release no state names yet while it is young, and removes one that failed its checks at once", async () => {
    const configDir = freshConfigDir();
    const fetched = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    const now = Date.now();
    // Moved into versions/ by the check of another process, which has not written the state yet.
    assert.deepEqual(await start(configDir, { now: () => now }), shipped);
    assert.deepEqual(versionDirs(configDir), [dirOf(fetched)]);
    await save(configDir, { pending: fetched.pin });
    assert.equal((await start(configDir, { now: () => now })).source.root, fetched.root, "noted since, and promoted");

    // Left for an hour, a release no state names is collected.
    const orphan = await installMpwFixtureRelease(configDir, { version: "3.4.1" });
    await start(configDir, { now: () => now + MPW_LEFTOVER_MAX_AGE_MS - 60_000 });
    assert.deepEqual(versionDirs(configDir), [dirOf(orphan), dirOf(fetched)]);
    await start(configDir, { now: () => Date.now() + MPW_LEFTOVER_MAX_AGE_MS + 60_000 });
    assert.deepEqual(versionDirs(configDir), [dirOf(fetched)]);

    writeFileSync(join(fetched.root, "plugin/LICENSE"), "edited");
    assert.equal((await start(configDir, { now: () => now })).dropped.length, 1);
    assert.deepEqual(versionDirs(configDir), [], "however young");
  });

  it("ignores what a stopped run left behind, and removes it once it is old", async () => {
    const configDir = freshConfigDir();
    const base = mpwUpdateDir(configDir);
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin });
    // A download that stopped half-way, with a whole release inside, and a state file that was never renamed into place.
    cpSync(active.root, join(base, "staging-0123456789abcdef"), { recursive: true });
    writeFileSync(join(base, "state.json.4242.half.tmp"), JSON.stringify({ ...EMPTY_MPW_STATE, pending: { version: "3.9.9", manifestSha256: "9".repeat(64) } }).slice(0, 40));
    const now = Date.now();

    const soon = await start(configDir, { now: () => now });
    assert.deepEqual(soon, { source: { root: active.root, pin: active.pin }, origin: "updated", promoted: false, dropped: [] });
    assert.deepEqual(readdirSync(base).sort(), ["staging-0123456789abcdef", "state.json", "state.json.4242.half.tmp", "versions"], "another run may still be writing them");

    const later = await start(configDir, { now: () => now + MPW_LEFTOVER_MAX_AGE_MS + 60_000 });
    assert.deepEqual(later, soon);
    assert.deepEqual(readdirSync(base).sort(), ["state.json", "versions"]);

    // A state file that is not one: no state, so the shipped payload, and the releases nothing refers to are collected.
    writeFileSync(mpwStatePath(configDir), "{\"active\":");
    assert.deepEqual(await start(configDir), shipped);
    assert.deepEqual(versionDirs(configDir), []);
  });

  it("answers with the shipped payload instead of throwing when the folder cannot be used", async () => {
    const file = freshConfigDir();
    writeFileSync(file, "not a folder");
    assert.deepEqual(await start(file), shipped);
    const blocked = freshConfigDir();
    mkdirSync(blocked);
    writeFileSync(mpwUpdateDir(blocked), "a file where the folder should be");
    assert.deepEqual(await start(blocked), shipped);
    assert.deepEqual(await start(""), shipped);
    assert.deepEqual(await start(freshConfigDir(), { bundled: { root: "/nowhere", pin: { version: "not a version", manifestSha256: "" } } }),
      { source: { root: "/nowhere", pin: { version: "not a version", manifestSha256: "" } }, origin: "bundled", promoted: false, dropped: [] });
  });
});

describe("a downloaded release as the active source", () => {
  it("is the one root both the server loader and the Claude lane read", async () => {
    const configDir = freshConfigDir();
    const pending = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: pending.pin });
    const resolution = await start(configDir);
    freezeActiveMpwSource(resolution.source);
    assert.deepEqual(activeMpwSource(), { root: pending.root, pin: pending.pin });

    assert.match(await loadInstalledMpwWritingPolicy(), /CANARY_MPWPOLICY/);
    assert.match(await loadInstalledMpwWritingPolicy(undefined, true), /CANARY_ROLES/);
    assert.match(await loadInstalledMpwPolicy(), /CANARY_S2/);
    if (process.platform !== "darwin") return;

    // A stand-in for the user's Claude Code (never run): a file named after a supported version with a Mach-O header.
    const cli = join(mkdtempSync(join(work, "cli-")), "2.1.295");
    writeFileSync(cli, Buffer.from("cffaedfe00000000", "hex"), { mode: 0o700 });
    const saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
    process.env.IMGGEN2_MPW_CLAUDE_CLI = cli;
    try {
      const plans: ClaudeEnhancementPlan[] = [];
      const enhancer = createInstalledClaudeEnhancer(async (plan) => {
        plans.push(plan);
        return JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { status: "ready", finalPrompt: "Claude final" } });
      });
      assert.ok(enhancer, "the Claude lane accepts the downloaded version, which is not the shipped one");
      assert.notEqual(pending.pin.version, SHIPPED_FIXTURE_VERSION);
      assert.deepEqual(await enhancer.enhance({ input: "Input", model: "sonnet" }), { finalPrompt: "Claude final" });
      const pluginDir = plans[0]!.args[plans[0]!.args.indexOf("--plugin-dir") + 1];
      assert.equal(pluginDir, realpathSync(join(pending.root, "plugin")));
      assert.equal(pluginDir, join(activeMpwSource().root, "plugin"));

      // One edit under that root stops both.
      writeFileSync(join(pending.root, "plugin/skills/mpw/references/image/from-image.md"), "edited");
      await assert.rejects(enhancer.enhance({ input: "Input", model: "sonnet" }), { code: "MPW_ASSET_UNAVAILABLE" });
      await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
      assert.equal(plans.length, 1);
    } finally {
      if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
    }
  });
});
