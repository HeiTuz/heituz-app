import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { navigateBack, wireMainWindow } from "../desktop/lib/window-lifecycle.mjs";

class FakeWebContents extends EventEmitter {
  reloads = 0;
  url = "http://127.0.0.1:47333/#library";
  backCalls = 0;
  canGoBack = true;
  getURL() { return this.url; }
  navigationHistory = {
    canGoBack: () => this.canGoBack,
    goBack: () => { this.backCalls += 1; },
  };

  reload() {
    this.reloads += 1;
  }
}

class FakeWindow extends EventEmitter {
  destroyed = false;
  webContents = new FakeWebContents();

  isDestroyed() {
    return this.destroyed;
  }
}

function fixture() {
  const win = new FakeWindow();
  const calls: string[] = [];
  const scheduled: Array<{ callback: () => void; delay: number }> = [];
  let currentTime = 0;
  let keepRunningOnClose = true;
  const manager = {
    quitting: false,
    main: win as FakeWindow | null,
    getSettings: () => ({ keepRunningOnClose }),
    goBack: (target: FakeWindow) => navigateBack(target, "http://127.0.0.1:47333"),
    onHiddenToTray: () => calls.push("hidden"),
    onVisibilityChange: () => calls.push("visibility"),
  };
  const wire = (target = win) => wireMainWindow(target, {
    manager,
    now: () => currentTime,
    schedule: (callback: () => void, delay: number) => scheduled.push({ callback, delay }),
  });
  return {
    win,
    calls,
    manager,
    scheduled,
    wire,
    setKeepRunning: (value: boolean) => { keepRunningOnClose = value; },
    setTime: (value: number) => { currentTime = value; },
  };
}

describe("desktop main-window lifecycle", () => {
  it("exposes the back action in the native View menu with a platform shortcut", () => {
    const menu = readFileSync(new URL("../desktop/lib/menu.mjs", import.meta.url), "utf8");
    const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
    assert.match(menu, /label: t\.back, accelerator: isMac \? "Cmd\+\[" : "Alt\+Left", click: \(_item, window\) => actions\.goBack\(window\)/);
    assert.match(main, /goBack: \(window\) => windows\.goBack\(window\)/);
  });

  it("routes the mouse back command through the viewer's Chromium history entry", () => {
    const { win, wire } = fixture();
    wire();
    win.emit("app-command", {}, "browser-forward");
    assert.equal(win.webContents.backCalls, 0);
    win.emit("app-command", {}, "browser-backward");
    assert.equal(win.webContents.backCalls, 1);
    win.webContents.canGoBack = false;
    win.emit("app-command", {}, "browser-backward");
    assert.equal(win.webContents.backCalls, 1);
    win.webContents.canGoBack = true;
    win.webContents.url = "file:///loading.html";
    win.emit("app-command", {}, "browser-backward");
    assert.equal(win.webContents.backCalls, 1, "the loading page must not go back into an unrelated app history");
  });

  it("maps macOS Alt+Left to the same history action, without catching unrelated keys", () => {
    const { win, wire } = fixture();
    wire();
    let prevented = 0;
    const event = { preventDefault: () => { prevented += 1; } };
    win.webContents.emit("before-input-event", event, { type: "keyDown", key: "ArrowRight", alt: true });
    win.webContents.emit("before-input-event", event, { type: "keyDown", key: "ArrowLeft", alt: true });
    assert.equal(win.webContents.backCalls, process.platform === "darwin" ? 1 : 0);
    assert.equal(prevented, process.platform === "darwin" ? 1 : 0);
  });

  it("lets close destroy the window and reports tray backgrounding only when enabled", () => {
    const { win, calls, manager, setKeepRunning, wire } = fixture();
    let prevented = 0;
    wire();

    win.emit("close", { preventDefault: () => { prevented += 1; } });
    setKeepRunning(false);
    win.emit("close", { preventDefault: () => { prevented += 1; } });
    setKeepRunning(true);
    manager.quitting = true;
    win.emit("close", { preventDefault: () => { prevented += 1; } });

    assert.equal(prevented, 0, "close must never be intercepted");
    assert.deepEqual(calls, ["hidden"]);
  });

  it("tracks close, hide, and show visibility without clearing a replacement window", () => {
    const { win, calls, manager, wire } = fixture();
    wire();

    win.emit("hide");
    win.emit("show");
    win.emit("closed");
    assert.equal(manager.main, null);
    assert.deepEqual(calls, ["visibility", "visibility", "visibility"]);

    const replacement = new FakeWindow();
    manager.main = replacement;
    win.emit("closed");
    assert.equal(manager.main, replacement);
  });

  it("reloads a killed renderer after the configured delay", () => {
    const { win, scheduled, wire } = fixture();
    wire();

    win.webContents.emit("render-process-gone", {}, { reason: "killed" });

    assert.equal(scheduled.length, 1, "a killed renderer must be recoverable");
    assert.equal(scheduled[0]?.delay, 250);
    scheduled[0]?.callback();
    assert.equal(win.webContents.reloads, 1);
  });

  it("allows only three reloads inside one minute", () => {
    const { win, scheduled, wire } = fixture();
    wire();

    for (let count = 0; count < 4; count += 1) {
      win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    }
    for (const task of scheduled) task.callback();

    assert.equal(scheduled.length, 3);
    assert.equal(win.webContents.reloads, 3);
  });

  it("gives each recreated window a fresh reload budget", () => {
    const { win, manager, scheduled, wire } = fixture();
    wire();
    for (let count = 0; count < 3; count += 1) {
      win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    }

    const replacement = new FakeWindow();
    manager.main = replacement;
    wire(replacement);
    replacement.webContents.emit("render-process-gone", {}, { reason: "crashed" });

    assert.equal(scheduled.length, 4, "a replacement window must not inherit the old reload count");
  });

  it("expires reload attempts at the budget window boundary", () => {
    const { win, scheduled, setTime, wire } = fixture();
    wire();
    for (let count = 0; count < 3; count += 1) {
      win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    }

    setTime(60_000);
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });

    assert.equal(scheduled.length, 4);
  });

  it("suppresses clean exits and reloads once quitting starts", () => {
    const { win, manager, scheduled, wire } = fixture();
    wire();

    win.webContents.emit("render-process-gone", {}, { reason: "clean-exit" });
    manager.quitting = true;
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });

    assert.equal(scheduled.length, 0);
  });

  it("rechecks quitting and window destruction before a scheduled reload", () => {
    const first = fixture();
    first.wire();
    first.win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    first.manager.quitting = true;
    first.scheduled[0]?.callback();
    assert.equal(first.win.webContents.reloads, 0);

    const second = fixture();
    second.wire();
    second.win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    second.win.destroyed = true;
    second.scheduled[0]?.callback();
    assert.equal(second.win.webContents.reloads, 0);
  });
});
