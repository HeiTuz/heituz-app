import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { MpwBundleError, verifyMpwBundle } from "../lib/mpw/bundle.ts";
import { checkMpwBundleCompat } from "../lib/mpw/compat.ts";
import { EMPTY_MPW_STATE, loadMpwState, mpwStatePath, mpwUpdateDir, mpwVersionDirName, mpwVersionRoot, normalizeMpwEtag, parseMpwState, readMpwState, updateMpwState,
  writeMpwState, type MpwUpdateState } from "../lib/mpw/update-state.ts";
import { collectMpwGarbage, commitMpwStaging, createMpwStaging, MPW_LEFTOVER_MAX_AGE_MS, removeMpwStaging, writeMpwStagedBundle } from "../lib/mpw/update-store.ts";
import { buildMpwFixtureRelease, installMpwFixtureRelease } from "./_mpwChannelFixture.mjs";

/**
 * The note about downloaded MPW releases (`<configDir>/mpw/state.json`) and the folders they live in. The file is always
 * the old one or the new one, a release reaches `versions/` whole or not at all, and what a stopped run leaves behind is
 * ignored and later removed.
 */

const work = mkdtempSync(join(tmpdir(), "imggen2-mpw-state-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let counter = 0;
const freshConfigDir = () => join(work, `config-${counter++}`);
const pinOf = (version: string, fill = "a") => ({ version, manifestSha256: fill.repeat(64) });
const FULL: MpwUpdateState = { active: pinOf("3.4.2"), previous: pinOf("3.4.1", "b"), pending: pinOf("3.4.3", "c"),
  lastCheck: { at: "2026-11-10T03:00:00.000Z", outcome: "pending", detail: "3.4.3" }, etag: 'W/"abc123"', floor: "3.4.3" };
const filesOf = (release: { files: Record<string, string> }) => new Map(Object.entries(release.files).map(([path, text]) => [path, Buffer.from(text)]));
const contentOf = (release: ReturnType<typeof buildMpwFixtureRelease>) => ({ channelText: release.channelText, manifestText: release.manifest, files: filesOf(release) });
const HOUR = MPW_LEFTOVER_MAX_AGE_MS;

describe("the saved update state", () => {
  it("is empty when there is no file, and comes back as it was written", async () => {
    const configDir = freshConfigDir();
    assert.deepEqual(await readMpwState(configDir), EMPTY_MPW_STATE);
    assert.equal(existsSync(configDir), false, "reading creates nothing");
    await writeMpwState(configDir, FULL);
    assert.deepEqual(await readMpwState(configDir), FULL);
    assert.deepEqual(JSON.parse(readFileSync(mpwStatePath(configDir), "utf8")), FULL);
    assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), ["state.json"], "no temporary file stays");
    await writeMpwState(configDir, EMPTY_MPW_STATE);
    assert.deepEqual(await readMpwState(configDir), EMPTY_MPW_STATE);
  });

  it("counts a file that is not exactly this shape as no state", async () => {
    const texts = ["", "{", "null", "[]", JSON.stringify({ ...FULL, extra: 1 }), JSON.stringify({ active: null }),
      JSON.stringify({ ...FULL, active: { version: "3.4.2" } }), JSON.stringify({ ...FULL, active: { ...pinOf("3.4.2"), root: "/elsewhere" } }),
      JSON.stringify({ ...FULL, pending: pinOf("3.4.3-rc1") }), JSON.stringify({ ...FULL, pending: pinOf("../../escape") }),
      JSON.stringify({ ...FULL, previous: { version: "3.4.1", manifestSha256: "../../../../etc" } }), JSON.stringify({ ...FULL, active: "3.4.2" }),
      JSON.stringify({ ...FULL, etag: "abc\r\nX-Injected: 1" }), JSON.stringify({ ...FULL, etag: 7 }),
      JSON.stringify({ ...FULL, lastCheck: { at: "yesterday", outcome: "pending" } }), JSON.stringify({ ...FULL, lastCheck: { at: FULL.lastCheck!.at, outcome: "Not A Word" } }),
      JSON.stringify({ ...FULL, lastCheck: { ...FULL.lastCheck, more: true } }), JSON.stringify({ ...FULL, lastCheck: "ok" }),
      JSON.stringify({ ...FULL, floor: undefined }), JSON.stringify({ ...FULL, floor: "3.4" }), JSON.stringify({ ...FULL, floor: FULL.pending })];
    for (const text of texts) {
      assert.equal(parseMpwState(text), null, text);
      const configDir = freshConfigDir();
      mkdirSync(mpwUpdateDir(configDir), { recursive: true });
      writeFileSync(mpwStatePath(configDir), text);
      // Read, and found to be no state: that much is known.
      assert.deepEqual(await loadMpwState(configDir), { state: EMPTY_MPW_STATE, known: true }, text);
    }
    const huge = freshConfigDir();
    mkdirSync(mpwUpdateDir(huge), { recursive: true });
    writeFileSync(mpwStatePath(huge), `${JSON.stringify(FULL)}${" ".repeat(70_000)}`);
    assert.deepEqual(await readMpwState(huge), EMPTY_MPW_STATE);
    const folder = freshConfigDir();
    mkdirSync(mpwStatePath(folder), { recursive: true });
    assert.deepEqual(await readMpwState(folder), EMPTY_MPW_STATE, "a folder where the file should be");
  });

  it("tells a state that is not there from one that could not be read, and never writes over the second", async () => {
    assert.deepEqual(await loadMpwState(freshConfigDir()), { state: EMPTY_MPW_STATE, known: true }, "no file: no state");
    // A folder where the file is: reading fails with something other than "no such file", whoever runs the test.
    const configDir = freshConfigDir();
    mkdirSync(mpwStatePath(configDir), { recursive: true });
    assert.deepEqual(await loadMpwState(configDir), { state: EMPTY_MPW_STATE, known: false });
    // A change would be built on a state nobody read, and saving it would forget every release the real one names.
    await assert.rejects(updateMpwState(configDir, (state) => ({ ...state, etag: '"next"' })), /cannot be read/);
    assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), ["state.json"]);
    assert.deepEqual(readdirSync(mpwStatePath(configDir)), []);
    const blocked = freshConfigDir();
    writeFileSync(blocked, "a file where the config folder should be");
    assert.equal((await loadMpwState(blocked)).known, false);
  });

  it("refuses to write a state it would not read back, and leaves the saved one alone", async () => {
    const configDir = freshConfigDir();
    await writeMpwState(configDir, FULL);
    for (const bad of [{ ...FULL, etag: "no quotes" }, { ...FULL, pending: pinOf("3.4") }, { ...FULL, lastCheck: { at: "x", outcome: "ok" } }]) {
      await assert.rejects(writeMpwState(configDir, bad as MpwUpdateState), TypeError);
    }
    assert.deepEqual(await readMpwState(configDir), FULL);
    // A field a caller added by mistake is not saved.
    await writeMpwState(configDir, { ...FULL, stray: 1 } as MpwUpdateState);
    assert.deepEqual(JSON.parse(readFileSync(mpwStatePath(configDir), "utf8")), FULL);
  });

  it("keeps only an ETag in the form a server sends", () => {
    for (const etag of ['"abc"', 'W/"abc"', '""', '"3f2a-5e1b:gzip"']) assert.equal(normalizeMpwEtag(etag), etag);
    for (const etag of ["abc", '"a b"', '"a"b"', '"abc"\r\n', 'w/"abc"', `"${"a".repeat(201)}"`, "", null, undefined, 3, ['"abc"']]) assert.equal(normalizeMpwEtag(etag), null, JSON.stringify(etag));
  });

  it("names a release's folder from its content", () => {
    const pin = { version: "3.4.3", manifestSha256: `0123456789abcdef${"0".repeat(48)}` };
    assert.equal(mpwVersionDirName(pin), "3.4.3-0123456789ab");
    assert.equal(mpwVersionRoot("/config", pin), join("/config", "mpw", "versions", "3.4.3-0123456789ab"));
  });

  it("applies changes made at the same time one after another, so none is lost", async () => {
    const configDir = freshConfigDir();
    const versions = Array.from({ length: 25 }, (_unused, index) => `3.4.${index + 1}`);
    // Each change builds on what the one before it saved: with a lost update the count would fall short.
    const results = await Promise.all(versions.map((version) => updateMpwState(configDir, (state) => ({ ...state,
      pending: pinOf(version), lastCheck: { at: "2026-11-10T03:00:00.000Z", outcome: "pending", detail: String(Number(state.lastCheck?.detail ?? 0) + 1) } }))));
    assert.equal(results.at(-1)!.lastCheck!.detail, "25");
    assert.deepEqual(await readMpwState(configDir), results.at(-1));
    assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), ["state.json"]);

    // A change that returns the state it was given writes nothing.
    rmSync(mpwStatePath(configDir));
    assert.deepEqual(await updateMpwState(configDir, (state) => state), EMPTY_MPW_STATE);
    assert.equal(existsSync(mpwStatePath(configDir)), false);

    // A failed change rejects its caller and does not block the next one.
    await assert.rejects(updateMpwState(configDir, () => { throw new Error("change failed"); }), /change failed/);
    await assert.rejects(updateMpwState(configDir, (state) => ({ ...state, etag: "bad" })), TypeError);
    assert.deepEqual((await updateMpwState(configDir, (state) => ({ ...state, etag: '"next"' }))).etag, '"next"');
  });

  it("stays a whole, valid file when independent writers replace it at the same time", async () => {
    const configDir = freshConfigDir();
    const candidates = Array.from({ length: 30 }, (_unused, index): MpwUpdateState => ({ ...FULL, pending: pinOf(`3.5.${index}`), etag: `"writer-${index}"` }));
    // writeMpwState is what another process would call: no queue is shared between these.
    await Promise.all(candidates.map((state) => writeMpwState(configDir, state)));
    const saved = parseMpwState(readFileSync(mpwStatePath(configDir), "utf8"));
    assert.ok(saved, "the file parses");
    assert.ok(candidates.some((state) => JSON.stringify(state) === JSON.stringify(saved)), "it is exactly one writer's state");
    assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), ["state.json"]);
  });
});

describe("staging and the release folders", () => {
  it("writes a release into staging and moves it to versions/ in one step", async () => {
    const configDir = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const staging = await createMpwStaging(configDir);
    assert.match(staging.slice(mpwUpdateDir(configDir).length + 1), /^staging-[0-9a-f]{16}$/);
    assert.notEqual(await createMpwStaging(configDir), staging);
    await writeMpwStagedBundle(staging, contentOf(release));
    assert.deepEqual(await checkMpwBundleCompat({ root: staging, pin: release.pin }), { ok: true });
    assert.equal(existsSync(join(mpwUpdateDir(configDir), "versions")), false, "nothing is a release before it is committed");

    const root = await commitMpwStaging(configDir, staging, release.pin);
    assert.equal(root, mpwVersionRoot(configDir, release.pin));
    assert.equal(existsSync(staging), false);
    assert.equal(readFileSync(join(root, "channel.json"), "utf8"), release.channelText);
    assert.equal(readFileSync(join(root, "manifest.json"), "utf8"), release.manifest);
    assert.equal((await verifyMpwBundle({ root, pin: release.pin })).version, "3.4.3");
  });

  it("writes nothing for a payload that names a file outside the plugin directory or one the app does not read", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const outside = join(work, `outside-${counter++}.md`);
    for (const path of ["../escape.md", "../../escape.md", outside, "skills/mpw/references/../../../../escape.md", "skills/mpw/references/run.sh", "scripts/run.mjs"]) {
      const configDir = freshConfigDir();
      const staging = await createMpwStaging(configDir);
      const files = new Map([...filesOf(release), [path, Buffer.from("x")]]);
      await assert.rejects(writeMpwStagedBundle(staging, { ...contentOf(release), files }), MpwBundleError, path);
      assert.deepEqual(readdirSync(staging), [], `${path}: staging stays empty`);
      assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), [staging.slice(mpwUpdateDir(configDir).length + 1)], path);
      assert.equal(existsSync(outside), false);
      assert.equal(existsSync(join(configDir, "escape.md")), false);
      await removeMpwStaging(staging);
      assert.equal(existsSync(staging), false);
    }
    const configDir = freshConfigDir();
    const staging = await createMpwStaging(configDir);
    const withoutKernel = new Map(filesOf(release));
    withoutKernel.delete("skills/mpw/SKILL.md");
    await assert.rejects(writeMpwStagedBundle(staging, { ...contentOf(release), files: withoutKernel }), /lacks skills\/mpw\/SKILL\.md/);
    await assert.rejects(writeMpwStagedBundle(staging, { ...contentOf(release), channelText: " ".repeat(70_000) }), /channel file is larger/);
    await assert.rejects(writeMpwStagedBundle(staging, { ...contentOf(release), manifestText: " ".repeat((1 << 20) + 1) }), /manifest is larger/);
    assert.deepEqual(readdirSync(staging), []);
    await removeMpwStaging(join(work, "never-existed"));
  });

  it("keeps a release that is already in versions/ and intact, and replaces one that is damaged", async () => {
    const configDir = freshConfigDir();
    const first = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    // The same release again, with the channel file signed anew (as another run or a rotated key would deliver it).
    const again = buildMpwFixtureRelease({ version: "3.4.3", pointer: { sourceCommit: "d".repeat(40) } });
    assert.deepEqual(again.pin, first.pin);
    assert.notEqual(again.channelText, first.channelText);
    const kernel = join(first.root, "plugin/skills/mpw/SKILL.md");
    const before = readFileSync(kernel);

    let staging = await createMpwStaging(configDir);
    await writeMpwStagedBundle(staging, contentOf(again));
    assert.equal(await commitMpwStaging(configDir, staging, again.pin), first.root);
    assert.equal(existsSync(staging), false);
    assert.equal(readFileSync(join(first.root, "channel.json"), "utf8"), again.channelText, "the newer channel file is the one kept");
    assert.deepEqual(readFileSync(kernel), before);

    writeFileSync(kernel, "damaged on disk");
    staging = await createMpwStaging(configDir);
    await writeMpwStagedBundle(staging, contentOf(again));
    assert.equal(await commitMpwStaging(configDir, staging, again.pin), first.root);
    assert.deepEqual(readFileSync(kernel), before, "the damaged copy was replaced");
    assert.ok(await verifyMpwBundle({ root: first.root, pin: first.pin }));
    assert.deepEqual(readdirSync(mpwUpdateDir(configDir)), ["versions"], "neither the staging folder nor the damaged copy stays");
  });

  it("collects releases nothing refers to and leftovers once they are old, and nothing else", async () => {
    const configDir = freshConfigDir();
    const base = mpwUpdateDir(configDir);
    const [active, previous, pending, orphan, failed] = await Promise.all(["3.4.2", "3.4.1", "3.4.3", "3.4.0", "3.3.99"].map((version) => installMpwFixtureRelease(configDir, { version })));
    const state: MpwUpdateState = { ...EMPTY_MPW_STATE, active: active!.pin, previous: previous!.pin, pending: pending!.pin };
    await writeMpwState(configDir, state);
    mkdirSync(join(base, "versions", "not-a-release"));
    writeFileSync(join(base, "versions", "stray.txt"), "x");
    const now = Date.now();
    const aged = (name: string, ageMs: number, folder = false) => {
      const path = join(base, name);
      if (folder) { mkdirSync(join(path, "plugin"), { recursive: true }); writeFileSync(join(path, "plugin/half.md"), "half a download"); } else writeFileSync(path, "{\"half\":");
      utimesSync(path, new Date(now - ageMs), new Date(now - ageMs));
    };
    aged("staging-old", HOUR + 60_000, true);
    aged("staging-young", HOUR - 60_000, true);
    aged("state.json.4242.old.tmp", HOUR + 60_000);
    aged("state.json.4242.young.tmp", HOUR - 60_000);
    aged("notes.txt", 10 * HOUR);
    aged("other-folder", 10 * HOUR, true);
    const named = [active!, previous!, pending!].map((release) => mpwVersionDirName(release.pin));
    const foreign = ["not-a-release", "stray.txt"];

    // A release no state names may have been moved in a moment ago by a check that has yet to note it: it stays while it
    // is young. One that just failed its checks (`discard`) goes at once, unless the state still names it.
    await collectMpwGarbage(configDir, state, now, [failed!.pin, active!.pin]);
    assert.deepEqual(readdirSync(join(base, "versions")).sort(), [...named, mpwVersionDirName(orphan!.pin), ...foreign].sort());
    assert.equal(existsSync(failed!.root), false);
    assert.deepEqual(readdirSync(base).sort(), ["notes.txt", "other-folder", "staging-young", "state.json", "state.json.4242.young.tmp", "versions"]);
    assert.deepEqual(await readMpwState(configDir), state, "the state file is not touched");

    // An hour later the orphan and the young leftovers are old; with an empty state no release is referred to.
    await collectMpwGarbage(configDir, state, now + HOUR + 60_000);
    assert.deepEqual(readdirSync(join(base, "versions")).sort(), [...named, ...foreign].sort());
    await collectMpwGarbage(configDir, EMPTY_MPW_STATE, now + HOUR + 60_000);
    assert.deepEqual(readdirSync(base).sort(), ["notes.txt", "other-folder", "state.json", "versions"]);
    assert.deepEqual(readdirSync(join(base, "versions")).sort(), foreign, "what is not named like a release is not this app's to remove");

    // No folder at all, or a file in its place: nothing to do, no error.
    await collectMpwGarbage(freshConfigDir(), state, now);
    const blocked = freshConfigDir();
    mkdirSync(blocked, { recursive: true });
    writeFileSync(mpwUpdateDir(blocked), "a file");
    await collectMpwGarbage(blocked, state, now);
    assert.equal(readFileSync(mpwUpdateDir(blocked), "utf8"), "a file");
  });
});
