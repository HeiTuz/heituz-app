/**
 * "Use Bundled Server" (the tray, the settings window, Settings > Desktop app in the app window) stops a server another program
 * started and starts the app's own. Stopping it during a generation leaves that result unconfirmed on a server the desktop does
 * not own, so the switch is refused while that server reports a running generation, or while that cannot be checked, and it
 * goes ahead only after a native yes. The yes from the app window's own question (served-confirm.mjs) counts as that yes.
 *
 * A guest started in LAN mode answers /api/inflight only with its own token, which the desktop must never have (phone-access.mjs
 * sends the token only to the server it started). That answer is "locked", not "unknown": refusing it would leave no way out of
 * that guest, so the switch goes ahead after a question that says the check was not possible (`unverified`).
 *
 * Pure apart from what it is handed: no electron import.
 */
import { serverBusy } from "./busy-guard.mjs";

/**
 * The rule every "replace a server another program started" path shares: a running generation, or an answer that cannot be
 * read, means the server is not replaced. `refuse(busy)` tells the user why. With `deferNotice` the gate does not tell the
 * user itself but hands the notice back as `notice` (a function that never throws), so a caller that may still change its
 * mind (startup looks again before attaching) tells only once it knows what it ended up doing. The result is
 * `{ refused, notice? }` ("busy" or "unknown"; without `deferNotice` the user was told already) or
 * `{ refused: null, locked }` (true: the server wants its own token, so nothing was seen).
 */
function createBusyGate({ fetchImpl, refuse, busyCheck, logger, deferNotice = false }) {
  return async function gate(url) {
    const busy = await busyCheck({ url, fetchImpl });
    if (!busy.busy) return { refused: null, locked: false };
    if (busy.unknown && busy.authRequired === true) return { refused: null, locked: true };
    const tell = async () => {
      try {
        await refuse(busy);
      } catch (error) {
        logger.error(`[desktop] takeover refusal notice failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    const refused = busy.unknown ? "unknown" : "busy";
    if (deferNotice) return { refused, locked: false, notice: tell };
    await tell();
    return { refused, locked: false };
  };
}

/**
 * `getStatus()` is the supervisor snapshot, `switchServer()` runs the takeover, `fetchImpl` reads the guest server,
 * `confirm()` asks the native question (true = go ahead), `refuse(busy)` tells the user why nothing happened.
 * @param {{ getStatus: () => any, switchServer: () => Promise<unknown>, fetchImpl: typeof fetch, confirm: (status: any) => Promise<boolean>,
 *   refuse: (busy: any) => Promise<unknown>, busyCheck?: (args: { url: string, fetchImpl: typeof fetch }) => Promise<any>,
 *   logger?: { error: (line: string) => void } }} options
 */
export function createUseBundledGuard({ getStatus, switchServer, fetchImpl, confirm, refuse, busyCheck = serverBusy, logger = console }) {
  let running = null;

  /** The guest the switch would stop, or null when there is none to switch away from (or it cannot be taken over). */
  const guestOf = (status) => (status?.state === "running" && status.ownership === "guest" && status.guest && !status.guest.takeoverBlocker ? status : null);
  const sameGuest = (a, b) => a.url === b.url && a.guest.pid === b.guest.pid;

  const gate = createBusyGate({ fetchImpl, refuse, busyCheck, logger });
  /** `{ refused }` when the switch must not go ahead (the user was told why), else `{ locked }` (true: no answer, token needed). */
  const check = (status) => gate(status.url);

  async function attempt({ confirmed }) {
    const before = guestOf(getStatus());
    if (!before) return { ok: false, reason: "no-guest" };
    const first = await check(before);
    if (first.refused) return { ok: false, reason: first.refused };
    if (!confirmed) {
      let yes = false;
      try {
        yes = (await confirm(before, { unverified: first.locked })) === true;
      } catch (error) {
        logger.error(`[desktop] use-bundled question failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!yes) return { ok: false, reason: "declined" };
    }
    // The question may have stayed open for a while: the same guest must still be there, and still idle.
    const now = guestOf(getStatus());
    if (!now || !sameGuest(now, before)) return { ok: false, reason: "changed" };
    const second = await check(now);
    if (second.refused) return { ok: false, reason: second.refused };
    await switchServer();
    return { ok: true };
  }

  /**
   * The check the app window runs before its own question, so a running generation is refused before the user is asked:
   * `{ ok: false, reason }` (the user was told) or `{ ok: true, unverified }` for that question. No guest: `{ ok: true }`,
   * and the switch itself answers "no-guest".
   */
  async function precheck() {
    const status = guestOf(getStatus());
    if (!status) return { ok: true, unverified: false };
    const result = await check(status);
    return result.refused ? { ok: false, reason: result.refused } : { ok: true, unverified: result.locked };
  }

  /** `confirmed: true` when the caller already asked the user (the app window's own question). One switch at a time. */
  function useBundledServer({ confirmed = false } = {}) {
    if (running) return running;
    running = attempt({ confirmed: confirmed === true }).finally(() => { running = null; });
    return running;
  }

  return { useBundledServer, precheck };
}

/**
 * The same rule for the two takeovers at startup (settings `existingServer: "takeover"`, and "Use the bundled server" in the startup
 * question): the supervisor asks `allowTakeover(status)` with the imggen2-status/1 answer for the server it is about to stop.
 * Neither path asks "replace it?" here: the setting is the user's standing answer, and the startup question was just answered yes.
 *   - no generation seen: `{ ok: true }`, nothing is asked.
 *   - a generation, or no readable answer: `{ ok: false, reason: "busy" | "unknown", notice }`. `notice()` tells the user the app
 *     kept that server; the supervisor calls it (without waiting) only after it looked again and really attached, because the
 *     server may be gone by then and the app starts its own.
 *   - the server wants its own token (LAN mode), so nothing could be seen: the same question as the tray's, saying so (`unverified`);
 *     a yes goes ahead after one more check (a token wall seen again does not undo that yes), a no, or a question that fails, is
 *     `{ ok: false, reason: "declined" }`. An `unattended` start (the OS started the app at login, possibly hidden in the tray)
 *     asks nothing: nobody is there to answer, and the question would hold the startup, so it is `declined` at once.
 * The caller then attaches to that server instead. Which server is stopped stays pinned by takeover.mjs's identity re-check.
 * @param {{ fetchImpl: typeof fetch, confirm: (status: any, options: { unverified: boolean }) => Promise<boolean>,
 *   refuse: (busy: any) => Promise<unknown>, busyCheck?: (args: { url: string, fetchImpl: typeof fetch }) => Promise<any>,
 *   logger?: { error: (line: string) => void }, unattended?: boolean }} options
 */
export function createStartupTakeoverGuard({ fetchImpl, confirm, refuse, busyCheck = serverBusy, logger = console, unattended = false }) {
  const gate = createBusyGate({ fetchImpl, refuse, busyCheck, logger, deferNotice: true });
  return async function allowTakeover(status) {
    const url = String(status?.runtime?.url ?? "").replace(/\/$/, "");
    if (!url) return { ok: false, reason: "unknown" };
    const first = await gate(url);
    if (first.refused) return { ok: false, reason: first.refused, notice: first.notice };
    if (first.locked) {
      if (unattended) return { ok: false, reason: "declined" };
      let yes = false;
      try {
        yes = (await confirm(status, { unverified: true })) === true;
      } catch (error) {
        logger.error(`[desktop] startup takeover question failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!yes) return { ok: false, reason: "declined" };
      const second = await gate(url);
      if (second.refused) return { ok: false, reason: second.refused, notice: second.notice };
    }
    return { ok: true };
  };
}

/**
 * The native notice for a refused switch: its `dialog.showMessageBox` options. `text` is nativeText(locale).useBundledBusy.
 * `startup` adds the line that says the app attached to that server instead (the startup takeover fell back to it).
 */
export function useBundledBusyDialog(text, busy, { startup = false } = {}) {
  const detail = busy.unknown ? text.unknownDetail : text.detail.replace("{count}", String(busy.jobs));
  return {
    type: "info", buttons: [text.ok], defaultId: 0, cancelId: 0, message: text.message,
    detail: startup ? `${detail}\n\n${text.startupNote}` : detail,
  };
}
