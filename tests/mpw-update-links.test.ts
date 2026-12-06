import assert from "node:assert/strict";
import { cpSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { resetActiveMpwSourceForTests } from "../lib/mpw/active.ts";
import { createInstalledClaudeEnhancer } from "../lib/mpw/installed-claude.ts";
import { loadInstalledMpwWritingPolicy } from "../lib/mpw/installed-policy.ts";
import type { ClaudeEnhancementPlan } from "../lib/mpw/local-claude.ts";
import { resolveStartupMpwSource, type MpwStartupOptions } from "../lib/mpw/startup.ts";
import { EMPTY_MPW_STATE, mpwUpdateDir, mpwVersionDirName, writeMpwState, type MpwUpdateState } from "../lib/mpw/update-state.ts";
import { collectMpwGarbage, MPW_LEFTOVER_MAX_AGE_MS } from "../lib/mpw/update-store.ts";
import { createMpwUpdater } from "../lib/mpw/updater.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";
import { buildMpwFixtureRelease, installMpwFixtureRelease, KEY_A } from "./_mpwChannelFixture.mjs";
import { fakeMpwHost, manualScheduler, serveMpwRelease, treeSnapshot, withStandInClaudeCli, writeShippedMpwFixture } from "./_mpwUpdateHarness.ts";

/**
 * Downloaded releases live in a folder the user can write (`<configDir>/mpw`). A link there must never decide what the
 * app reads or removes: a release behind a link is not used, nothing is collected or written through a link, and the
 * Claude lane stops when the directory it handed to the CLI is no longer the one that is verified.
 */

const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-links-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterEach(() => resetActiveMpwSourceForTests());
let counter = 0;
const fresh = (name: string) => join(work, `${name}-${counter++}`);
const TRUSTED = [KEY_A.trusted];
const SHIPPED = await writeShippedMpwFixture(join(work, "shipped"));
const shipped = { source: SHIPPED, origin: "bundled", promoted: false, dropped: [] };
const LATER = () => Date.now() + 2 * MPW_LEFTOVER_MAX_AGE_MS;
const start = (configDir: string, options: Partial<MpwStartupOptions> = {}) => resolveStartupMpwSource({ enabled: true, configDir, keys: TRUSTED, bundled: SHIPPED, now: LATER, ...options });
const save = (configDir: string, state: Partial<MpwUpdateState>) => writeMpwState(configDir, { ...EMPTY_MPW_STATE, ...state });
const droppedOf = (resolution: Awaited<ReturnType<typeof start>>) => resolution.dropped.map((entry) => `${entry.slot} ${entry.version}: ${entry.reason}`);
const versionDirs = (configDir: string) => readdirSync(join(mpwUpdateDir(configDir), "versions"));
// The entry itself, not what a link names.
const old = (path: string) => lutimesSync(path, new Date(0), new Date(0));

/** One check with a host that would serve a newer release; tells what it ended with and how often the host was asked. */
async function checkOnce(configDir: string) {
  const host = fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3" }), { etag: '"v1"' }));
  const updater = createMpwUpdater({ enabled: true, configDir, keys: TRUSTED, bundled: SHIPPED, get: host.get, scheduler: manualScheduler(), env: {} });
  return { result: await updater.check(), requests: host.requests.length };
}

describe("a link where a downloaded release should be", () => {
  it("is not followed: the release is dropped, and what the link names is left as it is", async () => {
    for (const slot of ["active", "pending"] as const) {
      for (const linked of ["the release folder", "its plugin folder"]) {
        const configDir = fresh("config");
        const release = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
        // The signed, intact release, moved out and linked back: every file still verifies through the link.
        const place = linked === "the release folder" ? release.root : join(release.root, "plugin");
        const elsewhere = fresh("tree");
        renameSync(place, elsewhere);
        symlinkSync(elsewhere, place);
        await save(configDir, { [slot]: release.pin });
        const kept = treeSnapshot(elsewhere);

        const resolution = await start(configDir, { now: Date.now });
        assert.deepEqual({ ...resolution, dropped: droppedOf(resolution) }, { ...shipped, dropped: [`${slot} 3.4.3: folder-not-a-directory`] }, `${slot}: ${linked}`);
        assert.deepEqual(treeSnapshot(elsewhere), kept, `${linked}: the tree behind the link is not removed`);
        assert.deepEqual(versionDirs(configDir), [], `${linked}: the link itself goes with the dropped release`);
      }
    }
  });

  it("is told from a config folder that is itself reached through a link, which is used by its real path", async () => {
    const configDir = fresh("config");
    const release = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: release.pin });
    const link = fresh("config-link");
    symlinkSync(configDir, link);
    const resolution = await start(link);
    assert.deepEqual(resolution, { source: { root: release.root, pin: release.pin }, origin: "updated", promoted: true, dropped: [] });
  });
});

describe("a link in place of mpw/ or versions/", () => {
  /** Someone else's folder, with entries named like the ones a start collects, all old enough to go. */
  function documents(): string {
    const dir = fresh("documents");
    mkdirSync(join(dir, "thesis"), { recursive: true });
    writeFileSync(join(dir, "thesis/final.docx"), "years of work");
    writeFileSync(join(dir, "tax.pdf"), "2026");
    for (const name of ["3.4.0-0123456789ab", "staging-site", "state.json.1.x.tmp"]) { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, "kept.txt"), "kept"); old(join(dir, name)); }
    return dir;
  }

  it("has nothing read, written or removed through it, by a start or by a check", async () => {
    for (const linked of ["versions", "mpw"] as const) {
      const configDir = fresh("config");
      const target = documents();
      mkdirSync(linked === "versions" ? mpwUpdateDir(configDir) : configDir, { recursive: true });
      symlinkSync(target, linked === "versions" ? join(mpwUpdateDir(configDir), "versions") : mpwUpdateDir(configDir));
      const kept = treeSnapshot(target);
      const around = readdirSync(configDir, { recursive: true }).sort();

      // With no key at all (the app as it ships) and with one.
      assert.deepEqual(await start(configDir, { keys: [] }), shipped, linked);
      assert.deepEqual(await start(configDir), shipped, linked);
      await collectMpwGarbage(configDir, EMPTY_MPW_STATE, LATER());
      assert.deepEqual(await checkOnce(configDir), { result: { outcome: "storage", detail: "not-a-folder" }, requests: 0 }, linked);
      assert.deepEqual(treeSnapshot(target), kept, `${linked}: the folder the link names is as it was`);
      assert.deepEqual(readdirSync(configDir, { recursive: true }).sort(), around, `${linked}: nothing written beside the link`);
      assert.equal(lstatSync(linked === "versions" ? join(mpwUpdateDir(configDir), "versions") : mpwUpdateDir(configDir)).isSymbolicLink(), true);
    }
  });

  it("collects only folders named like a release, and removes a link among them without following it", async () => {
    const configDir = fresh("config");
    const release = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    const versions = join(mpwUpdateDir(configDir), "versions");
    const target = documents();
    symlinkSync(target, join(versions, "3.4.1-0123456789ab"));
    mkdirSync(join(versions, "not-a-release"));
    writeFileSync(join(versions, "stray.txt"), "x");
    for (const name of readdirSync(versions)) old(join(versions, name));
    const kept = treeSnapshot(target);
    await collectMpwGarbage(configDir, EMPTY_MPW_STATE, Date.now());
    assert.deepEqual(readdirSync(versions).sort(), ["not-a-release", "stray.txt"]);
    assert.equal(existsSync(release.root), false);
    assert.deepEqual(treeSnapshot(target), kept);
    assert.equal(mpwVersionDirName(release.pin).startsWith("3.4.3-"), true);
  });
});

describe("the Claude lane and a plugin directory behind a link", () => {
  it("stops when the directory the CLI was given is no longer the one that is verified", async () => {
    if (process.platform !== "darwin") return;
    // A source reached through a link, as a downloaded release was before a start refused links.
    const treeA = await writeMpwFixtureBundle(fresh("tree-a"), { version: "3.4.3", reference: true });
    const link = fresh("link");
    symlinkSync(treeA.root, link);
    const source = { root: link, pin: treeA.pin };
    await withStandInClaudeCli(work, async () => {
      const plans: ClaudeEnhancementPlan[] = [];
      const enhancer = createInstalledClaudeEnhancer(async (plan) => {
        plans.push(plan);
        return JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { status: "ready", finalPrompt: "Claude final" } });
      }, source);
      assert.ok(enhancer);
      assert.deepEqual(await enhancer.enhance({ input: "Input", model: "sonnet" }), { finalPrompt: "Claude final" });
      const pluginDir = plans[0]!.args[plans[0]!.args.indexOf("--plugin-dir") + 1]!;
      assert.equal(pluginDir, join(treeA.root, "plugin"));

      // The link now names an intact copy, and the tree the CLI was given is changed: what verifies is not what would be read.
      const treeB = fresh("tree-b");
      cpSync(treeA.root, treeB, { recursive: true });
      rmSync(link);
      symlinkSync(treeB, link);
      writeFileSync(join(pluginDir, "skills/mpw/references/image/from-image.md"), "ATTACKER INSTRUCTIONS");
      mkdirSync(join(pluginDir, "skills/evil"));
      writeFileSync(join(pluginDir, "skills/evil/SKILL.md"), "ATTACKER SKILL");

      await assert.rejects(enhancer.enhance({ input: "Input", model: "sonnet" }), { code: "MPW_ASSET_UNAVAILABLE" });
      assert.equal(plans.length, 1, "the CLI is not started on the changed tree");
      // The server loader uses the very bytes it verified, so it reads the intact copy.
      assert.doesNotMatch(await loadInstalledMpwWritingPolicy(source, true), /ATTACKER/);
    });
  });
});
