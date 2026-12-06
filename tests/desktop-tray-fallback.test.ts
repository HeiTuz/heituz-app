import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createTrayOrNull, effectiveSettings, keepsRunningOnClose, startsHidden } from "../desktop/lib/tray-fallback.mjs";
import { createSettingsStore, DEFAULT_SETTINGS, defaultSettings, sanitizeSettings } from "../desktop/lib/settings.mjs";
import { wireAppLifecycle } from "../desktop/lib/app-lifecycle.mjs";

/** Linux stage 3 (a): with no tray to come back through, closing the window quits instead of hiding the app nowhere. */
const root = mkdtempSync(join(tmpdir(), "imggen2-tray-fallback-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const quiet = { warn: () => {}, error: () => {} };

describe("settings defaults by platform", () => {
  it("starts Linux with keep-running off and leaves macOS and Windows as they were", () => {
    assert.equal(defaultSettings("linux").keepRunningOnClose, false);
    assert.equal(defaultSettings("darwin").keepRunningOnClose, true);
    assert.equal(defaultSettings("win32").keepRunningOnClose, true);
    assert.equal(DEFAULT_SETTINGS.keepRunningOnClose, true);
    assert.deepEqual({ ...defaultSettings("linux"), keepRunningOnClose: true }, { ...DEFAULT_SETTINGS });
  });

  it("reads a value the user saved as saved on every platform", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      assert.equal(sanitizeSettings({ keepRunningOnClose: true }, platform).keepRunningOnClose, true, platform);
      assert.equal(sanitizeSettings({ keepRunningOnClose: false }, platform).keepRunningOnClose, false, platform);
    }
    assert.equal(sanitizeSettings({}, "linux").keepRunningOnClose, false);
    assert.equal(sanitizeSettings({ keepRunningOnClose: "yes" }, "linux").keepRunningOnClose, false, "a malformed value falls back to the platform default");
  });

  it("applies the platform default to a fresh, a partial and an unreadable file", () => {
    const fresh = mkdtempSync(join(root, "fresh-"));
    assert.equal(createSettingsStore(fresh, { platform: "linux" }).get().keepRunningOnClose, false);
    assert.equal(createSettingsStore(fresh, { platform: "darwin" }).get().keepRunningOnClose, true);
    const partial = mkdtempSync(join(root, "partial-"));
    writeFileSync(join(partial, "desktop-settings.json"), JSON.stringify({ port: 47400 }));
    assert.equal(createSettingsStore(partial, { platform: "linux" }).get().keepRunningOnClose, false);
    const broken = mkdtempSync(join(root, "broken-"));
    writeFileSync(join(broken, "desktop-settings.json"), "{");
    assert.equal(createSettingsStore(broken, { platform: "linux" }).get().keepRunningOnClose, false);
    const saved = mkdtempSync(join(root, "saved-"));
    writeFileSync(join(saved, "desktop-settings.json"), JSON.stringify({ keepRunningOnClose: true }));
    const store = createSettingsStore(saved, { platform: "linux" });
    assert.equal(store.get().keepRunningOnClose, true, "the user's own choice stays");
    store.update({ port: 47401 });
    assert.equal(JSON.parse(readFileSync(join(saved, "desktop-settings.json"), "utf8")).keepRunningOnClose, true);
  });
});

describe("tray fallback rules", () => {
  it("turns a failed tray into 'no tray' instead of a failed start", () => {
    const warnings: string[] = [];
    assert.equal(createTrayOrNull(() => { throw new Error("no StatusNotifier host"); }, { warn: (line: string) => warnings.push(line) }), null);
    assert.match(warnings[0]!, /tray unavailable: no StatusNotifier host/);
    const tray = { id: 1 };
    assert.equal(createTrayOrNull(() => tray, quiet), tray);
    assert.equal(createTrayOrNull(() => undefined, quiet), null);
  });

  it("keeps running on close only with the saved switch and a tray", () => {
    for (const platform of ["linux", "win32", "darwin"] as const) {
      assert.equal(keepsRunningOnClose({ keepRunningOnClose: true }, true, platform), true, platform);
      assert.equal(keepsRunningOnClose({ keepRunningOnClose: false }, true, platform), false, platform);
    }
    assert.equal(keepsRunningOnClose({ keepRunningOnClose: true }, false, "linux"), false);
    assert.equal(keepsRunningOnClose({ keepRunningOnClose: true }, false, "win32"), false);
    const saved = { keepRunningOnClose: true, port: 47333 };
    assert.equal(effectiveSettings(saved, true, "linux"), saved);
    assert.deepEqual(effectiveSettings(saved, false, "linux"), { keepRunningOnClose: false, port: 47333 });
    assert.equal(saved.keepRunningOnClose, true, "the stored settings object is not changed");
  });

  it("on macOS without a tray, the Dock icon is still a way back unless menu bar only hides it", () => {
    assert.equal(keepsRunningOnClose({ keepRunningOnClose: true }, false, "darwin"), true);
    assert.equal(keepsRunningOnClose({ keepRunningOnClose: true, menubarOnly: false }, false, "darwin"), true);
    assert.equal(keepsRunningOnClose({ keepRunningOnClose: true, menubarOnly: true }, false, "darwin"), false);
    const saved = { keepRunningOnClose: true, menubarOnly: false };
    assert.equal(effectiveSettings(saved, false, "darwin"), saved);
  });

  it("starts hidden only at a login launch with a tray, and never on Linux", () => {
    const settings = { startHidden: true };
    assert.equal(startsHidden({ settings, origin: "login", trayAvailable: true, platform: "darwin" }), true);
    assert.equal(startsHidden({ settings, origin: "login", trayAvailable: true, platform: "win32" }), true);
    assert.equal(startsHidden({ settings, origin: "login", trayAvailable: true, platform: "linux" }), false);
    assert.equal(startsHidden({ settings, origin: "login", trayAvailable: false, platform: "darwin" }), false);
    assert.equal(startsHidden({ settings, origin: "user", trayAvailable: true, platform: "darwin" }), false);
    assert.equal(startsHidden({ settings: { startHidden: false }, origin: "login", trayAvailable: true, platform: "darwin" }), false);
  });
});

describe("closing the last window", () => {
  class FakeApp extends EventEmitter { calls: string[] = []; quit() { this.calls.push("quit"); } exit() { this.calls.push("exit"); } }
  const wire = (keepRunningOnClose?: () => boolean) => {
    const app = new FakeApp();
    const dock: string[] = [];
    wireAppLifecycle({
      app, supervisor: { stop: async () => {}, dispose: () => {} }, windows: { showMain: () => {}, closeAllForQuit: () => {} },
      settingsStore: { get: () => ({ keepRunningOnClose: true }) }, applyDockVisibility: () => dock.push("dock"), logger: quiet,
      ...(keepRunningOnClose ? { keepRunningOnClose } : {}),
    });
    app.emit("window-all-closed");
    return { app, dock };
  };

  it("quits when the desktop says there is nothing to hide into, and keeps running otherwise", () => {
    assert.deepEqual(wire(() => false).app.calls, ["quit"]);
    const kept = wire(() => true);
    assert.deepEqual(kept.app.calls, []);
    assert.deepEqual(kept.dock, ["dock"]);
    assert.deepEqual(wire().app.calls, [], "without the option it follows the saved switch, as before");
  });
});
