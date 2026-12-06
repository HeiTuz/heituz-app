import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { trayUpdateItem, initialUpdateState } from "../desktop/lib/update-state.mjs";
import { describe, it } from "node:test";
import { wireAppLifecycle } from "../desktop/lib/app-lifecycle.mjs";
import { createUpdaterController, UPDATE_CHANNEL, visibleParentWindow } from "../desktop/lib/updater.mjs";
import { UPDATE_LOCALES, updateText } from "../desktop/lib/update-text.mjs";

class FakeApp extends EventEmitter {
  isPackaged = true;
  getVersion() { return "3.16.1"; }
  exit() {}
}

class FakeAutoUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checkResult: any = { isUpdateAvailable: false, updateInfo: { version: "3.16.1" } };
  calls: string[] = [];

  async checkForUpdates() {
    this.calls.push("check");
    this.emitCheck(this.checkResult);
    return this.checkResult;
  }

  emitCheck(result: typeof this.checkResult) {
    this.emit("checking-for-update");
    this.emit(result.isUpdateAvailable ? "update-available" : "update-not-available", result.updateInfo);
  }

  emitProgress(percent: number) { this.emit("download-progress", { percent }); }
  emitDownloaded(version = "3.17.0") { this.emit("update-downloaded", { version }); }

  async downloadUpdate() {
    this.calls.push("download");
    return ["/tmp/imggen2.zip"];
  }

  quitAndInstall() {
    this.calls.push("install");
  }
}

function fixture({ responses = [] as number[] } = {}) {
  const autoUpdater = new FakeAutoUpdater();
  const dialogs: any[] = [];
  const parents: unknown[] = [];
  const logs: string[] = [];
  const order: string[] = [];
  const reverts: unknown[] = [];
  const dialog = {
    async showMessageBox(...args: any[]) {
      const options = args[args.length - 1];
      parents.push(args.length > 1 ? args[0] : null);
      dialogs.push(options);
      return { response: responses.shift() ?? 1 };
    },
  };
  const logger = {
    info: (value: unknown) => logs.push(`info:${String(value)}`),
    error: (value: unknown) => logs.push(`error:${String(value)}`),
  };
  const create = (overrides: Record<string, unknown> = {}) => createUpdaterController({
    app: { isPackaged: true, getVersion: () => "3.16.1" },
    dialog,
    platform: "darwin",
    arch: "arm64",
    env: {},
    logger,
    loadUpdater: async () => ({ autoUpdater }),
    updateChannel: "test-channel",
    prepareForInstall: async () => { order.push("prepare"); return true; },
    revertInstall: async (options: unknown) => { order.push("revert"); reverts.push(options); },
    ...overrides,
  });
  return { autoUpdater, dialogs, parents, logs, order, reverts, create };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("desktop updater", () => {
  it("is disabled by default: no channel means no module load, no check, no download", async () => {
    let loads = 0;
    const { create } = fixture();
    const controller = await create({
      updateChannel: undefined,
      loadUpdater: async () => { loads += 1; throw new Error("must not load"); },
    });
    assert.equal(UPDATE_CHANNEL, null);
    assert.equal(controller.active, false);
    assert.equal(await controller.checkForUpdates({ manual: true }), false);
    assert.equal(await controller.downloadUpdate(), false);
    assert.equal(await controller.installUpdate({ confirm: true }), false);
    assert.equal(loads, 0);
  });

  it("never loads or checks on unpackaged apps or unsupported platforms", async () => {
    for (const guard of [
      { app: { isPackaged: false, getVersion: () => "3.16.1" } },
      { platform: "linux", env: {} },            // non-AppImage installs (deb, unpackaged) cannot self-update
      { platform: "linux", env: { APPIMAGE: "" } },
      { platform: "darwin", arch: "x64" },       // only Apple Silicon macOS is shipped
      { platform: "freebsd" },
    ]) {
      let loads = 0;
      const { create } = fixture();
      const controller = await create({
        ...guard,
        loadUpdater: async () => { loads += 1; throw new Error("must not load"); },
      });
      assert.equal(controller.active, false);
      assert.equal(await controller.checkForUpdates({ manual: true }), false);
      assert.equal(loads, 0);
    }
  });

  it("activates on every shipped platform: macOS arm64, Windows, Linux AppImage", async () => {
    for (const guard of [
      {},                                        // darwin arm64
      { platform: "win32", arch: "x64" },
      { platform: "win32", arch: "arm64" },
      { platform: "linux", arch: "x64", env: { APPIMAGE: "/opt/imggen2/imggen2.AppImage" } },
      { platform: "linux", arch: "arm64", env: { APPIMAGE: "/opt/imggen2/imggen2.AppImage" } },
    ]) {
      const { autoUpdater, create } = fixture();
      const controller = await create(guard);
      assert.equal(controller.active, true, JSON.stringify(guard));
      assert.equal(autoUpdater.autoDownload, true);
      assert.equal(await controller.checkForUpdates(), true);
    }
  });

  it("auto-downloads by default, keeps install-on-quit off, and follows setAutoDownload", async () => {
    const { autoUpdater, create } = fixture();
    const controller = await create();

    assert.equal(controller.active, true);
    assert.equal(autoUpdater.autoDownload, true);
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);

    controller.setAutoDownload(false);
    assert.equal(autoUpdater.autoDownload, false);
    controller.setAutoDownload(true);
    assert.equal(autoUpdater.autoDownload, true);

    const manual = fixture();
    await manual.create({ autoDownload: false });
    assert.equal(manual.autoUpdater.autoDownload, false);
  });

  it("fails soft when the packaged updater dependency cannot load", async () => {
    const { logs, create } = fixture();
    const controller = await create({ loadUpdater: async () => { throw new Error("missing module"); } });

    assert.equal(controller.active, false);
    assert.ok(logs.some((line) => line.includes("missing module")));
  });

  it("keeps background no-update quiet and reports manual no-update", async () => {
    const { autoUpdater, dialogs, create } = fixture();
    const controller = await create();

    assert.equal(await controller.checkForUpdates(), true);
    assert.equal(dialogs.length, 0);
    assert.equal(await controller.checkForUpdates({ manual: true }), true);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0].message, /up to date/i);
    assert.deepEqual(autoUpdater.calls, ["check", "check"]);
  });

  it("auto-update mode checks without prompting for the download", async () => {
    const { autoUpdater, dialogs, create } = fixture();
    autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
    const controller = await create();

    assert.equal(await controller.checkForUpdates(), true);
    assert.equal(dialogs.length, 0);
    assert.deepEqual(autoUpdater.calls, ["check"]);
  });

  it("downloads an available update only after consent when auto-download is off", async () => {
    const accepted = fixture({ responses: [0] });
    accepted.autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
    const acceptedController = await accepted.create({ autoDownload: false });
    await acceptedController.checkForUpdates({ manual: true });
    assert.deepEqual(accepted.autoUpdater.calls, ["check", "download"]);
    assert.match(accepted.dialogs[0].message, /3\.17\.0/);

    const declined = fixture({ responses: [1] });
    declined.autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
    const declinedController = await declined.create({ autoDownload: false });
    await declinedController.checkForUpdates({ manual: true });
    assert.deepEqual(declined.autoUpdater.calls, ["check"]);
  });

  it("stops the server before installing a downloaded update", async () => {
    const { autoUpdater, order, create } = fixture({ responses: [0] });
    autoUpdater.quitAndInstall = () => { order.push("install"); };
    await create();

    autoUpdater.emit("update-downloaded", { version: "3.17.0" });
    await settle();
    assert.deepEqual(order, ["prepare", "install"]);
  });

  it("does not prepare or install when restart consent is declined", async () => {
    const { autoUpdater, order, create } = fixture({ responses: [1] });
    autoUpdater.quitAndInstall = () => { order.push("install"); };
    await create();

    autoUpdater.emit("update-downloaded", { version: "3.17.0" });
    await settle();
    assert.deepEqual(order, []);
  });

  it("logs background failures but surfaces manual failures", async () => {
    const { autoUpdater, dialogs, logs, create } = fixture();
    autoUpdater.checkForUpdates = async () => { throw new Error("offline"); };
    const controller = await create();

    assert.equal(await controller.checkForUpdates(), false);
    assert.equal(dialogs.length, 0);
    assert.ok(logs.some((line) => line.includes("offline")));

    assert.equal(await controller.checkForUpdates({ manual: true }), false);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0].message, /unable to check/i);
  });

  it("wires the menu action and starts the background check after the server", () => {
    const main = readFileSync("desktop/main.mjs", "utf8");
    const menu = readFileSync("desktop/lib/menu.mjs", "utf8");

    assert.deepEqual(trayUpdateItem(initialUpdateState({ active: true, currentVersion: "3.16.1" })), { label: "Check for Updates…", action: "check", enabled: true });
    for (const source of [menu, readFileSync("desktop/lib/tray.mjs", "utf8")]) {
      assert.match(source, /check: \(\) => (?:this\.)?actions\.checkForUpdates\(\)/);
    }
    assert.ok(main.indexOf("await supervisor.start") < main.indexOf("void updater.checkForUpdates()"));
    assert.match(main, /prepareForInstall: \(\) => lifecycle\.prepareForUpdateInstall\(\)/);
    assert.match(main, /revertInstall: \(opts\) => lifecycle\.abortUpdateInstall\(opts\)/);
  });
});


describe("desktop update controller state", () => {
  it("publishes checking, available, progress and downloaded snapshots", async () => {
    const f = fixture();
    const controller = await f.create({ now: () => 123 });
    const seen: string[] = [];
    controller.onState((state) => seen.push(`${state.phase}:${state.progress}`));
    f.autoUpdater.emitCheck({ isUpdateAvailable: true, updateInfo: { version: "3.17.0" } });
    f.autoUpdater.emitProgress(41.7);
    f.autoUpdater.emitDownloaded();
    await settle();
    assert.deepEqual(seen, ["checking:null", "available:null", "downloading:42", "downloaded:100"]);
    assert.equal(controller.snapshot().availableVersion, "3.17.0");
    const snapshot = controller.snapshot();
    snapshot.phase = "idle";
    assert.equal(controller.snapshot().phase, "downloaded");
  });

  it("guards checks during downloading, downloaded and installing", async () => {
    const f = fixture();
    const controller = await f.create();
    f.autoUpdater.emitProgress(1);
    assert.equal(await controller.checkForUpdates({ manual: true }), false);
    f.autoUpdater.emitDownloaded();
    await settle();
    assert.equal(await controller.checkForUpdates(), false);
    await controller.installUpdate({ confirm: false });
    assert.equal(controller.snapshot().phase, "installing");
    assert.equal(await controller.checkForUpdates(), false);
    assert.deepEqual(f.autoUpdater.calls, ["install"]);
  });

  it("dedupes downloads and exposes retries after failures", async () => {
    const f = fixture();
    let rejectDownload!: (reason: Error) => void;
    f.autoUpdater.downloadUpdate = () => {
      f.autoUpdater.calls.push("download");
      return new Promise((_resolve, reject) => { rejectDownload = reject; });
    };
    const controller = await f.create({ autoDownload: false });
    f.autoUpdater.emitCheck({ isUpdateAvailable: true, updateInfo: { version: "3.17.0" } });
    const first = controller.downloadUpdate();
    const second = controller.downloadUpdate();
    assert.equal(first, second);
    await settle();
    assert.deepEqual(f.autoUpdater.calls, ["download"]);
    rejectDownload(new Error("download offline"));
    assert.equal(await first, false);
    assert.equal(controller.snapshot().phase, "error");
    assert.equal(controller.snapshot().availableVersion, "3.17.0");
    f.autoUpdater.downloadUpdate = async () => { f.autoUpdater.calls.push("retry"); return []; };
    assert.equal(await controller.downloadUpdate(), true);
    assert.deepEqual(f.autoUpdater.calls, ["download", "retry"]);
  });

  it("dedupes simultaneous checks", async () => {
    const f = fixture();
    let finish!: () => void;
    f.autoUpdater.checkForUpdates = () => new Promise((resolve) => {
      f.autoUpdater.calls.push("check");
      finish = () => { f.autoUpdater.emitCheck(f.autoUpdater.checkResult); resolve(f.autoUpdater.checkResult); };
    });
    const controller = await f.create();
    const first = controller.checkForUpdates();
    assert.equal(await controller.checkForUpdates(), false);
    finish();
    assert.equal(await first, true);
    assert.deepEqual(f.autoUpdater.calls, ["check"]);
  });

  it("renderer consent Later never prepares or installs", async () => {
    const f = fixture({ responses: [1, 1] });
    const controller = await f.create();
    f.autoUpdater.emitDownloaded();
    await settle();
    assert.equal(await controller.installUpdate({ confirm: true }), false);
    assert.equal(f.dialogs.length, 2);
    assert.deepEqual(f.order, []);
    assert.deepEqual(f.autoUpdater.calls, []);
    assert.equal(controller.snapshot().phase, "downloaded");
  });

  it("reverts the drained lifecycle and reports a retryable error when quitAndInstall throws", async () => {
    const f = fixture();
    const controller = await f.create();
    f.autoUpdater.emitDownloaded();
    await settle();
    f.autoUpdater.quitAndInstall = () => { f.order.push("install"); throw new Error("no installer"); };
    assert.equal(await controller.installUpdate({ confirm: false }), false);
    assert.deepEqual(f.order, ["prepare", "install", "revert"]);
    assert.equal(controller.snapshot().phase, "error");
  });

  it("recovers a synchronous handoff error without arming the queued-quit veto", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const controller = await f.create({ platform: "win32", arch: "x64" });
    f.autoUpdater.emitDownloaded();
    await settle();
    f.autoUpdater.quitAndInstall = () => { f.autoUpdater.emit("error", new Error("sync handoff")); };

    assert.equal(await controller.installUpdate({ confirm: false }), false);
    t.mock.timers.tick(60_000);
    assert.deepEqual(f.reverts, [{ vetoQueuedQuit: false }]);
    assert.equal(controller.snapshot().phase, "error");
  });

  it("vetoes the updater queued quit after an asynchronous handoff error", async () => {
    const f = fixture();
    const app = new FakeApp();
    const calls: string[] = [];
    const lifecycle = wireAppLifecycle({
      app,
      supervisor: { start: async () => calls.push("start"), stop: async () => calls.push("stop"), dispose: () => calls.push("dispose") },
      windows: { showMain() {}, closeAllForQuit: () => calls.push("close") },
      settingsStore: { get: () => ({ keepRunningOnClose: true }) },
      applyDockVisibility() {},
    });
    const controller = await f.create({
      app,
      platform: "win32",
      arch: "x64",
      prepareForInstall: () => lifecycle.prepareForUpdateInstall(),
      revertInstall: (options: unknown) => lifecycle.abortUpdateInstall(options),
    });
    f.autoUpdater.emitDownloaded();
    await settle();
    let prevented = 0;
    f.autoUpdater.quitAndInstall = () => {
      process.nextTick(() => f.autoUpdater.emit("error", new Error("spawn failed")));
      setImmediate(() => app.emit("before-quit", { preventDefault: () => { prevented += 1; } }));
    };

    assert.equal(await controller.installUpdate({ confirm: false }), true);
    await settle();
    assert.equal(prevented, 1);
    assert.equal(calls.filter((call) => call === "stop").length, 1);
    assert.equal(controller.snapshot().phase, "error");
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(calls.filter((call) => call === "stop").length, 2);
  });

  it("uses no watchdog on darwin and a 15 second default elsewhere", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const mac = fixture();
    const win = fixture();
    const macController = await mac.create();
    const winController = await win.create({ platform: "win32", arch: "x64" });
    mac.autoUpdater.emitDownloaded();
    win.autoUpdater.emitDownloaded();
    await settle();
    await macController.installUpdate({ confirm: false });
    await winController.installUpdate({ confirm: false });

    t.mock.timers.tick(60_000);
    assert.deepEqual(mac.order, ["prepare"]);
    assert.equal(macController.snapshot().phase, "installing");
    assert.deepEqual(win.order, ["prepare", "revert"]);
    assert.equal(winController.snapshot().phase, "error");
  });

  it("disposes the install watchdog so a late quit does not recover", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const controller = await f.create({ installWatchdogMs: 30 });
    f.autoUpdater.emitDownloaded();
    await settle();
    await controller.installUpdate({ confirm: false });
    controller.dispose();
    t.mock.timers.tick(100);
    assert.deepEqual(f.order, ["prepare"]);
  });

  it("restores downloaded when preparation refuses and orders native installation", async () => {
    const f = fixture();
    let allow = false;
    const controller = await f.create({ prepareForInstall: async () => { f.order.push("prepare"); return allow; } });
    f.autoUpdater.emitDownloaded();
    await settle();
    assert.equal(await controller.installUpdate({ confirm: false }), false);
    assert.equal(controller.snapshot().phase, "downloaded");
    f.autoUpdater.quitAndInstall = () => { f.order.push("install"); };
    allow = true;
    assert.equal(await controller.installUpdate({ confirm: false }), true);
    assert.deepEqual(f.order, ["prepare", "prepare", "install"]);
  });

  it("claims once, unsubscribes, and removes only its updater listeners", async () => {
    const f = fixture();
    const otherListener = () => {};
    f.autoUpdater.on("error", otherListener);
    const controller = await f.create();
    let changes = 0;
    const unsubscribe = controller.onState(() => { changes++; });
    controller.markUpdated("3.17.0");
    assert.equal(controller.claimNotice(), "3.17.0");
    assert.equal(controller.claimNotice(), null);
    assert.equal(changes, 2);
    unsubscribe();
    controller.markUpdated("3.18.0");
    assert.equal(changes, 2);
    controller.dispose();
    assert.deepEqual(f.autoUpdater.eventNames(), ["error"]);
    assert.equal(f.autoUpdater.listenerCount("error"), 1);
    assert.equal(await controller.checkForUpdates(), false);
  });

  it("inactive controller has the complete bridge surface and notice support", async () => {
    const f = fixture();
    const controller = await f.create({ platform: "freebsd" });
    assert.equal(controller.snapshot().phase, "unsupported");
    assert.equal(await controller.downloadUpdate(), false);
    assert.equal(await controller.installUpdate({ confirm: true }), false);
    controller.setAutoDownload(false);
    controller.markUpdated("3.17.0");
    assert.equal(controller.claimNotice(), "3.17.0");
    assert.equal(controller.claimNotice(), null);
    controller.onState(() => {})();
    controller.dispose();
  });

  it("background checks with auto-download off do not open a consent prompt", async () => {
    const f = fixture({ responses: [0] });
    f.autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
    const controller = await f.create({ autoDownload: false });
    await controller.checkForUpdates();
    assert.equal(f.dialogs.length, 0);
    assert.equal(controller.snapshot().phase, "available");
    assert.deepEqual(f.autoUpdater.calls, ["check"]);
  });
});

describe("desktop background check wiring", () => {
  it("starts once, unrefs, toggles with autoUpdate and stops", () => {
    const source = readFileSync("desktop/main.mjs", "utf8");
    const functions = source.slice(source.indexOf("function startBackgroundChecks"));
    const timers: { callback: () => void; ms: number; unrefs: number }[] = [];
    const cleared: unknown[] = [];
    const api = runInNewContext(`let updateCheckTimer = null; const UPDATE_CHECK_MS = 21600000; ${functions}; ({startBackgroundChecks, stopBackgroundChecks, onSettingsChanged})`, {
      setInterval: (callback: () => void, ms: number) => {
        const timer = { callback, ms, unrefs: 0, unref() { this.unrefs++; } };
        timers.push(timer);
        return timer;
      },
      clearInterval: (timer: unknown) => cleared.push(timer),
    });
    const modes: boolean[] = [];
    let checks = 0;
    const updater = { active: true, checkForUpdates: () => { checks++; }, setAutoDownload: (enabled: boolean) => modes.push(enabled) };
    const fixture = { changed: ["autoUpdate"], updater, tray: { update() {} }, windows: { broadcast() {} }, supervisor: { snapshot() {} } };
    api.onSettingsChanged({ ...fixture, next: { autoUpdate: true } });
    api.startBackgroundChecks(updater);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 21600000);
    assert.equal(timers[0].unrefs, 1);
    timers[0].callback();
    assert.equal(checks, 1);
    api.onSettingsChanged({ ...fixture, next: { autoUpdate: false } });
    assert.equal(cleared[0], timers[0]);
    api.onSettingsChanged({ ...fixture, next: { autoUpdate: true } });
    assert.equal(timers.length, 2);
    assert.deepEqual(modes, [true, false, true]);
    api.stopBackgroundChecks();
    assert.equal(cleared[1], timers[1]);
  });
});

describe("update dialog text", () => {
  it("keeps the same keys in all four locales and the English wording for en", () => {
    const keys = Object.keys(updateText("en")).sort();
    for (const locale of UPDATE_LOCALES) assert.deepEqual(Object.keys(updateText(locale)).sort(), keys, locale);
    assert.equal(updateText("en").install, "Restart and Install");
    assert.equal(updateText("fr-FR").install, "Restart and Install");
    assert.equal(updateText("zh-TW").later, "稍後");
  });

  it("shows Korean dialogs with the same button order and ids when the locale is ko", async () => {
    const { autoUpdater, dialogs, create } = fixture({ responses: [1] });
    autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
    const controller = await create({ autoDownload: false, locale: () => "ko-KR" });
    await controller.checkForUpdates({ manual: true });
    assert.deepEqual(dialogs[0].buttons, ["업데이트 다운로드", "나중에"]);
    assert.match(dialogs[0].message, /3.17.0/);
    assert.deepEqual([dialogs[0].defaultId, dialogs[0].cancelId], [0, 1]);
    autoUpdater.emitDownloaded();
    await controller.installUpdate({ confirm: true });
    assert.deepEqual(dialogs[1].buttons, ["다시 시작하고 설치", "나중에"]);
    assert.deepEqual([dialogs[1].defaultId, dialogs[1].cancelId], [0, 1]);
  });

  it("attaches all four update dialogs to a visible parent, and to none when getParent is absent or null", async () => {
    async function runAll(overrides: Record<string, unknown>) {
      const parents: unknown[] = [];
      const available = { isUpdateAvailable: true, updateInfo: { version: "3.17.0" } };
      for (const scenario of ["up-to-date", "available", "failed", "downloaded"]) {
        const f = fixture({ responses: [1] });
        if (scenario === "available") f.autoUpdater.checkResult = available;
        if (scenario === "failed") f.autoUpdater.checkForUpdates = async () => { throw new Error("offline"); };
        const controller = await f.create({ ...overrides, autoDownload: scenario !== "available" });
        if (scenario === "downloaded") { f.autoUpdater.emitDownloaded(); await settle(); } else await controller.checkForUpdates({ manual: true });
        assert.equal(f.dialogs.length, 1, scenario);
        parents.push(...f.parents);
      }
      return parents;
    }
    const parent = { id: "parent" };
    assert.deepEqual(await runAll({ getParent: () => parent }), [parent, parent, parent, parent]);
    for (const overrides of [{}, { getParent: () => null }]) {
      assert.deepEqual(await runAll(overrides), [null, null, null, null]);
    }
  });
});

describe("visibleParentWindow", () => {
  const win = (o: { destroyed?: boolean; visible?: boolean; minimized?: boolean } = {}) => ({
    isDestroyed: () => o.destroyed ?? false,
    isVisible: () => o.visible ?? true,
    isMinimized: () => o.minimized ?? false,
  });

  it("prefers a visible settings window", () => {
    const settings = win(), main = win();
    assert.equal(visibleParentWindow([settings, main]), settings);
  });

  it("falls back to main when settings is hidden", () => {
    const main = win();
    assert.equal(visibleParentWindow([win({ visible: false }), main]), main);
  });

  it("skips minimized, destroyed, null and undefined windows", () => {
    const main = win();
    assert.equal(visibleParentWindow([win({ minimized: true }), win({ destroyed: true }), null, undefined, main]), main);
  });

  it("returns null when every candidate is excluded", () => {
    assert.equal(visibleParentWindow([win({ minimized: true }), win({ destroyed: true }), win({ visible: false }), null, undefined]), null);
  });
});
