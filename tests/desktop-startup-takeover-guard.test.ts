import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createStartupTakeoverGuard, useBundledBusyDialog } from "../desktop/lib/use-bundled-guard.mjs";
import { ServerSupervisor } from "../desktop/lib/server.mjs";
import { nativeText } from "../desktop/lib/native-text.mjs";

/**
 * The two takeovers decided at startup (settings `existingServer: "takeover"`, and yes in the startup question) stop the other
 * server only while it is idle. A refusal attaches to that server instead. Injected servers and answers only; nothing listens.
 */
type Busy = { busy: boolean; unknown: boolean; jobs: number; ids: string[]; authRequired?: boolean };
const idle: Busy = { busy: false, unknown: false, jobs: 0, ids: [] };
const busy2: Busy = { busy: true, unknown: false, jobs: 2, ids: ["a", "b"] };
const unknown: Busy = { busy: true, unknown: true, jobs: 0, ids: [] };
const locked: Busy = { busy: true, unknown: true, jobs: 0, ids: [], authRequired: true };
const STATUS = { runtime: { url: "http://127.0.0.1:1/", pid: 4242 } };

function guardFixture({ checks = [idle] as Busy[], answer = true as boolean | (() => Promise<boolean>), refuseResult = (() => Promise.resolve()) as () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const allowTakeover = createStartupTakeoverGuard({
    fetchImpl: (() => { throw new Error("not used"); }) as never,
    confirm: async (_status: unknown, options: { unverified: boolean }) => {
      calls.push(options.unverified ? "confirm:unverified" : "confirm");
      return typeof answer === "function" ? answer() : answer;
    },
    refuse: (busy: Busy) => { calls.push(`refuse:${busy.unknown ? "unknown" : busy.jobs}`); return refuseResult(); },
    busyCheck: async ({ url }: { url: string }) => { calls.push(`check:${url}`); return checks.length > 1 ? checks.shift()! : checks[0]!; },
    logger: { error: (line: string) => calls.push(`error:${line}`) },
  });
  return { allowTakeover, calls };
}

describe("startup takeover guard: the rule", () => {
  it("lets an idle server be replaced without asking anything", async () => {
    const { allowTakeover, calls } = guardFixture();
    assert.deepEqual(await allowTakeover(STATUS), { ok: true });
    assert.deepEqual(calls, ["check:http://127.0.0.1:1"]);
  });

  it("refuses a running generation, or an answer it cannot read, and hands the notice back instead of showing it", async () => {
    for (const [state, reason, notice] of [[busy2, "busy", "refuse:2"], [unknown, "unknown", "refuse:unknown"]] as const) {
      // The notice that never closes must not hold anything: the guard has already answered.
      const { allowTakeover, calls } = guardFixture({ checks: [state], refuseResult: () => new Promise(() => {}) });
      const verdict = await allowTakeover(STATUS) as { ok: boolean; reason: string; notice: () => Promise<void> };
      assert.deepEqual({ ok: verdict.ok, reason: verdict.reason }, { ok: false, reason });
      assert.deepEqual(calls, ["check:http://127.0.0.1:1"], "nobody is told until the caller knows it attached");
      void verdict.notice();
      assert.deepEqual(calls, ["check:http://127.0.0.1:1", notice]);
    }
  });

  it("a failing notice is logged and never throws out of notice()", async () => {
    const { allowTakeover, calls } = guardFixture({ checks: [busy2], refuseResult: () => Promise.reject(new Error("no window")) });
    const verdict = await allowTakeover(STATUS) as { ok: boolean; reason: string; notice: () => Promise<void> };
    assert.equal(verdict.reason, "busy");
    await verdict.notice();
    assert.ok(calls.some((call) => call.startsWith("error:") && call.includes("no window")));
  });

  it("a server that wants its own token (LAN mode) is asked about, saying the check was not possible", async () => {
    const yes = guardFixture({ checks: [locked, idle] });
    assert.deepEqual(await yes.allowTakeover(STATUS), { ok: true });
    assert.deepEqual(yes.calls, ["check:http://127.0.0.1:1", "confirm:unverified", "check:http://127.0.0.1:1"]);
    const no = guardFixture({ checks: [locked], answer: false });
    assert.deepEqual(await no.allowTakeover(STATUS), { ok: false, reason: "declined" });
    assert.ok(!no.calls.some((call) => call.startsWith("refuse")), "a no needs no extra notice");
    const failing = guardFixture({ checks: [locked], answer: async () => { throw new Error("dialog gone"); } });
    assert.deepEqual(await failing.allowTakeover(STATUS), { ok: false, reason: "declined" });
    const started = guardFixture({ checks: [locked, busy2] });
    const afterQuestion = await started.allowTakeover(STATUS);
    assert.deepEqual({ ok: afterQuestion.ok, reason: (afterQuestion as { reason?: string }).reason }, { ok: false, reason: "busy" }, "a generation seen after the question still refuses");
    const walled = guardFixture({ checks: [locked, locked] });
    assert.deepEqual(await walled.allowTakeover(STATUS), { ok: true }, "a token wall seen again does not undo the yes");
    assert.deepEqual(walled.calls, ["check:http://127.0.0.1:1", "confirm:unverified", "check:http://127.0.0.1:1"]);
  });

  it("an unattended start (login) never asks about a server it cannot check: it keeps it", async () => {
    const calls: string[] = [];
    const allowTakeover = createStartupTakeoverGuard({
      fetchImpl: (() => { throw new Error("not used"); }) as never,
      unattended: true,
      confirm: async () => { calls.push("confirm"); return true; },
      refuse: async () => { calls.push("refuse"); },
      busyCheck: async () => locked,
    });
    assert.deepEqual(await allowTakeover(STATUS), { ok: false, reason: "declined" });
    assert.deepEqual(calls, []);
  });

  it("refuses a status without a server address", async () => {
    const { allowTakeover, calls } = guardFixture();
    assert.deepEqual(await allowTakeover({ runtime: null }), { ok: false, reason: "unknown" });
    assert.deepEqual(calls, []);
  });

  it("the notice says the app attached to that server, in all four locales", () => {
    for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
      const text = nativeText(locale).useBundledBusy;
      assert.ok(text.startupNote, locale);
      const plain = useBundledBusyDialog(text, busy2);
      const startup = useBundledBusyDialog(text, busy2, { startup: true });
      assert.ok(startup.detail.startsWith(plain.detail) && startup.detail.endsWith(text.startupNote), locale);
      assert.ok(!plain.detail.includes(text.startupNote), "the tray's notice is unchanged");
    }
  });
});

type Child = EventEmitter & { pid: number; stdout: PassThrough; stderr: PassThrough; exitCode: number | null; signalCode: string | null; kill: () => boolean };
const statusRun = (doc: Record<string, unknown>, code: number) => ({ code, stdout: JSON.stringify({ schema: "imggen2-status/1", manager: { state: "absent" }, serviceOwnership: "unmanaged", stoppable: false, runtime: null, ...doc }), stderr: "" });
const ABSENT = statusRun({ liveness: "absent-proven" }, 3);
const NATIVE = statusRun({ liveness: "live", stoppable: true, runtime: { pid: 4242, url: "http://127.0.0.1:1", bootId: "native", startedAt: 1, launcher: "foreground", root: "/elsewhere", app: "imggen2" } }, 0);
const STOPPED = { code: 0, stdout: JSON.stringify({ schema: "imggen2-stop/1", ok: true, outcome: "stopped", runtimeDown: true }), stderr: "" };
const settingsWith = (existingServer: string) => ({ port: 47333, existingServer, nodeBinary: "/fake/node", configDir: "", devLogging: false });

type Verdict = { ok: boolean; reason?: string };
function harness(cliAnswers: Array<{ code: number | null; stdout: string; stderr: string }>, { guard, askTakeover }: { guard?: ((status: unknown) => Promise<Verdict>) | null; askTakeover?: (status: unknown) => Promise<{ approve: boolean }> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-startup-takeover-"));
  const children: Child[] = [];
  const cliCalls: string[][] = [];
  const asked: unknown[] = [];
  const checked: unknown[] = [];
  const spawnFn = () => {
    const child = Object.assign(new EventEmitter(), { pid: 9000 + children.length, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, kill: () => true }) as Child;
    children.push(child);
    return child;
  };
  const runCli = async (args: string[]) => { cliCalls.push(args); return cliAnswers.length > 1 ? cliAnswers.shift()! : cliAnswers[0]!; };
  const supervisor = new ServerSupervisor({
    rootDir: dir, logFile: join(dir, "server.log"), isPackaged: false, spawnFn: spawnFn as never, runCli, probe: async () => "refused",
    askTakeover: async (status: unknown) => { asked.push(status); return (askTakeover ?? (async () => ({ approve: false })))(status); },
    takeoverGuard: guard === null ? null : async (status: unknown) => { checked.push(status); return (guard ?? (async () => ({ ok: true })))(status); },
  });
  const cleanup = async () => {
    const stream = (supervisor as unknown as { logStream: { end: (cb: () => void) => void } | null }).logStream;
    if (stream) await new Promise<void>((resolve) => stream.end(() => resolve()));
    supervisor.dispose();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  const stops = () => cliCalls.filter((args) => args[0] === "stop").length;
  const logs: string[] = [];
  supervisor.on("log", (line: string) => logs.push(line));
  return { supervisor, children, asked, checked, stops, cleanup, logs };
}

describe("startup takeover guard: the supervisor", () => {
  it('the "takeover" setting replaces an idle server without a question', async () => {
    const h = harness([NATIVE, NATIVE, STOPPED]);
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.asked.length, 0, "no question is added to the standing answer");
      assert.equal(h.checked.length, 1);
      assert.equal(h.stops(), 1);
      assert.equal(h.children.length, 1);
    } finally {
      await h.cleanup();
    }
  });

  it('the "takeover" setting keeps a generating or unreadable server: it attaches, stops nothing and says so', async () => {
    for (const reason of ["busy", "unknown"]) {
      const h = harness([NATIVE], { guard: async () => ({ ok: false, reason }) });
      try {
        await h.supervisor.start(settingsWith("takeover"));
        const snap = h.supervisor.snapshot();
        assert.equal(snap.state, "running", reason);
        assert.equal(snap.ownership, "guest", reason);
        assert.equal(snap.guest.pid, 4242, reason);
        assert.ok(snap.note?.includes(reason), "the status carries why the server was not replaced");
        assert.equal(h.stops(), 0, reason);
        assert.equal(h.children.length, 0, reason);
        assert.equal(h.asked.length, 0, reason);
      } finally {
        await h.cleanup();
      }
    }
  });

  it("yes in the startup question is not asked again, but the server is checked right after it", async () => {
    const order: string[] = [];
    const h = harness([NATIVE, NATIVE, STOPPED], {
      askTakeover: async () => { order.push("ask"); return { approve: true }; },
      guard: async () => { order.push("check"); return { ok: true }; },
    });
    try {
      await h.supervisor.start(settingsWith("ask"));
      assert.deepEqual(order, ["ask", "check"]);
      assert.equal(h.stops(), 1);
      assert.equal(h.children.length, 1);
    } finally {
      await h.cleanup();
    }
  });

  it("yes in the startup question still attaches when the server turned out to be generating", async () => {
    const h = harness([NATIVE], { askTakeover: async () => ({ approve: true }), guard: async () => ({ ok: false, reason: "busy" }) });
    try {
      await h.supervisor.start(settingsWith("ask"));
      assert.equal(h.supervisor.snapshot().ownership, "guest");
      assert.equal(h.asked.length, 1, "the user is asked once");
      assert.equal(h.stops(), 0);
      assert.equal(h.children.length, 0);
    } finally {
      await h.cleanup();
    }
  });

  it("no in the startup question never reaches the check", async () => {
    const h = harness([NATIVE], { askTakeover: async () => ({ approve: false }) });
    try {
      await h.supervisor.start(settingsWith("ask"));
      assert.equal(h.checked.length, 0);
      assert.equal(h.supervisor.snapshot().ownership, "guest");
    } finally {
      await h.cleanup();
    }
  });

  it("a declined question about an unverifiable server attaches without a refusal note", async () => {
    const h = harness([NATIVE], { guard: async () => ({ ok: false, reason: "declined" }) });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      const snap = h.supervisor.snapshot();
      assert.equal(snap.ownership, "guest");
      assert.equal(snap.note, null);
    } finally {
      await h.cleanup();
    }
  });

  it("a check that throws counts as a refusal", async () => {
    const h = harness([NATIVE], { guard: async () => { throw new Error("boom"); } });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.supervisor.snapshot().ownership, "guest");
      assert.equal(h.stops(), 0);
    } finally {
      await h.cleanup();
    }
  });

  it("when the refused server went away during the check, the bundled server starts instead", async () => {
    const h = harness([NATIVE, ABSENT], { guard: async () => ({ ok: false, reason: "unknown" }) });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.children.length, 1);
      assert.equal(h.stops(), 0);
    } finally {
      await h.cleanup();
    }
  });

  it("the notice for a kept server goes out once, after the app attached, without holding the attach", async () => {
    const order: string[] = [];
    const h = harness([NATIVE], {
      guard: async () => ({ ok: false, reason: "busy", notice: () => { order.push(`notice:${h.supervisor.snapshot().state}`); return new Promise(() => {}); } } as Verdict),
    });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.deepEqual(order, ["notice:running"], "the user is told after the server is attached, not before");
      assert.equal(h.supervisor.snapshot().ownership, "guest");
    } finally {
      await h.cleanup();
    }
  });

  it("no notice says the server was kept when the looking-again found it gone and the bundled server started", async () => {
    let told = 0;
    const h = harness([NATIVE, ABSENT], { guard: async () => ({ ok: false, reason: "unknown", notice: async () => { told += 1; } } as Verdict) });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.children.length, 1);
      assert.equal(told, 0);
    } finally {
      await h.cleanup();
    }
  });

  it("a declined question has no notice to send and a failing notice is only logged", async () => {
    const declined = harness([NATIVE], { guard: async () => ({ ok: false, reason: "declined" }) });
    const failing = harness([NATIVE], { guard: async () => ({ ok: false, reason: "busy", notice: () => { throw new Error("no window"); } } as Verdict) });
    try {
      await declined.supervisor.start(settingsWith("takeover"));
      assert.equal(declined.supervisor.snapshot().ownership, "guest");
      await failing.supervisor.start(settingsWith("takeover"));
      assert.equal(failing.supervisor.snapshot().ownership, "guest");
      assert.ok(failing.logs.some((line) => line.includes("notice failed") && line.includes("no window")));
    } finally {
      await declined.cleanup();
      await failing.cleanup();
    }
  });

  it("when looking again fails, the server that was just seen is kept (attached with the note), not left as an error", async () => {
    let told = 0;
    const BROKEN = { code: 1, stdout: "", stderr: "status timed out" };
    const h = harness([NATIVE, BROKEN], { guard: async () => ({ ok: false, reason: "busy", notice: async () => { told += 1; } } as Verdict) });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      const snap = h.supervisor.snapshot();
      assert.equal(snap.state, "running");
      assert.equal(snap.ownership, "guest");
      assert.equal(snap.guest.pid, 4242);
      assert.ok(snap.note?.includes("busy"));
      assert.equal(h.stops(), 0);
      assert.equal(h.children.length, 0);
      assert.equal(told, 1);
    } finally {
      await h.cleanup();
    }
  });

  it("a server that is still there but no longer replaceable on the second look is attached as it is (no stop)", async () => {
    const LAN_SERVICE = statusRun({ liveness: "live", stoppable: true, serviceOwnership: "unknown", runtime: { pid: 4242, url: "http://127.0.0.1:1", bootId: "native", startedAt: 1, launcher: "foreground", root: "/elsewhere", app: "imggen2" } }, 0);
    const h = harness([NATIVE, LAN_SERVICE], { guard: async () => ({ ok: false, reason: "busy" }) });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.supervisor.snapshot().ownership, "guest");
      assert.equal(h.stops(), 0);
    } finally {
      await h.cleanup();
    }
  });

  it("a stop while the check runs retires that startup: nothing is stopped or spawned later", async () => {
    let release!: (verdict: Verdict) => void;
    const h = harness([NATIVE, NATIVE, STOPPED], { guard: () => new Promise<Verdict>((resolve) => { release = resolve; }) });
    try {
      const pending = h.supervisor.start(settingsWith("takeover"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      await h.supervisor.stop();
      release({ ok: true });
      await pending;
      assert.equal(h.stops(), 0);
      assert.equal(h.children.length, 0);
      assert.equal(h.supervisor.snapshot().state, "stopped");
    } finally {
      await h.cleanup();
    }
  });

  it("without a guard the supervisor keeps its old behaviour", async () => {
    const h = harness([NATIVE, NATIVE, STOPPED], { guard: null });
    try {
      await h.supervisor.start(settingsWith("takeover"));
      assert.equal(h.stops(), 1);
    } finally {
      await h.cleanup();
    }
  });

  it("the desktop entry point builds the guard (plain fetch, startup notice, unattended at login) and gives it to the supervisor", () => {
    // Same style as desktop-use-bundled-guard.test.ts, but tolerant of formatting: whitespace is collapsed and only the call's own
    // block is looked at. What the injection does at runtime is covered by the supervisor tests above.
    const main = readFileSync(join(import.meta.dirname, "..", "desktop/main.mjs"), "utf8").replace(/\s+/g, " ");
    const guardBlock = main.slice(main.indexOf("createStartupTakeoverGuard("));
    assert.ok(main.includes("createStartupTakeoverGuard("), "the guard is built in createRuntime");
    const guardArgs = guardBlock.slice(0, guardBlock.indexOf("new ServerSupervisor("));
    assert.match(guardArgs, /fetchImpl: fetch\b/, "the other server gets no phone token");
    assert.match(guardArgs, /startup: true/);
    assert.match(guardArgs, /unattended: origin === "login"/);
    const supervisorArgs = main.slice(main.indexOf("new ServerSupervisor("), main.indexOf("windows = new WindowManager("));
    assert.match(supervisorArgs, /\btakeoverGuard\b/);
  });
});
