import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createInFlightGuard } from "../ui/src/lib/resultActions/inFlight.ts";

/**
 * An action that spends credits runs once per press (finding on useResultActions: the old animate button was disabled while it ran, and the
 * dictionary's `toVideo` has to keep that). The guard is driven with promises the test settles itself: no timer, no wait.
 */
function deferred() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  return { promise, finish, fail };
}

describe("one run at a time per action", () => {
  it("ignores a second press while the first has not finished, runs again after, and tells who listens when it starts and ends", async () => {
    const seen: string[][] = [];
    const guard = createInFlightGuard<string>((running) => seen.push([...running]));
    const first = deferred();
    let started = 0;
    const one = guard.run("toVideo", () => { started += 1; return first.promise; });
    assert.deepEqual([...guard.running()], ["toVideo"]);
    assert.equal(await guard.run("toVideo", async () => { started += 1; }), false, "the second press is refused");
    assert.equal(started, 1, "the refused task never started");
    first.finish();
    assert.equal(await one, true);
    assert.deepEqual([...guard.running()], []);
    assert.equal(await guard.run("toVideo", async () => { started += 1; }), true, "free again once it has finished");
    assert.equal(started, 2);
    assert.deepEqual(seen, [["toVideo"], [], ["toVideo"], []]);
  });

  it("is per action: another action runs while one is running", async () => {
    const guard = createInFlightGuard<string>();
    const first = deferred();
    const one = guard.run("toVideo", () => first.promise);
    assert.equal(await guard.run("split", async () => undefined), true);
    assert.deepEqual([...guard.running()], ["toVideo"]);
    first.finish();
    await one;
  });

  it("frees the action when the task fails, and passes the error on", async () => {
    const guard = createInFlightGuard<string>();
    const first = deferred();
    const failed = guard.run("toVideo", () => first.promise);
    first.fail(new Error("provider refused"));
    await assert.rejects(failed, /provider refused/);
    assert.deepEqual([...guard.running()], []);
    assert.equal(await guard.run("toVideo", async () => undefined), true, "a failed run does not lock the action");
  });

  it("hands out a new set on every change, so it can be held in React state", async () => {
    const guard = createInFlightGuard<string>();
    const first = deferred();
    const one = guard.run("toVideo", () => first.promise);
    const before = guard.running();
    first.finish();
    await one;
    assert.notEqual(guard.running(), before);
    assert.deepEqual([...before], ["toVideo"], "a set already handed out does not change under its holder");
  });

  it("is what the hook runs every action through, and the hook shows it as busy", () => {
    const hook = readFileSync(new URL("../ui/src/hooks/useResultActions.ts", import.meta.url), "utf8");
    assert.match(hook, /createInFlightGuard/);
    assert.match(hook, /guard\.current\?\.run\(id, \(\) => runResultAction\(/, "run goes through the guard");
    assert.match(hook, /busy: busyIds\.has\(def\.id\)/, "a surface can tell which action is running");
  });
});
