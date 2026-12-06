import { realpathSync } from "node:fs";
import { APP_ID } from "../../lib/appIdentity.js";

/**
 * What the desktop does at startup with whatever HeiTuz server is already there.
 * Pure: the inputs are the bundled CLI's imggen2-status/1 answer and the settings.
 * Only a proven absence with no login service about to start a server leads to
 * a spawn; anything uncertain blocks instead of starting a second server.
 */
export const EXISTING_SERVER_CHOICES = ["ask", "attach", "takeover"];

/**
 * What the user can do about each blocked start: a key of `startupHints` in desktop/lib/locales (one line, shown under the
 * reason). The reason stays the English diagnosis that goes to the log.
 */
export const BLOCKED_HINTS = Object.freeze({ cli: "cli", identify: "identify", foreign: "foreign", service: "service", serviceWait: "serviceWait" });

function same(a, b, realpath) {
  try {
    return realpath(a) === realpath(b);
  } catch {
    return false;
  }
}

/** A runtime is ours when the desktop launched it from this same app bundle. */
export function classifyRuntime(runtime, bundledRoot, realpath = realpathSync) {
  if (!runtime || runtime.launcher !== "desktop" || !runtime.root) return "native";
  return same(runtime.root, bundledRoot, realpath) ? "bundled" : "native";
}

/** Why a native runtime cannot be taken over, or null when it can. */
export function takeoverBlocker(status) {
  if (!status.stoppable) return "it was found by port scan without server.json, so it cannot be stopped safely";
  if (status.serviceOwnership === "unknown") return "cannot tell whether a login service manages it";
  return null;
}

/** @param parsed the parseStatus() result: {ok:true, status} or {ok:false, reason} */
export function decideStartup({ parsed, bundledRoot, existingServer = "ask", origin = "user", realpath = realpathSync }) {
  if (!parsed?.ok) return { action: "blocked", reason: parsed?.reason ?? "the bundled CLI could not report the runtime", hint: BLOCKED_HINTS.cli };
  const status = parsed.status;
  if (status.liveness === "unknown") return { action: "blocked", reason: `a HeiTuz server may be running but cannot be identified: ${status.reason ?? "unknown"}`, hint: BLOCKED_HINTS.identify };
  if (status.liveness === "absent-proven") return decideAbsent(status);
  // Never attach to, or take over, a server that does not announce itself as HeiTuz.
  if (status.runtime?.app !== APP_ID) return { action: "blocked", reason: "a server answered that does not identify itself as HeiTuz; it is never attached to or taken over", hint: BLOCKED_HINTS.foreign };
  const kind = classifyRuntime(status.runtime, bundledRoot, realpath);
  if (kind === "bundled") return { action: "attach-bundled" };
  const blocker = takeoverBlocker(status);
  if (blocker) return { action: "attach-guest", reason: `takeover unavailable: ${blocker}` };
  if (existingServer === "attach") return { action: "attach-guest" };
  if (existingServer === "takeover") return { action: "takeover" };
  return origin === "login" ? { action: "attach-guest" } : { action: "ask" };
}

/** Nothing answers. Wait only for a login service that serves this same config dir. */
function decideAbsent({ manager, serviceSharesConfig }) {
  if (manager?.state === "unknown") return { action: "blocked", reason: `cannot tell whether a login service is about to start a server: ${manager.reason ?? ""}`.trim(), hint: BLOCKED_HINTS.service };
  if (manager?.state === "bound" && manager.active && serviceSharesConfig !== false) return { action: "wait-service" };
  return { action: "start" };
}
