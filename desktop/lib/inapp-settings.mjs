/**
 * Cmd+, and the tray's "Settings" open the app window's bottom Settings, desktop block, not a second native window.
 * The request is remembered for a short while so a window that is still loading (or was just created) picks it up when its
 * page starts (`claim`), and it is also pushed to a page that is already up. With no server running the app window shows the
 * loading page, so the caller falls back to the native settings window, which also handles document-load failures.
 */
import { isLocalServerUrl } from "./window-open.mjs";

export const SETTINGS_REQUEST_CHANNEL = "desktop:settings:open";
export const SETTINGS_REQUEST_TTL_MS = 30_000;
/** How long an app-window restart request stays armed while the busy-guard question is open or a generation is awaited. */
export const RESTART_ARM_TTL_MS = 10 * 60_000;

export function createInAppSettings({ getServerUrl, showMain, showNative = () => undefined, now = Date.now }) {
  let requestedAt = 0;
  let armedAt = 0;
  let returning = false;
  const remember = () => { requestedAt = now(); };
  /** True when the app window takes the request; false means "open the native settings window instead". */
  function open() {
    const url = getServerUrl();
    if (!url) return false;
    const contents = showMain()?.webContents;
    const currentUrl = contents?.getURL() ?? "";
    if (currentUrl.startsWith("file:") && new URL(currentUrl).searchParams.get("reason") === "document-load-failure") return false;
    remember();
    if (contents && isLocalServerUrl(currentUrl, url)) contents.send(SETTINGS_REQUEST_CHANNEL);
    return true;
  }
  /** True once per fresh request; the page calls this when it mounts and when the push arrives. */
  function claim() {
    const fresh = requestedAt > 0 && now() - requestedAt <= SETTINGS_REQUEST_TTL_MS;
    requestedAt = 0;
    return fresh;
  }
  /**
   * The app window asked for something that restarts the server. The restart reloads the window (a new port is a new origin), so
   * once the server is back up the page reopens Settings. Nothing is remembered until a restart really starts: a cancelled
   * question or a call that changed nothing leaves no request behind, and the 30 s window runs from the server coming up.
   */
  function arm() {
    armedAt = now();
  }
  function noteServerState(state) {
    if (state === "starting" && armedAt) {
      returning = now() - armedAt <= RESTART_ARM_TTL_MS;
      armedAt = 0;
    } else if (state === "running" && returning) {
      returning = false;
      remember();
    } else if (state === "error" || state === "stopped") {
      returning = false;
    }
  }
  return {
    open, claim, arm, noteServerState,
    /** The pieces `createActions` hands to the shell, ipc and the server status listener. */
    actions: {
      // Cmd+, / tray: the app window's Settings, desktop block; the native window handles server or document recovery.
      openSettings: () => { if (!open()) showNative(); },
      claimSettingsRequest: claim,
      armSettingsReturn: arm,
      noteServerState,
    },
  };
}
