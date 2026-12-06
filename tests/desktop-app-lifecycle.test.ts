import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { wireAppLifecycle } from "../desktop/lib/app-lifecycle.mjs";

class FakeApp extends EventEmitter {
  calls: string[] = [];
  quit() { this.calls.push("quit"); }
  exit(code: number) { this.calls.push(`exit:${code}`); }
}

type ConfirmStop = ((kind: string) => Promise<boolean>) | null;

function fixture({ powerMonitor = undefined as EventEmitter | undefined, now = Date.now, onQuitCommitted = () => {}, onMarkQuitting = () => {}, confirmStop = null as ConfirmStop,
  mcpDrain = undefined as (() => Promise<void>) | undefined, mcpResume = undefined as (() => Promise<void>) | undefined } = {}) {
  const app = new FakeApp();
  const calls: string[] = [];
  let releaseStop: (() => void) | null = null;
  const supervisor = {
    start: async () => { calls.push("start"); },
    stop: () => new Promise<void>((resolve) => { calls.push("stop"); releaseStop = resolve; }),
    dispose: () => calls.push("dispose"),
  };
  const windows = {
    showMain: () => calls.push("show"),
    markQuitting: onMarkQuitting,
    closeAllForQuit: () => calls.push("close"),
  };
  const settingsStore = { get: () => ({ keepRunningOnClose: false }) };
  const coordinator = wireAppLifecycle({
    app,
    supervisor,
    windows,
    settingsStore,
    applyDockVisibility: () => calls.push("dock"),
    onQuitCommitted,
    powerMonitor,
    now,
    confirmStop,
    mcpDrain,
    mcpResume,
    logger: { error: (value: unknown) => calls.push(`error:${String(value)}`) },
  });
  return { app, calls, coordinator, supervisor, releaseStop: () => releaseStop?.() };
}

describe("desktop app lifecycle", () => {
  it("prevents normal quit until the server has stopped", async () => {
    const { app, calls, releaseStop } = fixture();
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });

    assert.equal(prevented, 1);
    assert.deepEqual(calls, ["close", "stop"]);
    assert.deepEqual(app.calls, []);

    releaseStop();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["close", "stop", "dispose"]);
    assert.deepEqual(app.calls, ["exit:0"]);
  });

  it("commits a repeated normal quit only once", () => {
    let commits = 0;
    const { app, calls } = fixture({ onQuitCommitted: () => { commits += 1; } });
    const event = { preventDefault() {} };

    app.emit("before-quit", event);
    app.emit("before-quit", event);

    assert.equal(commits, 1);
    assert.equal(calls.filter((call) => call === "close").length, 1);
    assert.equal(calls.filter((call) => call === "stop").length, 1);
  });

  it("blocks incidental quit while preparing an update then allows updater quit", async () => {
    const { app, calls, coordinator, releaseStop } = fixture();
    const preparing = coordinator.prepareForUpdateInstall();
    let prevented = 0;

    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    app.emit("window-all-closed");
    assert.equal(prevented, 1);
    assert.deepEqual(app.calls, []);

    releaseStop();
    assert.equal(await preparing, true);
    assert.deepEqual(calls, ["stop", "dispose"]);

    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1, "updater-owned quit must not be intercepted");
    assert.deepEqual(app.calls, []);
  });

  it("does not commit a vetoed quit while an update is preparing", async () => {
    let commits = 0;
    const { app, coordinator, releaseStop } = fixture({ onQuitCommitted: () => { commits += 1; } });
    const preparing = coordinator.prepareForUpdateInstall();

    app.emit("before-quit", { preventDefault() {} });
    assert.equal(commits, 0);

    releaseStop();
    await preparing;
  });

  it("marks quitting before committing an updater pass-through exactly once", async () => {
    const order: string[] = [];
    const { app, coordinator, releaseStop } = fixture({
      onMarkQuitting: () => order.push("mark"),
      onQuitCommitted: () => order.push("commit"),
    });
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    await preparing;

    app.emit("before-quit", { preventDefault() {} });
    app.emit("before-quit", { preventDefault() {} });
    assert.deepEqual(order, ["mark", "commit"]);
  });

  it("runs the existing window-close policy while idle", () => {
    const { app } = fixture();
    app.emit("window-all-closed");
    assert.deepEqual(app.calls, ["quit"]);
  });

  it("opens the window on a manual relaunch but not on a login relaunch", () => {
    const { app, calls } = fixture();
    app.emit("second-instance", {}, ["HeiTuz", "--autostart"]);
    assert.deepEqual(calls, []);
    app.emit("second-instance", {}, ["HeiTuz"]);
    assert.deepEqual(calls, ["show"]);
  });

  it("recovers to running when an update install is aborted", async () => {
    const { app, calls, coordinator, releaseStop } = fixture();
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    assert.equal(await preparing, true);
    // The installer handoff never happened: the app must come back with its
    // server instead of sitting drained (opencodex's abort_restart).
    await coordinator.abortUpdateInstall();
    assert.deepEqual(calls, ["stop", "dispose", "start"]);
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1, "lifecycle is running again and intercepts quit");
    await coordinator.abortUpdateInstall();
    assert.deepEqual(calls, ["stop", "dispose", "start", "close", "stop"], "second abort is a no-op");
    releaseStop();
  });

  it("consumes a queued updater quit veto once, then drains a user quit", async () => {
    let now = 1_000;
    let commits = 0;
    const { app, calls, coordinator, releaseStop } = fixture({
      now: () => now,
      onQuitCommitted: () => { commits += 1; },
    });
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    await preparing;
    await coordinator.abortUpdateInstall({ vetoQueuedQuit: true });

    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(commits, 0);
    assert.equal(calls.filter((call) => call === "stop").length, 1);

    now += 1;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 2);
    assert.equal(commits, 1);
    assert.equal(calls.filter((call) => call === "stop").length, 2);
    releaseStop();
  });

  it("expires the queued updater quit veto after two seconds", async () => {
    let now = 5_000;
    let commits = 0;
    const { app, coordinator, releaseStop } = fixture({
      now: () => now,
      onQuitCommitted: () => { commits += 1; },
    });
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    await preparing;
    await coordinator.abortUpdateInstall({ vetoQueuedQuit: true });

    now += 2_000;
    app.emit("before-quit", { preventDefault() {} });

    assert.equal(commits, 1);
    releaseStop();
  });

  it("a failed install drain does not wedge the app between quit-able states", async () => {
    const { app, calls, coordinator, supervisor, releaseStop } = fixture();
    let boom = true;
    (supervisor as { dispose: () => void }).dispose = () => {
      calls.push("dispose");
      if (boom) { boom = false; throw new Error("boom"); }
    };
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    await assert.rejects(preparing, /boom/);
    assert.deepEqual(calls, ["stop", "dispose", "start"], "failed drain recovers the server");
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1, "back to running: a normal quit drains the server again");
    releaseStop();
  });

  it("a rejected server stop aborts the install and recovers the server", async () => {
    const { app, calls, coordinator, supervisor } = fixture();
    (supervisor as { stop: () => Promise<void> }).stop = async () => {
      calls.push("stop");
      throw new Error("drain failed");
    };
    await assert.rejects(coordinator.prepareForUpdateInstall(), /drain failed/);
    assert.deepEqual(calls, ["stop", "start"], "no dispose, no install path — the server comes back");
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1, "lifecycle is running again, not stuck in update states");
  });
});

describe("desktop background-mode wiring", () => {
  it("routes quit, update install, restart, a settings restart and the phone switch through one busy guard", () => {
    const main = readFileSync("desktop/main.mjs", "utf8");
    assert.match(main, /const busyGuard = createBusyGuard\(/);
    assert.match(main, /wireAppLifecycle\(\{[^}]*confirmStop: busyGuard\.confirmStop/s);
    assert.match(main, /mcpDrain: mcpUpdate\?\.drain, mcpResume: mcpUpdate\?\.resume/);
    assert.ok(main.indexOf("await installMcpProxy") < main.indexOf("await createUpdaterController"));
    assert.ok(main.indexOf("await supervisor.start(settingsStore.get())") < main.indexOf("await mcpUpdate?.resume()"));
    const builder = readFileSync("desktop/electron-builder.yml", "utf8");
    assert.match(builder, /^  - desktop\/mcp-proxy\/\*\*$/m);
    assert.match(main, /createPhoneController\(\{[^}]*confirmStop: busyGuard\.confirmStop/);
    assert.match(main, /restartServer: async \(\) => \{\s*if \(await busyGuard\.confirmStop\("restart"\)\) await supervisor\.restart/);
    assert.match(main, /busyGuard\.confirmStop\("restart"\)\.then\(\(allowed\) => \(allowed \? supervisor\.restart\(next\)/);
    const settingsChange = main.split("function onSettingsChanged")[1].split("function applyLoginItem")[0];
    assert.deepEqual(settingsChange.match(/void supervisor\.restart\(next\)/g), ["void supervisor.restart(next)"], "only the phone switch, which asked already, restarts unguarded");
    assert.match(settingsChange, /if \(phoneChange\) void supervisor\.restart\(next\);/);
  });

  it("scopes startHidden to login launches only", () => {
    const main = readFileSync("desktop/main.mjs", "utf8");
    // The rule itself (login launch only, with a tray, never on Linux) is desktop/lib/tray-fallback.mjs, tested in desktop-tray-fallback.
    assert.match(main, /startHiddenAtLogin = startsHidden\(\{ settings: \w+, origin,/);
    assert.match(main, /if \(!startHiddenAtLogin\) windows\.showMain\(\)/);
    assert.ok(!main.includes("!settingsStore.get().startHidden) windows.showMain"));
  });

  it("keeps the tray Open action reachable when the server is down", () => {
    const tray = readFileSync("desktop/lib/tray.mjs", "utf8");
    assert.match(tray, /label: t\.openApp, click: \(\) => this\.actions\.openApp\(\) \}/);
    const popup = readFileSync("desktop/pages/tray.js", "utf8");
    assert.ok(!popup.includes('$("open").disabled'));
  });
});

describe("desktop app lifecycle with the busy guard", () => {
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

  it("asks before a quit and stops nothing when the answer is cancel", async () => {
    const kinds: string[] = [];
    const { app, calls } = fixture({ confirmStop: async (kind) => { kinds.push(kind); return false; } });
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    await settle();
    assert.deepEqual([prevented, kinds, calls, app.calls], [1, ["quit"], [], []]);
    app.emit("before-quit", { preventDefault() {} });
    await settle();
    assert.deepEqual(kinds, ["quit", "quit"], "back to running: the next quit asks again");
  });

  it("quits once the guard allows it", async () => {
    let allow: (value: boolean) => void = () => {};
    const { app, calls, releaseStop } = fixture({ confirmStop: () => new Promise((resolve) => { allow = resolve; }) });
    app.emit("before-quit", { preventDefault() {} });
    await settle();
    assert.deepEqual(calls, [], "nothing closes or stops while the question or the wait is open");
    allow(true);
    await settle();
    assert.deepEqual(calls, ["close", "stop"]);
    releaseStop();
    await settle();
    assert.deepEqual(app.calls, ["exit:0"]);
  });

  it("hands a quit during the question or wait to the guard instead of starting a second quit", async () => {
    const kinds: string[] = [];
    let allow: (value: boolean) => void = () => {};
    const { app, calls } = fixture({
      confirmStop: (kind) => { kinds.push(kind); return kinds.length === 1 ? new Promise((resolve) => { allow = resolve; }) : Promise.resolve(true); },
    });
    app.emit("before-quit", { preventDefault() {} });
    app.emit("before-quit", { preventDefault() {} });
    await settle();
    assert.deepEqual([kinds, calls], [["quit", "quit"], []], "the second request only reaches the guard");
    allow(true);
    await settle();
    assert.equal(calls.filter((call) => call === "stop").length, 1);
  });

  it("counts a failing guard as a cancel", async () => {
    const { app, calls } = fixture({ confirmStop: async () => { throw new Error("no window"); } });
    app.emit("before-quit", { preventDefault() {} });
    await settle();
    assert.equal(calls.filter((call) => call === "stop").length, 0);
    assert.ok(calls.some((call) => call.startsWith("error:")));
  });

  it("asks before an update install and keeps the server when the answer is cancel", async () => {
    const kinds: string[] = [];
    const { app, calls, coordinator } = fixture({
      confirmStop: async (kind) => { kinds.push(kind); return false; },
      mcpDrain: async () => { calls.push("mcp:drain"); },
    });
    assert.equal(await coordinator.prepareForUpdateInstall(), false);
    assert.deepEqual([kinds, calls], [["update"], []]);
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    await settle();
    assert.equal(prevented, 1, "lifecycle is running again");
    assert.deepEqual(kinds, ["update", "quit"]);
  });

  it("drains for the update once the guard allows it", async () => {
    const { calls, coordinator, releaseStop } = fixture({ confirmStop: async () => true });
    const preparing = coordinator.prepareForUpdateInstall();
    await settle();
    releaseStop();
    assert.equal(await preparing, true);
    assert.deepEqual(calls, ["stop", "dispose"]);
  });

  it("drains MCP before the server and resumes it after an aborted install", async () => {
    const { calls, coordinator, releaseStop } = fixture({
      confirmStop: async () => true,
      mcpDrain: async () => { calls.push("mcp:drain"); },
      mcpResume: async () => { calls.push("mcp:resume"); },
    });
    const preparing = coordinator.prepareForUpdateInstall();
    await settle();
    releaseStop();
    assert.equal(await preparing, true);
    await coordinator.abortUpdateInstall();
    assert.deepEqual(calls, ["mcp:drain", "stop", "dispose", "start", "mcp:resume"]);
  });

  it("aborts before stopping the server and resumes MCP when its drain fails", async () => {
    const { app, calls, coordinator, releaseStop } = fixture({
      confirmStop: async () => true,
      mcpDrain: async () => { calls.push("mcp:drain"); throw new Error("MCP still busy"); },
      mcpResume: async () => { calls.push("mcp:resume"); },
    });
    const preparing = coordinator.prepareForUpdateInstall();
    releaseStop();
    await assert.rejects(preparing, /MCP still busy/);
    assert.deepEqual(calls, ["mcp:drain", "mcp:resume"]);
    let prevented = 0;
    app.emit("before-quit", { preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1);
  });

  it("resumes MCP after a server drain failure without proceeding to install", async () => {
    const { calls, coordinator, supervisor } = fixture({
      confirmStop: async () => true,
      mcpDrain: async () => { calls.push("mcp:drain"); },
      mcpResume: async () => { calls.push("mcp:resume"); },
    });
    (supervisor as { stop: () => Promise<void> }).stop = async () => {
      calls.push("stop");
      throw new Error("server drain failed");
    };
    await assert.rejects(coordinator.prepareForUpdateInstall(), /server drain failed/);
    assert.deepEqual(calls, ["mcp:drain", "stop", "start", "mcp:resume"]);
  });

  it("skips the busy question once the OS announces a shutdown and stops the server", async () => {
    const powerMonitor = new EventEmitter();
    const kinds: string[] = [];
    const { app, calls, releaseStop } = fixture({ powerMonitor, confirmStop: async (kind) => { kinds.push(kind); return false; } });
    let shutdownPrevented = 0;
    powerMonitor.emit("shutdown", { preventDefault: () => { shutdownPrevented += 1; } });
    assert.equal(shutdownPrevented, 1);
    assert.deepEqual(app.calls, ["quit"]);
    app.emit("before-quit", { preventDefault: () => {} });
    await settle();
    assert.deepEqual(kinds, []);
    assert.deepEqual(calls, ["close", "stop"]);
    releaseStop();
    await settle();
    assert.deepEqual(app.calls, ["quit", "exit:0"]);
  });

  it("drops an open busy question when the shutdown arrives", async () => {
    const powerMonitor = new EventEmitter();
    const { app, calls, releaseStop } = fixture({ powerMonitor, confirmStop: () => new Promise<boolean>(() => {}) });
    app.emit("before-quit", { preventDefault: () => {} });
    await settle();
    assert.deepEqual(calls, []);
    powerMonitor.emit("shutdown", { preventDefault: () => {} });
    app.emit("before-quit", { preventDefault: () => {} });
    assert.deepEqual(calls, ["close", "stop"]);
    releaseStop();
    await settle();
    assert.deepEqual(app.calls, ["quit", "exit:0"]);
  });

  it("still asks on an ordinary quit when a power monitor is wired", async () => {
    const powerMonitor = new EventEmitter();
    const kinds: string[] = [];
    const { app } = fixture({ powerMonitor, confirmStop: async (kind) => { kinds.push(kind); return false; } });
    app.emit("before-quit", { preventDefault: () => {} });
    await settle();
    assert.deepEqual(kinds, ["quit"]);
  });
});

