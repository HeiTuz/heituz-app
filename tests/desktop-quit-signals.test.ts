import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { QUIT_SIGNALS, wireAppLifecycle } from "../desktop/lib/app-lifecycle.mjs";

/**
 * Linux stage 3 (b): SIGTERM/SIGINT (kill, a service manager, Ctrl+C) end the app without a question, through the same quit path
 * as an OS shutdown: the desktop's own server is stopped, a guest server is never touched (the supervisor has no child for it).
 */
class FakeApp extends EventEmitter {
  calls: string[] = [];
  quit() { this.calls.push("quit"); this.emit("before-quit", { preventDefault: () => this.calls.push("prevent") }); }
  exit(code: number) { this.calls.push(`exit:${code}`); }
}

function fixture({ confirmStop = null as ((kind: string) => Promise<boolean>) | null, ownChild = true, stopGate = null as Promise<void> | null } = {}) {
  const app = new FakeApp();
  const signals = new EventEmitter();
  const calls: string[] = [];
  const supervisor = {
    start: async () => { calls.push("start"); },
    // As ServerSupervisor.stop(): it stops only the child it started; attached to a guest there is none.
    stop: async () => { calls.push(ownChild ? "stop-own-child" : "stop-nothing"); if (stopGate) await stopGate; },
    dispose: () => calls.push("dispose"),
  };
  const lifecycle = wireAppLifecycle({
    app, supervisor, signals, confirmStop,
    windows: { showMain: () => {}, closeAllForQuit: () => calls.push("close"), markQuitting: () => calls.push("mark") },
    settingsStore: { get: () => ({ keepRunningOnClose: true }) }, applyDockVisibility: () => {},
    onQuitCommitted: () => calls.push("cleanup"), logger: { warn: () => {}, error: (line: string) => calls.push(`error:${line}`) },
  });
  return { app, signals, calls, lifecycle };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("quit on SIGTERM and SIGINT", () => {
  it("listens for exactly SIGTERM and SIGINT", () => {
    assert.deepEqual(QUIT_SIGNALS, ["SIGTERM", "SIGINT"]);
    const { signals } = fixture();
    assert.equal(signals.listenerCount("SIGTERM"), 1);
    assert.equal(signals.listenerCount("SIGINT"), 1);
    assert.equal(signals.listenerCount("SIGHUP"), 0);
  });

  for (const signal of QUIT_SIGNALS) {
    it(`${signal} skips the busy question and stops the desktop's own server before exiting`, async () => {
      const asked: string[] = [];
      const { app, signals, calls } = fixture({ confirmStop: async (kind) => { asked.push(kind); return false; } });
      signals.emit(signal);
      await settle();
      assert.deepEqual(asked, [], "nobody is there to answer");
      assert.deepEqual(calls, ["mark", "cleanup", "close", "stop-own-child", "dispose"]);
      assert.deepEqual(app.calls, ["quit", "prevent", "exit:0"]);
    });
  }

  it("leaves a guest server alone", async () => {
    const { signals, calls } = fixture({ ownChild: false });
    signals.emit("SIGTERM");
    await settle();
    assert.ok(calls.includes("stop-nothing") && !calls.includes("stop-own-child"));
  });

  it("ends an open busy question instead of waiting for it", async () => {
    let answer: ((value: boolean) => void) | null = null;
    const { app, signals, calls } = fixture({ confirmStop: () => new Promise((resolve) => { answer = resolve; }) });
    app.quit();
    await settle();
    assert.ok(answer, "the normal quit asks");
    assert.deepEqual(calls, []);
    signals.emit("SIGTERM");
    await settle();
    assert.ok(calls.includes("stop-own-child"));
    assert.equal(app.calls.at(-1), "exit:0");
    answer!(false);
    await settle();
    assert.equal(app.calls.filter((call) => call.startsWith("exit")).length, 1, "the late answer changes nothing");
  });

  it("a second signal during the quit does not start another one, it exits without waiting", async () => {
    const { app, signals, calls } = fixture();
    signals.emit("SIGTERM");
    signals.emit("SIGINT");
    assert.ok(app.calls.includes("exit:1"), "the repeat exits at once");
    await settle();
    assert.equal(calls.filter((call) => call === "stop-own-child").length, 1);
    assert.equal(app.calls.filter((call) => call === "quit").length, 1);
  });

  it("a signal while the server stops for an update wins: the update is not installed", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { app, signals, calls, lifecycle } = fixture({ stopGate: gate });
    const prepared = lifecycle.prepareForUpdateInstall();
    await settle();
    signals.emit("SIGTERM");
    release!();
    assert.equal(await prepared, false);
    await settle();
    assert.ok(app.calls.includes("exit:0"));
    assert.ok(!calls.includes("start"), "no restart after the quit took over");
  });

  it("does nothing with no signal source (Windows)", () => {
    const app = new FakeApp();
    assert.doesNotThrow(() => wireAppLifecycle({
      app, supervisor: { stop: async () => {}, dispose: () => {} }, windows: { showMain: () => {}, closeAllForQuit: () => {} },
      settingsStore: { get: () => ({}) }, applyDockVisibility: () => {},
    }));
  });
});
