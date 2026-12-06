import { compareVersions } from "./update-receipt.mjs";
import { menuText, fillText } from "./menu-text.mjs";

export const UPDATE_PHASES = ["unsupported", "idle", "checking", "current", "available", "downloading", "downloaded", "installing", "error"];
const STICKY_PHASES = ["downloading", "downloaded", "installing"];

export function initialUpdateState({ active, currentVersion }) {
  return {
    active, currentVersion, phase: active ? "idle" : "unsupported",
    availableVersion: null, progress: null, error: null, updatedTo: null, checkedAt: null,
  };
}

export function reduceUpdateState(state, event) {
  if (STICKY_PHASES.includes(state.phase) && ["checking", "not-available", "available"].includes(event.type)) {
    if (event.type !== "available" || compareVersions(event.version, state.availableVersion) <= 0) return state;
  }
  if (!state.active && !["updated", "notice-claimed"].includes(event.type)) return state;
  switch (event.type) {
    case "checking": return { ...state, phase: "checking", error: null };
    case "not-available": return { ...state, phase: "current", checkedAt: event.at, availableVersion: null, progress: null, error: null };
    case "available": return { ...state, phase: "available", availableVersion: event.version, progress: null, error: null };
    case "progress": return { ...state, phase: "downloading", progress: Math.round(Math.min(100, Math.max(0, Number(event.percent) || 0))), error: null };
    case "downloaded": return { ...state, phase: "downloaded", availableVersion: event.version, progress: 100, error: null };
    case "installing": return { ...state, phase: "installing", error: null };
    case "install-cancelled": return { ...state, phase: "downloaded" };
    case "error": return { ...state, phase: "error", error: event.message };
    case "updated": return { ...state, updatedTo: event.version };
    case "notice-claimed": return { ...state, updatedTo: null };
    default: return state;
  }
}

export function updatePending(state) {
  return ["available", "downloading", "downloaded"].includes(state.phase);
}

export function trayUpdateItem(state, locale = "en") {
  const t = menuText(locale).update;
  const fill = (key) => fillText(t[key], { version: state.availableVersion, progress: state.progress ?? 0 });
  const item = (label, action = null) => ({ label, enabled: action !== null, action });
  switch (state.phase) {
    case "unsupported": return null;
    case "checking": return item(t.checking);
    case "current": return item(fillText(t.current, { version: state.currentVersion }), "check");
    case "available": return item(fill("download"), "download");
    case "downloading": return item(fill("downloading"));
    case "downloaded": return item(fill("install"), "install");
    case "installing": return item(fill("installing"));
    case "error": if (state.availableVersion) return item(fill("retry"), "download"); break;
  }
  return item(t.check, "check");
}

export function tooltipSuffix(state, locale = "en") {
  const t = menuText(locale).update;
  if (state.phase === "downloaded") return fillText(t.tipReady, { version: state.availableVersion });
  if (["available", "downloading"].includes(state.phase)) return fillText(t.tipAvailable, { version: state.availableVersion });
  return "";
}
