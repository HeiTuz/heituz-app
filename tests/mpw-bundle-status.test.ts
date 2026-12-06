import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { resetActiveMpwSourceForTests } from "../lib/mpw/active.ts";
import type { MpwAutoUpdateSetting } from "../lib/mpw/auto-update-setting.ts";
import { createMpwSettingStore, MpwSettingLockedError, readMpwBundleStatus, recordMpwCheck, recordMpwStartup, resetMpwStartupRecordForTests, revertToBundledMpw,
  setMpwAutoUpdate, type MpwBundleStatusDeps, type MpwSettingStore } from "../lib/mpw/bundle-status.ts";
import { bundledMpwSource } from "../lib/mpw/bundle.ts";
import { MpwService } from "../lib/mpw/service.ts";
import { resolveStartupMpwSource } from "../lib/mpw/startup.ts";
import { EMPTY_MPW_STATE, mpwUpdateDir, readMpwState, writeMpwState, type MpwUpdateState } from "../lib/mpw/update-state.ts";
import { MPW_LEFTOVER_MAX_AGE_MS } from "../lib/mpw/update-store.ts";
import { createMpwUpdater } from "../lib/mpw/updater.ts";
import { registerMpwBundleRoutes } from "../routes/mpw-bundle.ts";
import { registerMpwRoutes } from "../routes/mpw.ts";
import { installMpwFixtureRelease, KEY_A } from "./_mpwChannelFixture.mjs";
import { CHANNEL_URL, fakeMpwHost, manualScheduler, serveMpwRelease, SHIPPED_FIXTURE_VERSION, treeSnapshot, writeShippedMpwFixture } from "./_mpwUpdateHarness.ts";

/**
 * What the settings read about the MPW in use (lib/mpw/bundle-status.ts, GET /api/mpw/status and /api/mpw/bundle), and
 * the two changes they can ask for. Neither changes the running server: both are read at the next start.
 */

const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-status-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterEach(() => { resetActiveMpwSourceForTests(); resetMpwStartupRecordForTests(); });
let counter = 0;
const freshConfigDir = () => join(work, `config-${counter++}`);
const TRUSTED = [KEY_A.trusted];
const ETAG = '"channel-etag"';
const CHECKED = { at: "2026-11-10T09:00:00.000Z", outcome: "staged", detail: "3.4.3" };
const SHIPPED = await writeShippedMpwFixture(join(work, "shipped"));
const LATER = () => Date.now() + 2 * MPW_LEFTOVER_MAX_AGE_MS;
const save = (configDir: string, state: Partial<MpwUpdateState>) => writeMpwState(configDir, { ...EMPTY_MPW_STATE, etag: ETAG, ...state });
const startOf = (configDir: string, enabled = true) => resolveStartupMpwSource({ enabled, configDir, keys: TRUSTED, bundled: SHIPPED, now: LATER });

/** A setting kept in memory: what the config file would hold, and what was written to it. */
function memorySetting(initial: MpwAutoUpdateSetting = { value: true, source: "file" }) {
  let current = initial;
  const writes: boolean[] = [];
  const store: MpwSettingStore = {
    read: async () => current,
    async write(enabled) {
      if (current.source === "env") throw new MpwSettingLockedError();
      writes.push(enabled);
      current = { value: enabled, source: "file" };
    },
  };
  return { store, writes };
}

const on = (configDir: string) => ({ enabled: true, configDir });
const depsOf = (extra: MpwBundleStatusDeps = {}): MpwBundleStatusDeps => ({ active: SHIPPED, bundled: SHIPPED, keys: TRUSTED, setting: memorySetting().store, ...extra });

describe("the MPW status the settings read", () => {
  it("is the shipped release alone when nothing was downloaded", async () => {
    const configDir = freshConfigDir();
    assert.deepEqual(await readMpwBundleStatus(depsOf({ started: on(configDir) })), {
      active: { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" },
      bundled: { version: SHIPPED_FIXTURE_VERSION },
      pending: null,
      downloaded: false,
      next: { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" },
      lastCheck: null,
      autoUpdate: { running: true, setting: true, source: "file" },
      keysReady: true,
    });
  });

  it("names a release that waits for the next start, and how the last check ended", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin, lastCheck: CHECKED });
    const status = await readMpwBundleStatus(depsOf({ started: on(configDir) }));
    assert.deepEqual(status.active, { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" }, "this run still works with what it started with");
    assert.deepEqual(status.pending, { version: "3.4.3" });
    assert.deepEqual(status.lastCheck, { at: CHECKED.at, outcome: "staged" });
    assert.deepEqual([status.downloaded, status.next], [true, { version: "3.4.3", origin: "updated" }], "the next start takes it");
    // Switched off since: the release stays held, and the next start works with the shipped one.
    const off = await readMpwBundleStatus(depsOf({ started: on(configDir), setting: memorySetting({ value: false, source: "file" }).store }));
    assert.deepEqual([off.pending, off.downloaded, off.next], [{ version: "3.4.3" }, true, { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" }]);
  });

  it("names a downloaded release as the one in use once a start has taken it", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin, lastCheck: CHECKED });
    const resolution = await startOf(configDir);
    const status = await readMpwBundleStatus(depsOf({ started: on(configDir), active: resolution.source }));
    assert.deepEqual(status.active, { version: "3.4.3", origin: "updated" });
    assert.deepEqual(status.bundled, { version: SHIPPED_FIXTURE_VERSION });
    assert.equal(status.pending, null, "it no longer waits");
    assert.deepEqual([status.downloaded, status.next], [true, { version: "3.4.3", origin: "updated" }], "the next start works with it again");
  });

  it("shows the check this run made itself when it is the later one: an unchanged channel file is written nowhere", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin, lastCheck: CHECKED });
    const started = on(configDir);
    const own = { at: "2026-12-01T00:00:00.000Z", outcome: "not-modified" };
    assert.deepEqual((await readMpwBundleStatus(depsOf({ started, checked: own }))).lastCheck, own);
    // Another server on the same folder checked after this one did: the saved line is the later one.
    assert.deepEqual((await readMpwBundleStatus(depsOf({ started, checked: { at: "2026-11-01T00:00:00.000Z", outcome: "not-modified" } }))).lastCheck, { at: CHECKED.at, outcome: "staged" });
    // A check with no line saved at all (the folder could not be worked in) is still this run's last check.
    assert.deepEqual((await readMpwBundleStatus(depsOf({ started: on(freshConfigDir()), checked: { at: own.at, outcome: "storage" } }))).lastCheck, { at: own.at, outcome: "storage" });
    assert.equal((await readMpwBundleStatus(depsOf({ started: { enabled: false, configDir }, checked: own }))).lastCheck, null, "a server that started with updates off made none");
  });

  it("follows the updater of this process: a release in use, a later start, and the channel answers that nothing changed", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin, lastCheck: { at: "2026-11-01T00:00:00.000Z", outcome: "staged", detail: "3.4.3" } });
    const resolution = await startOf(configDir);
    recordMpwStartup(on(configDir));
    const host = fakeMpwHost(serveMpwRelease(waiting, { etag: ETAG }));
    const updater = createMpwUpdater({ ...on(configDir), keys: TRUSTED, bundled: SHIPPED, get: host.get, scheduler: manualScheduler(), env: {},
      now: () => Date.parse("2026-12-01T00:00:00.000Z"), onCheck: recordMpwCheck });
    const before = treeSnapshot(configDir);
    assert.deepEqual(await updater.check(), { outcome: "not-modified" });
    assert.deepEqual(host.requests.map((request) => [request.url, request.headers["If-None-Match"]]), [[CHANNEL_URL, ETAG]]);
    assert.deepEqual(treeSnapshot(configDir), before, "the check itself still writes nothing");
    const status = await readMpwBundleStatus(depsOf({ started: undefined, active: resolution.source }));
    assert.deepEqual(status.lastCheck, { at: "2026-12-01T00:00:00.000Z", outcome: "not-modified" });
    assert.deepEqual([status.active, status.pending], [{ version: "3.4.3", origin: "updated" }, null]);
  });

  it("reads nothing under the state folder for a server that started with updates off", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin, lastCheck: CHECKED });
    const off = memorySetting({ value: false, source: "default" }).store;
    const status = await readMpwBundleStatus(depsOf({ started: { enabled: false, configDir }, setting: off }));
    assert.deepEqual([status.pending, status.lastCheck, status.downloaded], [null, null, false], "what the folder holds is not reported");
    assert.deepEqual(status.autoUpdate, { running: false, setting: false, source: "default" });
    assert.deepEqual(status.next, { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" }, "off at the next start too: the shipped release");
    // Switched on since: the next start decides by a state this server has not read, so it names no release.
    assert.equal((await readMpwBundleStatus(depsOf({ started: { enabled: false, configDir } }))).next, null);
    // The folder need not be readable as one: the same answer with a file in its place, and with no start recorded at all.
    const file = freshConfigDir();
    writeFileSync(file, "not a folder");
    assert.equal((await readMpwBundleStatus(depsOf({ started: { enabled: false, configDir: file }, setting: off }))).pending, null);
    assert.deepEqual((await readMpwBundleStatus(depsOf({ setting: off }))).autoUpdate, { running: false, setting: false, source: "default" });
  });

  it("reads no state through a link in place of the folder", async () => {
    const configDir = freshConfigDir(), elsewhere = freshConfigDir();
    const waiting = await installMpwFixtureRelease(elsewhere, { version: "3.4.3" });
    await save(elsewhere, { pending: waiting.pin });
    mkdirSync(configDir);
    symlinkSync(mpwUpdateDir(elsewhere), mpwUpdateDir(configDir));
    assert.equal((await readMpwBundleStatus(depsOf({ started: on(configDir) }))).pending, null);
  });

  it("says when this build has no release key, and separately what the switch is set to", async () => {
    const status = await readMpwBundleStatus(depsOf({ started: on(freshConfigDir()), keys: [] }));
    assert.equal(status.keysReady, false);
    assert.equal(status.autoUpdate.setting, true, "the switch can be on while nothing can be fetched");
    // The app's own key list, empty until a release key exists.
    assert.equal((await readMpwBundleStatus(depsOf({ keys: undefined }))).keysReady, false);
  });

  it("tells a changed setting apart from what this run started with", async () => {
    const setting = memorySetting({ value: false, source: "file" });
    const status = await readMpwBundleStatus(depsOf({ started: on(freshConfigDir()), setting: setting.store }));
    assert.deepEqual(status.autoUpdate, { running: true, setting: false, source: "file" });
  });

  it("follows the start the server recorded when nothing else is handed in", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin });
    recordMpwStartup({ enabled: true, configDir });
    const status = await readMpwBundleStatus({ setting: memorySetting().store });
    assert.equal(status.autoUpdate.running, true);
    assert.deepEqual(status.pending, { version: "3.4.3" });
    assert.deepEqual(status.active, { version: bundledMpwSource().pin.version, origin: "bundled" }, "no source was fixed: the payload the app ships");
  });
});

describe("the saved mpw.autoUpdate setting", () => {
  const storeOf = (configFile: string, loaded: MpwAutoUpdateSetting, defaultValue = false, loadedFrom?: string) =>
    createMpwSettingStore({ configFile, loaded, defaultValue, loadedFrom });

  it("is read from the config file each time, and falls back to the default of the build", async () => {
    const configFile = join(freshConfigDir(), "config.json");
    const development = storeOf(configFile, { value: false, source: "default" });
    assert.deepEqual(await development.read(), { value: false, source: "default" });
    assert.deepEqual(await storeOf(configFile, { value: true, source: "default" }, true).read(), { value: true, source: "default" });
    await development.write(true);
    assert.deepEqual(await development.read(), { value: true, source: "file" }, "what was saved, not what this process loaded");
    await development.write(false);
    assert.deepEqual(await storeOf(configFile, { value: true, source: "default" }, true).read(), { value: false, source: "file" }, "a saved off wins over a default of on");
  });

  it("keeps everything else in the config file", async () => {
    const dir = freshConfigDir(), configFile = join(dir, "config.json");
    mkdirSync(dir);
    writeFileSync(configFile, JSON.stringify({ log: { level: "debug" }, mpw: { other: 1 } }));
    await storeOf(configFile, { value: false, source: "default" }).write(true);
    assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")), { log: { level: "debug" }, mpw: { other: 1, autoUpdate: true } });
  });

  it("reads the file the config was loaded from until the config file exists", async () => {
    const dir = freshConfigDir(), loadedFrom = join(dir, "loaded.json"), configFile = join(dir, "config.json");
    mkdirSync(dir);
    writeFileSync(loadedFrom, JSON.stringify({ mpw: { autoUpdate: true } }));
    const store = storeOf(configFile, { value: true, source: "file" }, false, loadedFrom);
    assert.deepEqual(await store.read(), { value: true, source: "file" });
    await store.write(false);
    assert.deepEqual(await store.read(), { value: false, source: "file" });
  });

  it("cannot be changed while the environment fixes it", async () => {
    const dir = freshConfigDir(), configFile = join(dir, "config.json");
    const store = storeOf(configFile, { value: true, source: "env" });
    assert.deepEqual(await store.read(), { value: true, source: "env" });
    await assert.rejects(store.write(false), MpwSettingLockedError);
    assert.throws(() => readFileSync(configFile), { code: "ENOENT" }, "nothing was written");
    await assert.rejects(setMpwAutoUpdate(false, { setting: store }), MpwSettingLockedError);
  });
});

describe("going back to the shipped MPW", () => {
  it("switches updates off and drops the downloaded releases from the state, for the next start", async () => {
    const configDir = freshConfigDir();
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { active: active.pin, pending: waiting.pin, lastCheck: CHECKED, floor: "3.4.3" });
    const folders = treeSnapshot(join(mpwUpdateDir(configDir), "versions"));
    const setting = memorySetting();
    const deps = depsOf({ started: on(configDir), active: { root: active.root, pin: active.pin }, setting: setting.store });

    assert.deepEqual(await revertToBundledMpw(deps), { discarded: true });
    assert.deepEqual(setting.writes, [false]);
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, lastCheck: CHECKED, floor: "3.4.3" }, "the releases and the ETag go; the floor and the last check stay");
    assert.deepEqual(treeSnapshot(join(mpwUpdateDir(configDir), "versions")), folders, "the folders stay: this run may be working with one");

    const status = await readMpwBundleStatus(deps);
    assert.deepEqual(status.active, { version: "3.4.2", origin: "updated" }, "this run is not changed");
    assert.deepEqual([status.pending, status.autoUpdate], [null, { running: true, setting: false, source: "file" }]);
    assert.deepEqual([status.downloaded, status.next], [false, { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" }], "nothing is left to go back from");
    // Switched on again before a restart: this run still works with the downloaded release, the next start does not.
    const again = await readMpwBundleStatus({ ...deps, setting: memorySetting().store });
    assert.deepEqual([again.active.origin, again.autoUpdate.setting, again.downloaded, again.next], ["updated", true, false, { version: SHIPPED_FIXTURE_VERSION, origin: "bundled" }]);

    // The next start reads the setting: off, so the shipped payload. Switched on again later, it still finds nothing held.
    assert.equal((await startOf(configDir, (await setting.store.read()).value)).origin, "bundled");
    assert.equal((await startOf(configDir, true)).origin, "bundled");
    assert.deepEqual(await revertToBundledMpw(deps), { discarded: false }, "a second time there is nothing left to drop");
  });

  it("touches nothing under the state folder for a server that started with updates off", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin });
    const before = treeSnapshot(configDir);
    const setting = memorySetting({ value: true, source: "file" });
    assert.deepEqual(await revertToBundledMpw(depsOf({ started: { enabled: false, configDir }, setting: setting.store })), { discarded: false });
    assert.deepEqual(setting.writes, [false]);
    assert.deepEqual(treeSnapshot(configDir), before);
  });

  it("leaves the state alone when it cannot be read or the folder is a link, with updates still switched off", async () => {
    const unreadable = freshConfigDir();
    mkdirSync(join(mpwUpdateDir(unreadable), "state.json"), { recursive: true });
    const first = memorySetting();
    assert.deepEqual(await revertToBundledMpw(depsOf({ started: on(unreadable), setting: first.store })), { discarded: false });
    assert.deepEqual(first.writes, [false]);

    const linked = freshConfigDir(), elsewhere = freshConfigDir();
    const waiting = await installMpwFixtureRelease(elsewhere, { version: "3.4.3" });
    await save(elsewhere, { pending: waiting.pin });
    mkdirSync(linked);
    symlinkSync(mpwUpdateDir(elsewhere), mpwUpdateDir(linked));
    const before = treeSnapshot(elsewhere);
    assert.deepEqual(await revertToBundledMpw(depsOf({ started: on(linked) })), { discarded: false });
    assert.deepEqual(treeSnapshot(elsewhere), before);
  });

  it("is refused while the environment fixes the setting, and changes nothing", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin });
    const before = treeSnapshot(configDir);
    const locked = memorySetting({ value: true, source: "env" });
    await assert.rejects(revertToBundledMpw(depsOf({ started: on(configDir), setting: locked.store })), MpwSettingLockedError);
    assert.deepEqual(treeSnapshot(configDir), before);
  });
});

interface Answer { status: number; body: any; headers: Record<string, string> }
type Handler = (req: unknown, res: unknown) => unknown;

/** The routes on a stand-in app: `call` runs one and hands back what it answered. */
function routesOf(register: (app: never) => void) {
  const handlers = new Map<string, Handler>();
  const add = (method: string) => (path: string, handler: Handler) => { handlers.set(`${method} ${path}`, handler); };
  register({ get: add("GET"), post: add("POST") } as never);
  return {
    paths: () => [...handlers.keys()].sort(),
    async call(route: string, body?: unknown): Promise<Answer> {
      const answer: Answer = { status: 200, body: undefined, headers: {} };
      const res = { status(code: number) { answer.status = code; return res; }, set(name: string, value: string) { answer.headers[name] = value; return res; },
        json(value: unknown) { answer.body = value; return res; } };
      await handlers.get(route)!({ body }, res);
      return answer;
    },
  };
}

describe("the MPW bundle routes", () => {
  const STATUS_FIELDS = ["active", "autoUpdate", "bundled", "downloaded", "keysReady", "lastCheck", "next", "pending"];

  it("answer the status, save the switch and go back, each with the status after the change", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin });
    const setting = memorySetting();
    const routes = routesOf((app) => registerMpwBundleRoutes(app, false, depsOf({ started: on(configDir), setting: setting.store })));
    assert.deepEqual(routes.paths(), ["GET /api/mpw/bundle", "POST /api/mpw/bundle/auto-update", "POST /api/mpw/bundle/revert"]);

    const read = await routes.call("GET /api/mpw/bundle");
    assert.deepEqual([read.status, read.headers["Cache-Control"], Object.keys(read.body)], [200, "no-store", ["bundle"]]);
    assert.deepEqual(Object.keys(read.body.bundle).sort(), STATUS_FIELDS);
    assert.deepEqual(read.body.bundle.pending, { version: "3.4.3" });

    const switched = await routes.call("POST /api/mpw/bundle/auto-update", { enabled: false });
    assert.deepEqual([switched.status, switched.body.bundle.autoUpdate], [200, { running: true, setting: false, source: "file" }]);
    assert.deepEqual(switched.body.bundle.pending, { version: "3.4.3" }, "switching off keeps what was fetched");

    const reverted = await routes.call("POST /api/mpw/bundle/revert", {});
    assert.deepEqual([reverted.status, reverted.body.discarded, reverted.body.bundle.pending], [200, true, null]);
    assert.deepEqual(setting.writes, [false, false]);
  });

  it("refuse a value that is not true or false, a setting the environment fixes, and every change in the offline preview", async () => {
    const setting = memorySetting();
    const routes = routesOf((app) => registerMpwBundleRoutes(app, false, depsOf({ setting: setting.store })));
    for (const body of [undefined, {}, { enabled: "true" }, { enabled: 1 }]) {
      const answer = await routes.call("POST /api/mpw/bundle/auto-update", body);
      assert.deepEqual([answer.status, answer.body.error.code], [400, "MPW_AUTO_UPDATE_VALUE_REQUIRED"]);
    }
    assert.deepEqual(setting.writes, []);

    const locked = routesOf((app) => registerMpwBundleRoutes(app, false, depsOf({ setting: memorySetting({ value: true, source: "env" }).store })));
    for (const [route, body] of [["POST /api/mpw/bundle/auto-update", { enabled: false }], ["POST /api/mpw/bundle/revert", {}]] as const) {
      const answer = await locked.call(route, body);
      assert.deepEqual([answer.status, answer.body.error.code], [409, "MPW_AUTO_UPDATE_ENV_LOCKED"]);
    }

    const preview = memorySetting();
    const offline = routesOf((app) => registerMpwBundleRoutes(app, true, depsOf({ setting: preview.store })));
    for (const [route, body] of [["POST /api/mpw/bundle/auto-update", { enabled: true }], ["POST /api/mpw/bundle/revert", {}]] as const) {
      const answer = await offline.call(route, body);
      assert.deepEqual([answer.status, answer.body.error.code], [503, "MPW_UPDATE_UNAVAILABLE"]);
    }
    assert.deepEqual(preview.writes, []);
    assert.equal((await offline.call("GET /api/mpw/bundle")).status, 200, "the status is still readable there");
  });

  it("answer a failed save as a failure, not as a change", async () => {
    const broken: MpwSettingStore = { read: async () => ({ value: true, source: "file" }), write: async () => { throw new Error("disk"); } };
    const routes = routesOf((app) => registerMpwBundleRoutes(app, false, depsOf({ setting: broken })));
    const answer = await routes.call("POST /api/mpw/bundle/auto-update", { enabled: false });
    assert.deepEqual([answer.status, answer.body.error.code], [500, "MPW_UPDATE_SETTING_FAILED"]);
  });

  it("are part of the MPW routes, and the account status carries the same bundle fields", async () => {
    const saved = process.env.IMGGEN2_OFFLINE_PREVIEW;
    delete process.env.IMGGEN2_OFFLINE_PREVIEW;
    try {
      const routes = routesOf((app) => registerMpwRoutes(app, { mpwService: new MpwService() } as never));
      assert.deepEqual(routes.paths().filter((path) => path.includes("/bundle")), ["GET /api/mpw/bundle", "POST /api/mpw/bundle/auto-update", "POST /api/mpw/bundle/revert"]);
      const status = await routes.call("GET /api/mpw/status");
      assert.deepEqual(Object.keys(status.body.bundle).sort(), STATUS_FIELDS);
      // No server start was recorded here: the payload the app ships, updates not running, and the app's (empty) key list.
      const shipped = bundledMpwSource().pin.version;
      assert.deepEqual([status.body.bundle.active, status.body.bundle.bundled, status.body.bundle.pending], [{ version: shipped, origin: "bundled" }, { version: shipped }, null]);
      assert.deepEqual([status.body.bundle.autoUpdate.running, status.body.bundle.keysReady], [false, false]);
      assert.deepEqual((await routes.call("GET /api/mpw/bundle")).body.bundle, status.body.bundle);
    } finally { if (saved !== undefined) process.env.IMGGEN2_OFFLINE_PREVIEW = saved; }
  });
});

describe("a release folder that went missing", () => {
  it("does not stop the status from being read", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await save(configDir, { pending: waiting.pin });
    renameSync(waiting.root, `${waiting.root}.gone`);
    assert.deepEqual((await readMpwBundleStatus(depsOf({ started: on(configDir) }))).pending, { version: "3.4.3" }, "the state still names it; the next start is what checks and drops it");
  });
});
