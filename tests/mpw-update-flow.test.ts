import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { KEY_TO_ENV, WRITABLE_CONFIG_KEYS } from "../lib/configKeys.ts";
import { activeMpwSource, freezeActiveMpwSource, resetActiveMpwSourceForTests } from "../lib/mpw/active.ts";
import { mpwAutoUpdateDefault, resolveMpwAutoUpdateSetting } from "../lib/mpw/auto-update-setting.ts";
import { createInstalledClaudeEnhancer } from "../lib/mpw/installed-claude.ts";
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from "../lib/mpw/installed-policy.ts";
import type { ClaudeEnhancementPlan } from "../lib/mpw/local-claude.ts";
import { resolveStartupMpwSource } from "../lib/mpw/startup.ts";
import { EMPTY_MPW_STATE, mpwUpdateDir, mpwVersionDirName, mpwVersionRoot, readMpwState } from "../lib/mpw/update-state.ts";
import { createMpwUpdater, MPW_UPDATE_DELAY_MS } from "../lib/mpw/updater.ts";
import { isolationEnv } from "./_isolatedEnv.ts";
import { buildMpwFixtureRelease, KEY_A } from "./_mpwChannelFixture.mjs";
import { CHANNEL_URL, fakeMpwHost, manualScheduler, serveMpwRelease, SHIPPED_FIXTURE_MARK, treeSnapshot, writeShippedMpwFixture, type FakeRoute, type MpwFixtureRelease } from "./_mpwUpdateHarness.ts";

/**
 * The whole path of an MPW update as a server walks it, start after start, with the host handed in: a start decides the
 * source and fixes it, the check after it fetches a release that waits, and the next start promotes it for both consumers
 * (the server loader and the Claude lane). Then the setting that turns it on, and where the server calls it.
 */

const repo = fileURLToPath(new URL("..", import.meta.url));
const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-flow-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterEach(() => resetActiveMpwSourceForTests());
let counter = 0;
const freshConfigDir = () => join(work, `config-${counter++}`);
const TRUSTED = [KEY_A.trusted];
// A stand-in shipped payload of a fixed version: which release counts as newer does not move when the pin in code does.
const SHIPPED = await writeShippedMpwFixture(join(work, "shipped"));
const shipped = { source: SHIPPED, origin: "bundled", promoted: false, dropped: [] };
const marked = (version: string, mark: string) => buildMpwFixtureRelease({ version, files: { "skills/mpw/SKILL.md": `---\nversion: "${version}"\n---\n## 작성과 검수\n${mark}` } });

/** One life of a server: decide and fix the source as `startServer` does, then run the check its timer starts. */
async function serverRun(configDir: string, routes: Record<string, FakeRoute>, enabled = true) {
  resetActiveMpwSourceForTests();
  const options = { enabled, configDir, keys: TRUSTED, bundled: SHIPPED };
  const resolution = await resolveStartupMpwSource(options);
  freezeActiveMpwSource(resolution.source);
  const fixed = activeMpwSource();
  const host = fakeMpwHost(routes);
  const scheduler = manualScheduler();
  const updater = createMpwUpdater({ ...options, get: host.get, scheduler, env: {} });
  const stop = updater.start();
  scheduler.fire(MPW_UPDATE_DELAY_MS);
  const check = await updater.check();
  stop();
  assert.equal(activeMpwSource(), fixed, "the run keeps the source it fixed, whatever the check fetched");
  return { resolution, check, host };
}
const rootOf = (configDir: string, release: MpwFixtureRelease) => mpwVersionRoot(configDir, release.pin);

describe("an MPW release, from the channel to both consumers", () => {
  it("waits in the run that fetched it and is the active source of the next start", async () => {
    const configDir = freshConfigDir();
    const release = marked("3.4.3", "RELEASE_343");
    const routes = serveMpwRelease(release, { etag: '"343"' });

    const first = await serverRun(configDir, routes);
    assert.deepEqual(first.resolution, shipped);
    assert.deepEqual(first.check, { outcome: "staged", detail: "3.4.3", pending: release.pin });
    assert.match(await loadInstalledMpwWritingPolicy(), new RegExp(SHIPPED_FIXTURE_MARK), "the first run still writes with the shipped MPW");
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, pending: release.pin, etag: '"343"', floor: "3.4.3" });

    const second = await serverRun(configDir, routes);
    const source = { root: rootOf(configDir, release), pin: release.pin };
    assert.deepEqual(second.resolution, { source, origin: "updated", promoted: true, dropped: [] });
    assert.deepEqual(activeMpwSource(), source);
    // The server loader reads the downloaded text...
    assert.match(await loadInstalledMpwWritingPolicy(), /RELEASE_343/);
    assert.match(await loadInstalledMpwWritingPolicy(undefined, true), /CANARY_ROLES/);
    assert.match(await loadInstalledMpwPolicy(), /RELEASE_343[\s\S]*CANARY_S2/);
    // ...and the check of this run is told nothing changed, so nothing is fetched or written again.
    assert.deepEqual(second.check, { outcome: "not-modified" });
    assert.deepEqual(second.host.requests.map((request) => [request.url, request.headers["If-None-Match"]]), [[CHANNEL_URL, '"343"']]);
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, active: release.pin, etag: '"343"', floor: "3.4.3" });
    await claudeLaneReads(source.root, "3.4.3");

    const third = await serverRun(configDir, routes);
    assert.deepEqual(third.resolution, { source, origin: "updated", promoted: false, dropped: [] });

    // The next release: fetched while 3.4.3 is active, promoted at the start after, with 3.4.3 kept as the previous one.
    const next = marked("3.4.4", "RELEASE_344");
    const fourth = await serverRun(configDir, serveMpwRelease(next, { etag: '"344"' }));
    assert.equal(fourth.check.outcome, "staged");
    assert.match(await loadInstalledMpwWritingPolicy(), /RELEASE_343/);
    const fifth = await serverRun(configDir, serveMpwRelease(next, { etag: '"344"' }));
    assert.deepEqual(fifth.resolution, { source: { root: rootOf(configDir, next), pin: next.pin }, origin: "updated", promoted: true, dropped: [] });
    assert.match(await loadInstalledMpwWritingPolicy(), /RELEASE_344/);
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, active: next.pin, previous: release.pin, etag: '"344"', floor: "3.4.4" });
  });

  it("is not taken back to an older signed release after the one in use is lost", async () => {
    const configDir = freshConfigDir();
    const current = marked("3.4.5", "RELEASE_345");
    await serverRun(configDir, serveMpwRelease(current, { etag: '"345"' }));
    assert.equal((await serverRun(configDir, serveMpwRelease(current, { etag: '"345"' }))).resolution.origin, "updated");
    // The folder goes (a disk cleaner, a retired key), and the channel is put back to the file once signed for 3.4.1.
    rmSync(rootOf(configDir, current), { recursive: true });
    const replayed = serveMpwRelease(marked("3.4.1", "RELEASE_341"), { etag: '"341"' });
    const lost = await serverRun(configDir, replayed);
    assert.deepEqual(lost.resolution.dropped.map((entry) => `${entry.slot} ${entry.version}: ${entry.reason}`), ["active 3.4.5: folder-absent"]);
    assert.deepEqual(lost.check, { outcome: "version-older", detail: "3.4.1" });
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, floor: "3.4.5" });
    const after = await serverRun(configDir, replayed);
    assert.deepEqual(after.resolution, shipped);
    assert.doesNotMatch(await loadInstalledMpwWritingPolicy(), /RELEASE_341/);
    // The release that was lost is taken again when the channel names it.
    assert.equal((await serverRun(configDir, serveMpwRelease(current, { etag: '"345"' }))).check.outcome, "staged");
  });

  it("goes back to the shipped payload after the active release was changed on disk, and fetches the release again", async () => {
    const configDir = freshConfigDir();
    const release = marked("3.4.3", "RELEASE_343");
    const routes = serveMpwRelease(release, { etag: '"343"' });
    await serverRun(configDir, routes);
    await serverRun(configDir, routes);
    const file = join(rootOf(configDir, release), "plugin/skills/mpw/SKILL.md");
    const bytes = readFileSync(file);
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(file, bytes);
    // The run in which it happened stops every MPW call; it does not move to another payload half-way.
    await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
    await assert.rejects(loadInstalledMpwPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });

    const next = await serverRun(configDir, routes);
    assert.deepEqual(next.resolution.dropped.map((entry) => `${entry.slot} ${entry.version}`), ["active 3.4.3"]);
    assert.deepEqual({ ...next.resolution, dropped: [] }, shipped);
    assert.doesNotMatch(await loadInstalledMpwWritingPolicy(), /RELEASE_343/);
    // The ETag went with the dropped release, so this run's check is a plain GET and the intact release waits again.
    assert.equal(next.host.requests[0]!.headers["If-None-Match"], undefined);
    assert.equal(next.check.outcome, "staged");
    assert.equal((await serverRun(configDir, routes)).resolution.origin, "updated");
    assert.match(await loadInstalledMpwWritingPolicy(), /RELEASE_343/);
  });

  it("changes nothing for an install with updates off, even beside a release that waits", async () => {
    const configDir = freshConfigDir();
    const release = marked("3.4.3", "RELEASE_343");
    const routes = serveMpwRelease(release, { etag: '"343"' });
    assert.equal((await serverRun(configDir, routes)).check.outcome, "staged");
    const before = treeSnapshot(configDir);
    const off = await serverRun(configDir, routes, false);
    assert.deepEqual(off.resolution, shipped);
    assert.deepEqual([off.check, off.host.requests.length], [{ outcome: "disabled" }, 0]);
    assert.deepEqual(treeSnapshot(configDir), before);
    assert.doesNotMatch(await loadInstalledMpwWritingPolicy(), /RELEASE_343/);

    // Never switched on: the folder does not come to exist.
    const never = freshConfigDir();
    assert.deepEqual((await serverRun(never, routes, false)).resolution, shipped);
    assert.throws(() => readFileSync(mpwUpdateDir(never)), { code: "ENOENT" });
    assert.equal(mpwVersionDirName(release.pin).startsWith("3.4.3-"), true);
  });
});

/** The Claude lane hands the CLI the plugin directory of the active source and stops when a file under it changes. */
async function claudeLaneReads(root: string, version: string): Promise<void> {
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
    assert.ok(enhancer, `the Claude lane accepts the downloaded ${version}`);
    assert.deepEqual(await enhancer.enhance({ input: "Input", model: "sonnet" }), { finalPrompt: "Claude final" });
    assert.equal(plans[0]!.args[plans[0]!.args.indexOf("--plugin-dir") + 1], realpathSync(join(root, "plugin")));
  } finally {
    if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
  }
}

describe("mpw.autoUpdate", () => {
  const CONFIG_MPW = "const { config } = await import('./config.ts'); process.stdout.write(JSON.stringify(config.mpw));";
  type ConfigMpw = { autoUpdate: boolean; autoUpdateSource: string; autoUpdateDefault: boolean };

  /** `config.mpw` of a fresh process with this environment and, when given, this config file. `root` is where the app is read from. */
  function configMpw(env: Record<string, string>, file?: unknown, root = repo, nodeArgs: string[] = []): ConfigMpw {
    const configDir = join(work, `settings-${counter++}`);
    mkdirSync(configDir);
    if (file !== undefined) writeFileSync(join(configDir, "config.json"), JSON.stringify(file));
    return JSON.parse(execFileSync(process.execPath, [...nodeArgs, "--import", "tsx", "--input-type=module", "--eval", CONFIG_MPW],
      { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...isolationEnv(), IMGGEN2_CONFIG_DIR: configDir, ...env } }));
  }

  /**
   * The repository as a product build reads itself: every entry linked into a folder whose package.json carries the
   * product marker. Links are kept as they are, so config.ts finds that package.json beside it.
   */
  function productRoot(): string {
    const root = mkdtempSync(join(work, "product-"));
    for (const entry of readdirSync(repo)) {
      if (entry !== "package.json" && entry !== ".git") symlinkSync(join(repo, entry), join(root, entry));
    }
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", imggen2: { distribution: "product" } }));
    return root;
  }
  const asProduct = (env: Record<string, string>, file?: unknown) => configMpw(env, file, productRoot(), ["--preserve-symlinks", "--preserve-symlinks-main"]);

  it("is off by default in a checkout, follows the config file, and the environment over that", () => {
    assert.deepEqual(configMpw({}), { autoUpdate: false, autoUpdateSource: "default", autoUpdateDefault: false });
    assert.deepEqual(configMpw({ IMGGEN2_MPW_AUTO_UPDATE: "1" }), { autoUpdate: true, autoUpdateSource: "env", autoUpdateDefault: false });
    assert.deepEqual(configMpw({}, { mpw: { autoUpdate: true } }), { autoUpdate: true, autoUpdateSource: "file", autoUpdateDefault: false });
    assert.equal(configMpw({ IMGGEN2_MPW_AUTO_UPDATE: "0" }, { mpw: { autoUpdate: true } }).autoUpdate, false);
    assert.equal(configMpw({ IMGGEN2_MPW_AUTO_UPDATE: "true" }, { mpw: { autoUpdate: false } }).autoUpdate, true);
  });

  it("is on by default in the product build, and the config file and the environment still win", () => {
    assert.deepEqual(asProduct({}), { autoUpdate: true, autoUpdateSource: "default", autoUpdateDefault: true });
    assert.deepEqual(asProduct({}, { mpw: { autoUpdate: false } }), { autoUpdate: false, autoUpdateSource: "file", autoUpdateDefault: true });
    assert.deepEqual(asProduct({ IMGGEN2_MPW_AUTO_UPDATE: "0" }), { autoUpdate: false, autoUpdateSource: "env", autoUpdateDefault: true });
    assert.equal(asProduct({ IMGGEN2_MPW_AUTO_UPDATE: "1" }, { mpw: { autoUpdate: false } }).autoUpdate, true);
  });

  it("decides the default by the build alone, and reads a value the way the config does", () => {
    assert.deepEqual([mpwAutoUpdateDefault("product"), mpwAutoUpdateDefault("development")], [true, false]);
    const read = (envValue: unknown, fileValue: unknown, defaultValue: boolean) => resolveMpwAutoUpdateSetting({ envValue, fileValue, defaultValue });
    assert.deepEqual(read(undefined, undefined, true), { value: true, source: "default" });
    assert.deepEqual(read("", undefined, false), { value: false, source: "default" }, "an empty variable is no value");
    assert.deepEqual(read(undefined, false, true), { value: false, source: "file" });
    assert.deepEqual(read("yes", false, false), { value: true, source: "env" });
    assert.deepEqual(read("off", true, true), { value: false, source: "env" }, "anything but 1, true or yes is off");
  });

  it("asks no host in a product build that has no release key, though updates are on by default", async () => {
    const enabled = resolveMpwAutoUpdateSetting({ defaultValue: mpwAutoUpdateDefault("product") }).value;
    assert.equal(enabled, true);
    const configDir = freshConfigDir();
    mkdirSync(configDir);
    const host = fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3" })));
    const scheduler = manualScheduler();
    // `keys` left out: the app's own list, empty until a release key exists.
    const updater = createMpwUpdater({ enabled, configDir, bundled: SHIPPED, get: host.get, scheduler });
    const stop = updater.start();
    assert.deepEqual(scheduler.timers, [], "no check is scheduled");
    assert.deepEqual(await updater.check(), { outcome: "no-keys" });
    stop();
    assert.deepEqual(host.requests, [], "no request left the app");
    assert.deepEqual(readdirSync(configDir), [], "and nothing was written");
    // The start decision with the same switch: the shipped payload, and still nothing written.
    assert.equal((await resolveStartupMpwSource({ enabled, configDir, bundled: SHIPPED })).origin, "bundled");
    assert.deepEqual(readdirSync(configDir), []);
  });

  it("is off in the offline preview whatever asks for it", () => {
    const preview = { IMGGEN2_OFFLINE_PREVIEW: "1", IMGGEN2_CONFIG_DIR: join(repo, ".offline-preview-data"), IMGGEN2_MPW_AUTO_UPDATE: "1" };
    assert.equal(configMpw(preview).autoUpdate, false);
  });

  it("is a config key with its environment name", () => {
    assert.ok(WRITABLE_CONFIG_KEYS.has("mpw.autoUpdate"));
    assert.equal(KEY_TO_ENV["mpw.autoUpdate"], "IMGGEN2_MPW_AUTO_UPDATE");
  });

  it("is what the server decides its MPW by, and never on in the preview or a development check runtime", () => {
    const server = readFileSync(join(repo, "server.ts"), "utf8");
    const start = server.indexOf("export async function startServer(");
    const body = server.slice(start);
    // One switch for the start decision and for the check: a server with updates off reads no state and asks no host.
    const gate = "const mpwUpdate = { enabled: config.mpw.autoUpdate && !offlinePreviewEnabled() && !isolatedDevelopmentRuntime(), configDir: config.storage.configDir };";
    assert.equal(server.split(gate).length - 1, 1);
    const CHECK = "stopMpwUpdateCheck = startMpwUpdateCheck({ ...mpwUpdate, onCheck: recordMpwCheck })";
    assert.equal(body.split("mpwUpdate)").length - 1, 2, "handed to the start decision and to the record the settings read");
    assert.equal(body.split(/\bmpwUpdate\b/).length - 1, 4, "and, with where the end of the check is told, to the check: nowhere else");
    assert.ok(body.indexOf("recordMpwStartup(mpwUpdate)") > body.indexOf(gate) && body.indexOf("recordMpwStartup(mpwUpdate)") < body.indexOf("createRuntimeContext(overrides)"), "recorded before a route can ask");
    const fixed = body.indexOf("freezeActiveMpwSource((await resolveStartupMpwSource(mpwUpdate)).source)");
    const listening = body.indexOf("await listenWithPortFallback(");
    const checking = body.indexOf(CHECK);
    assert.ok(body.indexOf(gate) >= 0 && body.indexOf(gate) < fixed && fixed < body.indexOf("createRuntimeContext(overrides)"), "decided before the context exists");
    assert.ok(listening > fixed && checking > listening, "the check starts after the server listens");
    const shutdown = body.slice(body.indexOf("onShutdown("), body.indexOf("process.on(\"exit\""));
    assert.match(shutdown, /stopMpwUpdateCheck\?\.\(\);/, "and is stopped with the server");
    // The runtimes that stand in for the real routes, as the server itself tells them apart.
    assert.match(server, /function isolatedDevelopmentRuntime\(\): boolean \{\s*return kieConnectionCheckEnabled\(\) \|\| creditFixtureEnabled\(\);/);
  });
});
