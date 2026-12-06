import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createUseBundledGuard, useBundledBusyDialog } from "../desktop/lib/use-bundled-guard.mjs";
import { nativeText } from "../desktop/lib/native-text.mjs";

/**
 * Linux stage 3 (h): "Use Bundled Server" no longer stops a server another program started without asking, and never while that
 * server reports a running generation (or cannot say).
 */
const GUEST = { state: "running", ownership: "guest", url: "http://127.0.0.1:47333", guest: { pid: 82657, takeoverBlocker: null } };
type Busy = { busy: boolean; unknown: boolean; jobs: number; ids: string[]; authRequired?: boolean };
const idle: Busy = { busy: false, unknown: false, jobs: 0, ids: [] };
const busy2: Busy = { busy: true, unknown: false, jobs: 2, ids: ["a", "b"] };
const unknown: Busy = { busy: true, unknown: true, jobs: 0, ids: [] };
const locked: Busy = { busy: true, unknown: true, jobs: 0, ids: [], authRequired: true };

function fixture({ checks = [idle] as Busy[], answer = true as boolean | (() => Promise<boolean>), status = GUEST as Record<string, unknown> | (() => Record<string, unknown>) } = {}) {
  const calls: string[] = [];
  const guard = createUseBundledGuard({
    getStatus: () => (typeof status === "function" ? status() : status),
    switchServer: async () => { calls.push("switch"); },
    fetchImpl: (() => { throw new Error("not used"); }) as never,
    confirm: async (_status: unknown, options?: { unverified?: boolean }) => {
      calls.push(options?.unverified ? "confirm:unverified" : "confirm");
      return typeof answer === "function" ? answer() : answer;
    },
    refuse: async (busy: Busy) => { calls.push(`refuse:${busy.unknown ? "unknown" : busy.jobs}`); },
    busyCheck: async ({ url }: { url: string }) => { calls.push(`check:${url}`); return checks.length > 1 ? checks.shift()! : checks[0]!; },
    logger: { error: (line: string) => calls.push(`error:${line}`) },
  });
  return { guard, calls };
}

describe("use the bundled server", () => {
  it("asks first and switches only on a yes, checking the guest before and after the question", async () => {
    const yes = fixture();
    assert.deepEqual(await yes.guard.useBundledServer(), { ok: true });
    assert.deepEqual(yes.calls, [`check:${GUEST.url}`, "confirm", `check:${GUEST.url}`, "switch"]);
    const no = fixture({ answer: false });
    assert.deepEqual(await no.guard.useBundledServer(), { ok: false, reason: "declined" });
    assert.ok(!no.calls.includes("switch"));
  });

  it("refuses while the guest generates, or when that cannot be checked, without asking", async () => {
    for (const [state, reason, notice] of [[busy2, "busy", "refuse:2"], [unknown, "unknown", "refuse:unknown"]] as const) {
      const { guard, calls } = fixture({ checks: [state] });
      assert.deepEqual(await guard.useBundledServer(), { ok: false, reason });
      assert.deepEqual(calls, [`check:${GUEST.url}`, notice]);
    }
  });

  it("refuses a generation that started while the question was open", async () => {
    const { guard, calls } = fixture({ checks: [idle, busy2] });
    assert.deepEqual(await guard.useBundledServer(), { ok: false, reason: "busy" });
    assert.ok(calls.includes("confirm") && !calls.includes("switch"));
  });

  it("does nothing when the guest changed or went away while the question was open", async () => {
    let current: Record<string, unknown> = GUEST;
    const { guard, calls } = fixture({ status: () => current, answer: async () => { current = { ...GUEST, guest: { pid: 1, takeoverBlocker: null } }; return true; } });
    assert.deepEqual(await guard.useBundledServer(), { ok: false, reason: "changed" });
    assert.ok(!calls.includes("switch"));
    current = GUEST;
    const gone = fixture({ status: () => current, answer: async () => { current = { state: "stopped", ownership: null }; return true; } });
    assert.deepEqual(await gone.guard.useBundledServer(), { ok: false, reason: "changed" });
  });

  it("does nothing without a guest that may be taken over", async () => {
    for (const status of [{ state: "running", ownership: "bundled" }, { ...GUEST, guest: { pid: 1, takeoverBlocker: "found by port scan" } }, { ...GUEST, state: "starting" }]) {
      const { guard, calls } = fixture({ status });
      assert.deepEqual(await guard.useBundledServer(), { ok: false, reason: "no-guest" });
      assert.deepEqual(calls, []);
    }
  });

  it("takes the app window's own yes as the question, but still checks for generations", async () => {
    const done = fixture();
    assert.deepEqual(await done.guard.useBundledServer({ confirmed: true }), { ok: true });
    assert.ok(!done.calls.includes("confirm"));
    const busy = fixture({ checks: [busy2] });
    assert.deepEqual(await busy.guard.useBundledServer({ confirmed: true }), { ok: false, reason: "busy" });
  });

  it("a LAN-mode guest that wants its own token is not a dead end: it asks, saying the check was not possible", async () => {
    const yes = fixture({ checks: [locked] });
    assert.deepEqual(await yes.guard.useBundledServer(), { ok: true });
    assert.deepEqual(yes.calls, [`check:${GUEST.url}`, "confirm:unverified", `check:${GUEST.url}`, "switch"]);
    const no = fixture({ checks: [locked], answer: false });
    assert.deepEqual(await no.guard.useBundledServer(), { ok: false, reason: "declined" });
    const started = fixture({ checks: [locked, busy2] });
    assert.deepEqual(await started.guard.useBundledServer(), { ok: false, reason: "busy" }, "a generation seen after the question still refuses");
  });

  it("the app window's precheck refuses before its question, and reports a locked guest", async () => {
    const busy = fixture({ checks: [busy2] });
    assert.deepEqual(await busy.guard.precheck(), { ok: false, reason: "busy" });
    assert.deepEqual(busy.calls, [`check:${GUEST.url}`, "refuse:2"]);
    assert.deepEqual(await fixture({ checks: [unknown] }).guard.precheck(), { ok: false, reason: "unknown" });
    assert.deepEqual(await fixture({ checks: [locked] }).guard.precheck(), { ok: true, unverified: true });
    assert.deepEqual(await fixture().guard.precheck(), { ok: true, unverified: false });
    const none = fixture({ status: { state: "running", ownership: "bundled" } });
    assert.deepEqual(await none.guard.precheck(), { ok: true, unverified: false });
    assert.deepEqual(none.calls, []);
  });

  it("a failing question counts as no, and a double click shares one attempt", async () => {
    const failing = fixture({ answer: async () => { throw new Error("dialog gone"); } });
    assert.deepEqual(await failing.guard.useBundledServer(), { ok: false, reason: "declined" });
    const twice = fixture();
    const [a, b] = await Promise.all([twice.guard.useBundledServer(), twice.guard.useBundledServer()]);
    assert.deepEqual([a, b], [{ ok: true }, { ok: true }]);
    assert.equal(twice.calls.filter((call) => call === "switch").length, 1);
    assert.deepEqual(await twice.guard.useBundledServer(), { ok: true }, "a later click is a new attempt");
  });

  it("builds the refusal notice in all four locales", () => {
    for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
      const text = nativeText(locale).useBundledBusy;
      const running = useBundledBusyDialog(text, busy2);
      assert.ok(running.detail.includes("2") && !running.detail.includes("{count}"), locale);
      assert.equal(running.buttons.length, 1);
      assert.equal(useBundledBusyDialog(text, unknown).detail, text.unknownDetail);
    }
  });

  it("every entry point goes through the guarded action: the tray, the settings window and the app window", () => {
    const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");
    assert.match(read("desktop/lib/tray.mjs"), /click: \(\) => this\.actions\.useBundledServer\?\.\(\)/);
    const ipc = read("desktop/lib/ipc.mjs");
    assert.match(ipc, /if \(isBundledPage\(e\)\) return actions\.useBundledServer\(\);/);
    assert.match(ipc, /return actions\.useBundledServer\(\{ confirmed: true \}\);/);
    assert.match(read("desktop/main.mjs"), /useBundledServer: \(options\) => useBundled\.useBundledServer\(options\)/);
  });
});
