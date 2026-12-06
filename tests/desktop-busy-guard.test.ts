import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { busyStopDialog, createBusyGuard, serverBusy } from "../desktop/lib/busy-guard.mjs";
import { BUSY_LOCALES, busyText } from "../desktop/lib/busy-text.mjs";
import { waitLabel, waitMenuItems } from "../desktop/lib/tray-wait.mjs";

type Answer = "wait" | "now" | "cancel";
type Busy = { busy: boolean; unknown: boolean; jobs: number; ids: string[] };

/** A guard over a fake desktop server whose in-flight list the test sets, with a sleep the test releases by hand. */
function fixture({ jobs = [] as unknown[], state = "running", ownership = "bundled", answers = [] as Answer[], fail = false } = {}) {
  const server = { jobs, state, ownership, fail, reads: 0 };
  const asked: Array<{ kind: string; busy: Busy }> = [];
  const pending: Array<() => void> = [];
  const replies = [...answers];
  const guard = createBusyGuard({
    getStatus: () => ({ state: server.state, ownership: server.ownership, url: "http://127.0.0.1:1" }),
    fetchImpl: (async () => {
      server.reads += 1;
      if (server.fail) throw new Error("socket hang up");
      return { ok: true, json: async () => ({ jobs: server.jobs }) };
    }) as never,
    ask: async (request: { kind: string; busy: Busy }) => { asked.push(request); return replies.shift() ?? "cancel"; },
    sleep: () => new Promise<void>((resolve) => { pending.push(resolve); }),
    logger: { error: () => {} } as never,
  });
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  /** One poll of the wait loop: release the sleep it is in and let the read that follows settle. */
  const poll = async () => { await tick(); pending.shift()?.(); await tick(); };
  const settled = (promise: Promise<boolean>) => {
    const box: { value?: boolean } = {};
    void promise.then((value) => { box.value = value; });
    return box;
  };
  return { guard, server, asked, poll, tick, settled };
}

describe("busy guard before stopping the desktop's server", () => {
  it("lets the stop go ahead without a question when nothing is generating", async () => {
    const f = fixture();
    assert.equal(await f.guard.confirmStop("quit"), true);
    assert.equal(f.asked.length, 0);
  });

  it("does not even read a server it does not own or that is not running", async () => {
    for (const status of [{ ownership: "guest" }, { state: "stopped" }, { state: "starting" }]) {
      const f = fixture({ jobs: [{ requestId: "r1" }], ...status });
      assert.equal(await f.guard.confirmStop("restart"), true);
      assert.deepEqual([f.server.reads, f.asked.length], [0, 0]);
    }
  });

  it("asks with the kind and the running jobs, and follows now and cancel", async () => {
    const now = fixture({ jobs: [{ requestId: "r1" }, { requestId: "r2" }], answers: ["now"] });
    assert.equal(await now.guard.confirmStop("update"), true);
    assert.deepEqual(now.asked, [{ kind: "update", busy: { busy: true, unknown: false, jobs: 2, ids: ["r1", "r2"] } }]);
    const cancel = fixture({ jobs: [{ requestId: "r1" }], answers: ["cancel"] });
    assert.equal(await cancel.guard.confirmStop("quit"), false);
  });

  it("waits until the jobs it asked about end, without waiting for jobs started afterwards", async () => {
    const f = fixture({ jobs: [{ requestId: "r1" }], answers: ["wait"] });
    const result = f.settled(f.guard.confirmStop("quit"));
    await f.tick();
    assert.equal(f.guard.waiting, true);
    await f.poll();
    assert.equal(result.value, undefined, "r1 still runs");
    f.server.jobs = [{ requestId: "r1" }, { requestId: "r9" }];
    await f.poll();
    assert.equal(result.value, undefined);
    f.server.jobs = [{ requestId: "r9" }];
    await f.poll();
    assert.equal(result.value, true, "r1 ended; r9 began after the question and does not hold the quit");
    assert.equal(f.guard.waiting, false);
  });

  it("keeps waiting through a failed read and goes ahead when the server stops on its own", async () => {
    const f = fixture({ jobs: [{ requestId: "r1" }], answers: ["wait"] });
    const result = f.settled(f.guard.confirmStop("restart"));
    await f.tick();
    f.server.fail = true;
    await f.poll();
    assert.equal(result.value, undefined, "an unreadable list is not an empty one");
    f.server.state = "stopped";
    await f.poll();
    assert.equal(result.value, true);
  });

  it("offers no wait when it cannot tell, and treats a wait answer there as a cancel", async () => {
    const f = fixture({ fail: true, answers: ["wait"] });
    assert.equal(await f.guard.confirmStop("quit"), false);
    assert.deepEqual(f.asked[0].busy, { busy: true, unknown: true, jobs: 0, ids: [] });
  });

  it("joins a repeated request while the question is open instead of asking twice", async () => {
    let questions = 0;
    let reply: (answer: Answer) => void = () => {};
    const guard = createBusyGuard({
      getStatus: () => ({ state: "running", ownership: "bundled", url: "http://127.0.0.1:1" }),
      fetchImpl: (async () => ({ ok: true, json: async () => ({ jobs: [{ requestId: "r1" }] }) })) as never,
      ask: () => { questions += 1; return new Promise<Answer>((resolve) => { reply = resolve; }); },
    });
    const first = guard.confirmStop("quit");
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const second = guard.confirmStop("quit");
    reply("now");
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.equal(questions, 1);
  });

  it("asks again when a stop is requested during a wait, so now or cancel can end it", async () => {
    const now = fixture({ jobs: [{ requestId: "r1" }], answers: ["wait", "now"] });
    const waiting = now.settled(now.guard.confirmStop("quit"));
    await now.tick();
    const again = await now.guard.confirmStop("quit");
    assert.deepEqual([again, waiting.value, now.asked.length], [true, true, 2]);

    const cancel = fixture({ jobs: [{ requestId: "r1" }], answers: ["wait", "cancel"] });
    const first = cancel.guard.confirmStop("quit");
    await cancel.tick();
    assert.equal(await cancel.guard.confirmStop("quit"), false);
    assert.equal(await first, false);
    assert.equal(cancel.guard.waiting, false);
  });

  it("counts a failing question as a cancel", async () => {
    const f = fixture({ jobs: [{ requestId: "r1" }] });
    const guard = createBusyGuard({
      getStatus: () => ({ state: "running", ownership: "bundled", url: "http://127.0.0.1:1" }),
      fetchImpl: (async () => ({ ok: true, json: async () => ({ jobs: [{ requestId: "r1" }] }) })) as never,
      ask: async () => { throw new Error("no window"); },
      logger: { error: () => {} } as never,
    });
    assert.equal(await guard.confirmStop("quit"), false);
    assert.equal(f.asked.length, 0);
  });

  it("reads request ids from the in-flight list and treats a refusal as unknown", async () => {
    const list = { ok: true, json: async () => ({ jobs: [{ requestId: "a" }, { kind: "video" }] }) };
    assert.deepEqual(await serverBusy({ url: "http://x", fetchImpl: (async () => list) as never }), { busy: true, unknown: false, jobs: 2, ids: ["a"] });
    assert.deepEqual(await serverBusy({ url: "http://x", fetchImpl: (async () => ({ ok: false })) as never }), { busy: true, unknown: true, jobs: 0, ids: [] });
    for (const status of [401, 403]) {
      assert.deepEqual(await serverBusy({ url: "http://x", fetchImpl: (async () => ({ ok: false, status })) as never }), { busy: true, unknown: true, jobs: 0, ids: [], authRequired: true }, String(status));
    }
    assert.deepEqual(await serverBusy({ url: "http://x", fetchImpl: (async () => ({ ok: false, status: 503 })) as never }), { busy: true, unknown: true, jobs: 0, ids: [] });
  });

  it("waits for an empty list when some running jobs carry no request id", async () => {
    const f = fixture({ jobs: [{ requestId: "a" }, { kind: "video" }], answers: ["wait"] });
    const result = f.settled(f.guard.confirmStop("quit"));
    await f.tick();
    f.server.jobs = [{ kind: "video" }];
    await f.poll();
    assert.equal(result.value, undefined);
    f.server.jobs = [];
    await f.poll();
    assert.equal(result.value, true);
  });
});

describe("busy question words", () => {
  it("maps the buttons to answers, with wait first when the jobs are known", () => {
    const text = busyText("ko");
    const known = busyStopDialog(text, { kind: "quit", busy: { busy: true, unknown: false, jobs: 2, ids: [] } });
    assert.deepEqual(known.answers, ["wait", "now", "cancel"]);
    assert.deepEqual(known.options.buttons, ["끝날 때까지 기다렸다 종료", "지금 종료", "취소"]);
    assert.deepEqual([known.options.defaultId, known.options.cancelId], [0, 2]);
    assert.match(known.options.detail, /2건/);
    const unknown = busyStopDialog(text, { kind: "update", busy: { busy: true, unknown: true, jobs: 0, ids: [] } });
    assert.deepEqual(unknown.answers, ["now", "cancel"]);
    assert.deepEqual(unknown.options.buttons, ["지금 설치", "취소"]);
    assert.equal(unknown.options.cancelId, 1);
    assert.equal(unknown.options.detail, text.detailUnknown);
  });

  it("has every kind and line in all four locales, picked from the app locale", () => {
    const shape = (value: unknown): unknown => (typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)])) : typeof value);
    const english = shape(busyText("en"));
    for (const locale of BUSY_LOCALES) {
      assert.deepEqual(shape(busyText(locale)), english, locale);
      assert.match(busyText(locale).detailRunning, /\{count\}/, locale);
    }
    assert.equal(busyText("zh-TW").quit.now, "立即結束");
    assert.equal(busyText("zh-CN").quit.now, "立即退出");
    assert.equal(busyText("fr-FR").quit.now, "Quit now");
  });
});

describe("waiting indicator", () => {
  function waitFixture(answers: Answer[]) {
    const changes: Array<string | null> = [];
    const pending: Array<() => void> = [];
    const guard = createBusyGuard({
      getStatus: () => ({ state: "running", ownership: "bundled", url: "http://127.0.0.1:1" }),
      fetchImpl: (async () => ({ ok: true, json: async () => ({ jobs: jobs.list }) })) as never,
      ask: async () => answers.shift() ?? "cancel",
      sleep: () => new Promise<void>((resolve) => { pending.push(resolve); }),
      onWaitChange: (kind: string | null) => { changes.push(kind); },
    });
    const jobs = { list: [{ requestId: "r1" }] as unknown[] };
    const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    return { guard, changes, pending, jobs, tick };
  }

  it("reports the kind when the wait starts and null when the generation ends it", async () => {
    const f = waitFixture(["wait"]);
    const done = f.guard.confirmStop("update");
    await f.tick();
    assert.deepEqual(f.changes, ["update"]);
    f.jobs.list = [];
    f.pending.shift()?.();
    assert.equal(await done, true);
    assert.deepEqual(f.changes, ["update", null]);
  });

  it("ends the wait as a cancelled stop on cancelWait and does nothing when not waiting", async () => {
    const f = waitFixture(["wait"]);
    assert.equal(f.guard.cancelWait(), false);
    const done = f.guard.confirmStop("quit");
    await f.tick();
    assert.equal(f.guard.cancelWait(), true);
    assert.equal(await done, false);
    assert.deepEqual(f.changes, ["quit", null]);
    assert.equal(f.guard.waiting, false);
  });

  it("stays silent when the stop is answered without waiting", async () => {
    const f = waitFixture(["now"]);
    assert.equal(await f.guard.confirmStop("restart"), true);
    assert.deepEqual(f.changes, []);
  });

  it("builds the tray label and cancel item in every locale", () => {
    let cancelled = 0;
    assert.equal(waitLabel("ko", "quit"), "생성이 끝나면 종료합니다");
    assert.equal(waitLabel("en", null), null);
    assert.deepEqual(waitMenuItems("ko", null, () => {}), []);
    for (const locale of BUSY_LOCALES) {
      for (const kind of ["quit", "update", "restart"]) {
        const [status, cancel, separator] = waitMenuItems(locale, kind, () => { cancelled += 1; });
        assert.equal(status.enabled, false);
        assert.equal(status.label, busyText(locale).waiting[kind]);
        assert.equal(cancel.label, busyText(locale).cancelWait);
        assert.equal(separator.type, "separator");
        cancel.click();
      }
    }
    assert.equal(cancelled, 12);
  });
});
