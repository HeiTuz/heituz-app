import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The status polls (Grok, login, keys). Every component that showed one used to start its own timer, so a page with
 * three of them asked the server the same question three times at the same moment, forever, and a server that answered 503 was
 * asked again at the same pace. The poller is one read for all subscribers that never overlaps and backs off after failures. The
 * timers are the test's own queue (nothing waits), and each read is a promise the test settles.
 */

interface Handle { run: () => void; ms: number; cleared: boolean }
interface Read { resolve(value: unknown): void; reject(error: Error): void }
interface Harness {
  reads: Read[];
  timers: Handle[];
  poller: {
    subscribe(listener: () => void): () => void;
    getSnapshot(): { data: unknown; error: Error | null };
    refresh(): Promise<void>;
  };
}
interface Module {
  backoffDelay(base: number, failures: number, cap?: number): number;
  harness(options?: { after?: (data: unknown) => number | null; onError?: boolean }): Harness;
}

const load = (): Promise<Module> => loadUiModule<Module>(`
  import { backoffDelay, createSharedPoller } from "./ui/src/lib/sharedPoller.ts";
  export { backoffDelay };
  export function harness(options = {}) {
    const reads = [];
    const timers = [];
    const poller = createSharedPoller({
      read: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }),
      after: options.after ?? (() => 10_000),
      retryBase: 10_000,
      ...(options.onError ? { onError: () => "offline" } : {}),
      timers: { set: (run, ms) => { const handle = { run, ms, cleared: false }; timers.push(handle); return handle; }, clear: (handle) => { handle.cleared = true; } },
    });
    return { reads, timers, poller };
  }
`);

/** Lets the settled promises run their continuations; it waits for no time. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const live = (h: Harness) => h.timers.filter((timer) => !timer.cleared);

test("components that show the same status share one read", async () => {
  const { harness } = await load();
  const h = harness();
  const off = [h.poller.subscribe(() => {}), h.poller.subscribe(() => {}), h.poller.subscribe(() => {})];
  assert.equal(h.reads.length, 1, "three subscribers at the same moment make one request");
  h.reads[0]!.resolve({ status: "ready" });
  await settle();
  assert.deepEqual(h.poller.getSnapshot(), { data: { status: "ready" }, error: null });
  assert.equal(live(h).length, 1);
  assert.equal(live(h)[0]!.ms, 10_000);
  live(h)[0]!.run();
  assert.equal(h.reads.length, 2, "the next tick is again one request for all three");
  off.forEach((stop) => stop());
});

test("a refresh during a read does not start a second read, and a changed answer is read once more after it", async () => {
  const { harness } = await load();
  const h = harness();
  h.poller.subscribe(() => {});
  const first = h.poller.refresh();
  const second = h.poller.refresh();
  assert.equal(h.reads.length, 1, "no read runs beside the one in progress");
  h.reads[0]!.resolve("old");
  await settle();
  assert.equal(h.reads.length, 2, "the refresh that arrived meanwhile gets its own read, not the stale one");
  h.reads[1]!.resolve("new");
  await Promise.all([first, second]);
  assert.equal(h.poller.getSnapshot().data, "new");
  assert.equal(h.reads.length, 2);
});

test("each failure in a row waits longer, up to a cap, and one good read starts over", async () => {
  const { harness, backoffDelay } = await load();
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((failures) => backoffDelay(10_000, failures)), [10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000]);
  const h = harness();
  h.poller.subscribe(() => {});
  const waits: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    h.reads[i]!.reject(new Error("503"));
    await settle();
    const next = live(h).at(-1)!;
    waits.push(next.ms);
    next.run();
  }
  assert.deepEqual(waits, [10_000, 20_000, 30_000, 30_000, 30_000]);
  h.reads[5]!.resolve("ok");
  await settle();
  assert.equal(live(h).at(-1)!.ms, 10_000, "a good read goes back to the normal pace");
  assert.equal(h.poller.getSnapshot().error, null);
});

test("a failed read keeps the last answer unless the status says what a failure means", async () => {
  const { harness } = await load();
  const keeps = harness();
  keeps.poller.subscribe(() => {});
  keeps.reads[0]!.resolve("good");
  await settle();
  keeps.timers.at(-1)!.run();
  keeps.reads[1]!.reject(new Error("503"));
  await settle();
  assert.equal(keeps.poller.getSnapshot().data, "good");
  assert.equal(keeps.poller.getSnapshot().error?.message, "503");
  const names = harness({ onError: true });
  names.poller.subscribe(() => {});
  names.reads[0]!.reject(new Error("503"));
  await settle();
  assert.equal(names.poller.getSnapshot().data, "offline");
});

test("the poller stops when nobody is subscribed, and when the answer says there is nothing to wait for", async () => {
  const { harness } = await load();
  const h = harness();
  const stop = h.poller.subscribe(() => {});
  h.reads[0]!.resolve("x");
  await settle();
  assert.equal(live(h).length, 1);
  stop();
  assert.equal(live(h).length, 0, "the pending tick is cancelled with the last subscriber");
  h.poller.subscribe(() => {});
  assert.equal(h.reads.length, 2, "coming back reads again");
  const done = harness({ after: () => null });
  done.poller.subscribe(() => {});
  done.reads[0]!.resolve({ status: "ready" });
  await settle();
  assert.equal(live(done).length, 0, "a ready status is not polled");
});

test("a window that gets focus or the network back reads at once after a failure, and costs nothing while the status is good", async () => {
  const { harness } = await load();
  const events = new EventTarget();
  Object.assign(globalThis, { window: events });
  try {
    const h = harness();
    const stop = h.poller.subscribe(() => {});
    h.reads[0]!.resolve("ok");
    await settle();
    events.dispatchEvent(new Event("focus"));
    events.dispatchEvent(new Event("online"));
    assert.equal(h.reads.length, 1, "a healthy status is not read again because the window got focus");
    live(h)[0]!.run();
    h.reads[1]!.reject(new Error("503"));
    await settle();
    assert.equal(live(h).at(-1)!.ms, 10_000);
    events.dispatchEvent(new Event("focus"));
    assert.equal(h.reads.length, 3, "after a failure, focus does not wait for the backoff");
    assert.equal(h.timers.at(-1)!.cleared, true, "the read in progress replaces the pending tick");
    h.reads[2]!.reject(new Error("503"));
    await settle();
    events.dispatchEvent(new Event("online"));
    assert.equal(h.reads.length, 4, "the network coming back does too");
    h.reads[3]!.resolve("ok");
    await settle();
    stop();
    events.dispatchEvent(new Event("focus"));
    assert.equal(h.reads.length, 4, "nobody is listening once the last subscriber is gone");
  } finally { delete (globalThis as { window?: unknown }).window; }
});
