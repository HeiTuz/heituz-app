/**
 * Stopping the server the desktop started while a generation runs leaves that result unconfirmed: the attempt ends up
 * `unknown`, no image arrives, and the account's usage may already be spent. Every path that stops that server asks here
 * first — quitting (Cmd+Q, the tray, closing the last window), installing an update, and restarting it (the menu, the tray,
 * the settings page, a settings change, the phone switch).
 */

const POLL_MS = 2_000;

/**
 * Whether a generation is running (`jobs`, with the request ids it carries), or cannot be ruled out (`unknown`).
 * A failed or refused read counts as unknown, never as idle.
 */
export async function serverBusy({ url, fetchImpl, timeoutMs = 2_000 }) {
  if (!url) return { busy: false, unknown: false, jobs: 0, ids: [] };
  try {
    const res = await fetchImpl(`${url}/api/inflight`, { signal: AbortSignal.timeout(timeoutMs) });
    // `authRequired`: the server wants a token this caller does not have (a LAN-mode server the desktop did not start).
    if (!res.ok) return { busy: true, unknown: true, jobs: 0, ids: [], ...(res.status === 401 || res.status === 403 ? { authRequired: true } : {}) };
    const body = await res.json();
    const list = Array.isArray(body?.jobs) ? body.jobs : [];
    const ids = list.map((job) => job?.requestId).filter((id) => typeof id === "string");
    return { busy: list.length > 0, unknown: false, jobs: list.length, ids };
  } catch {
    return { busy: true, unknown: true, jobs: 0, ids: [] };
  }
}

/** Waiting means: until none of the jobs seen when asking is left (jobs started afterwards do not hold the stop). */
function waitIsOver(asked, now) {
  if (now.unknown) return false;
  if (asked.ids.length === asked.jobs) return !now.ids.some((id) => asked.ids.includes(id));
  return now.jobs === 0;
}

/**
 * `confirmStop(kind)` resolves true when the stop may go ahead and false when it is cancelled. `ask({ kind, busy })`
 * answers "wait", "now" or "cancel"; it is only asked while the desktop's own server has, or may have, a generation.
 * One question is open at a time: a repeated request while it is open joins it, and a repeated request while waiting
 * asks again so "now" or "cancel" can end the wait.
 */
export function createBusyGuard({ getStatus, fetchImpl, ask, pollMs = POLL_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), logger = console, onWaitChange = null }) {
  let flow = null;
  /** Tells the desktop when a wait starts (its kind) and ends (null); a failing listener never blocks the stop. */
  const announce = (kind) => {
    try {
      onWaitChange?.(kind);
    } catch (error) {
      logger.error(`[desktop] wait listener failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const finish = (f, ok) => {
    if (f.done) return;
    f.done = true;
    if (flow === f) flow = null;
    if (f.waiting) announce(null);
    f.resolve(ok);
  };

  async function waitFor(f) {
    while (!f.done) {
      await sleep(pollMs);
      if (f.done) return;
      const status = getStatus();
      if (status?.state !== "running") return finish(f, true);
      if (waitIsOver(f.busy, await serverBusy({ url: status.url, fetchImpl }))) return finish(f, true);
    }
  }

  async function decide(f, kind) {
    f.asking = true;
    let answer = "cancel";
    try {
      answer = await ask({ kind, busy: f.busy });
    } catch (error) {
      logger.error(`[desktop] busy question failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    f.asking = false;
    if (f.done) return;
    if (answer === "now") return finish(f, true);
    if (answer !== "wait" || f.busy.unknown) return finish(f, false);
    if (!f.waiting) {
      f.waiting = true;
      announce(kind);
      void waitFor(f);
    }
  }

  async function confirmStop(kind) {
    if (flow) {
      if (!flow.asking) void decide(flow, kind);
      return flow.promise;
    }
    const status = getStatus();
    if (status?.state !== "running" || status.ownership !== "bundled") return true;
    const busy = await serverBusy({ url: status.url, fetchImpl });
    if (flow) return flow.promise;
    if (!busy.busy) return true;
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    flow = { promise, resolve, busy, asking: false, waiting: false, done: false };
    void decide(flow, kind);
    return promise;
  }

  /** Ends a wait as a cancelled stop (the tray's "cancel wait"); false when nothing is being waited for. */
  function cancelWait() {
    if (!flow?.waiting) return false;
    finish(flow, false);
    return true;
  }

  return { confirmStop, cancelWait, get waiting() { return Boolean(flow?.waiting); } };
}

/** The native question for `ask`: its options and which answer each button means. */
export function busyStopDialog(text, { kind, busy }) {
  const words = text[kind] ?? text.quit;
  const detail = busy.unknown ? text.detailUnknown : text.detailRunning.replace("{count}", String(busy.jobs));
  if (busy.unknown) {
    return {
      answers: ["now", "cancel"],
      options: { type: "warning", buttons: [words.now, text.cancel], defaultId: 1, cancelId: 1, message: words.message, detail },
    };
  }
  return {
    answers: ["wait", "now", "cancel"],
    options: { type: "warning", buttons: [words.wait, words.now, text.cancel], defaultId: 0, cancelId: 2, message: words.message, detail },
  };
}
