import assert from "node:assert/strict";
import type { JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";

/**
 * Waiting for the "changed" question (P5b S12) by what it publishes, not by turns of the event loop or a sleep. The question ends by
 * replacing the marks in the store, so that replacement is the signal. The limit is only there so a question that never comes back
 * ends the test with a message (node:test has no time limit of its own); the fixture replaces the global timers, so it is an
 * AbortSignal, which does not use them.
 */
const ANSWER_LIMIT_MS = 10_000;

/** Settles when the marks object in the store is replaced, which is how the question publishes its answer. */
export function nextMarks(f: JobTrackingUiFixture): Promise<void> {
  const store = f.runtime.useDirtyPreviewStore;
  const before = store.getState().marks;
  return new Promise((resolve, reject) => {
    const limit = AbortSignal.timeout(ANSWER_LIMIT_MS);
    const onLimit = () => { stop(); reject(new Error("the question was not answered")); };
    const stop = store.subscribe((state) => {
      if (state.marks === before) return;
      stop();
      limit.removeEventListener("abort", onLimit);
      resolve();
    });
    limit.addEventListener("abort", onLimit, { once: true });
  });
}

/**
 * Fires the pending idle timer the way the clock would. The timer's callback does not hand back the question it starts, so a caller
 * that knows the question will be asked (`answered`) waits for its answer. One that is dropped (not the node screen, a run under way,
 * a session still loading, nothing changed) is decided before the app's first await, so there is nothing more to wait for.
 */
export async function fireIdleTimer(f: JobTrackingUiFixture, { answered }: { answered: boolean }): Promise<void> {
  const [timer] = [...f.timers].filter(([, entry]) => entry.delay === f.runtime.PREVIEW_IDLE_MS);
  assert.ok(timer, "a question is scheduled");
  const answer = answered ? nextMarks(f) : null;
  await f.track(f.runTimer(timer[0]));
  await answer;
}
