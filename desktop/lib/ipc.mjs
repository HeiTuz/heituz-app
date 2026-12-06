import { BrowserWindow, app, ipcMain, shell } from "electron";
import { statSync } from "node:fs";
import { isLocalServerUrl } from "./window-open.mjs";
import { RESTART_KEYS, pendingRestartKeys } from "./settings-pending.mjs";
import { settingsText } from "./settings-text.mjs";

const isHttpsUrl = (value) => {
  if (typeof value !== "string") return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
};

// Settings that name a program or a folder the server then runs or writes to: the app window may not set them without a native question.
const PATH_KEYS = ["nodeBinary", "configDir"];
// The LAN switch and its token reach the app window only through the phone channels (the token only after a native yes).
const PHONE_KEYS = ["phoneAccess", "phoneToken"];
// Only the desktop menu changes this: web content must not widen the product boundary.
const MENU_ONLY_KEYS = ["developmentFeatures"];
// What stays callable in the offline preview: reads and the claim of a pending Settings request.
const PREVIEW_READ_CHANNELS = ["desktop:status", "desktop:settings:get", "desktop:info", "desktop:show-settings", "desktop:phone:get", "desktop:settings:text", "desktop:settings:pending", "desktop:settings:claim-open"];

const isBundledPage = (e) => (e.senderFrame?.url ?? "").startsWith("file:");

const without = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));

const openFolder = (dir) => {
  try {
    if (!statSync(dir).isDirectory()) return "not a directory";
  } catch {
    return "folder not found";
  }
  return shell.openPath(dir);
};

/**
 * Only bundled desktop pages (file://) may drive the shell. Channels the served
 * HeiTuz UI legitimately needs (the update status, and the app settings it shows
 * in Settings, desktop) opt in with `allowServed`, which also trusts the local
 * server origin of the app window (scheme, host and port must all match) — never
 * remote pages and never another origin, so a phone's browser, which has no IPC
 * to begin with, could not reach them even if one were pointed at them.
 * That origin is also the page of a server another program started (a guest), so the calls that
 * restart the server or change the phone switch refuse a served sender while a guest runs (`notForGuest`).
 */
function createHandle({ supervisor, actions }) {
  const isTrustedSender = (url, allowServed) => {
    if (url.startsWith("file:")) return true;
    return allowServed && isLocalServerUrl(url, supervisor.url);
  };
  return function handle(channel, fn, { allowServed = false, restarts = false, notForGuest = false } = {}) {
    ipcMain.handle(channel, (e, ...args) => {
      if (!isTrustedSender(e.senderFrame?.url ?? "", allowServed)) {
        throw new Error(`ipc ${channel}: untrusted sender`);
      }
      if (notForGuest && !isBundledPage(e) && supervisor.ownership === "guest") {
        throw new Error(`ipc ${channel}: refused while a server another program started is in use`);
      }
      if (process.env.IMGGEN2_OFFLINE_PREVIEW === "1" && !PREVIEW_READ_CHANNELS.includes(channel)) {
        throw new Error("Offline preview: desktop mutations and external actions disabled.");
      }
      // A restart asked for from the app window reloads that window; it comes back to Settings, desktop (inapp-settings.mjs).
      if (restarts && !isBundledPage(e)) actions.armSettingsReturn();
      return fn(e, ...args);
    });
  };
}

/** What the app window learns of the phone switch: whether a token exists, never the token (it asks `desktop:phone:reveal`, which asks the user). */
const maskedPhone = (state) => ({ ...state, token: null, configured: Boolean(state.token) });

const phoneFor = (e, state) => (isBundledPage(e) ? state : maskedPhone(state));

/** What the app window may read of the settings: no LAN switch and no token (the phone rows get those from the phone channels). */
const settingsFor = (e, settings) => (isBundledPage(e) ? settings : without(settings, PHONE_KEYS));

/** A served page's patch: a path change is applied only after the user said yes in a native dialog. */
async function confirmedPatch({ patch, current, actions }) {
  const asked = Object.fromEntries(PATH_KEYS
    .filter((key) => typeof patch[key] === "string" && patch[key].trim() !== "" && patch[key].trim() !== current[key])
    .map((key) => [key, patch[key].trim()]));
  if (Object.keys(asked).length === 0) return patch;
  return (await actions.confirmPathChange(asked)) ? patch : without(patch, PATH_KEYS);
}

function registerSettingsHandlers(handle, { settingsStore, supervisor, actions }) {
  handle("desktop:status", () => supervisor.snapshot(), { allowServed: true });
  handle("desktop:settings:get", (e) => settingsFor(e, settingsStore.get()), { allowServed: true });
  handle("desktop:settings:save", async (e, input) => {
    const served = !isBundledPage(e);
    const current = settingsStore.get();
    let patch = input && typeof input === "object" ? input : {};
    if (served) patch = without(await confirmedPatch({ patch, current, actions }), MENU_ONLY_KEYS);
    if (served && RESTART_KEYS.some((key) => patch[key] !== undefined && patch[key] !== current[key])) actions.armSettingsReturn();
    return settingsFor(e, settingsStore.update(patch));
  }, { allowServed: true });
  handle("desktop:settings:text", () => settingsText(app.getLocale(), { configDir: actions.defaultConfigDir?.() ?? "" }));
  // Only a server this app started (and still runs) has start-time values to differ from.
  handle("desktop:settings:pending", () => {
    const ours = supervisor.state === "running" && supervisor.ownership === "bundled";
    return pendingRestartKeys(settingsStore.get(), ours ? supervisor.startedWith : null);
  }, { allowServed: true });
  // Cmd+, / the tray asked for Settings, desktop while the page was still loading: true once per fresh request.
  handle("desktop:settings:claim-open", () => actions.claimSettingsRequest(), { allowServed: true });
}

/**
 * The phone channels. A served sender gets the state without the token, and opening the LAN, a new token and reading the token
 * need a native yes first (a declined change comes back as the unchanged state with `declined: true`); switching it off does not.
 */
function registerPhoneHandlers(handle, { actions }) {
  const change = async (e, needsAsk, ask, run) => {
    if (needsAsk && !isBundledPage(e) && !(await ask())) return { ...maskedPhone(actions.phoneState()), declined: true };
    return phoneFor(e, await run());
  };
  handle("desktop:phone:get", (e) => phoneFor(e, actions.phoneState()), { allowServed: true });
  handle("desktop:phone:set", (e, enabled) => change(e, enabled === true, () => actions.confirmPhoneOn(), () => actions.setPhoneAccess(enabled === true)), { allowServed: true, restarts: true, notForGuest: true });
  handle("desktop:phone:rotate", (e) => change(e, true, () => actions.confirmPhoneRotate(), () => actions.rotatePhoneToken()), { allowServed: true, restarts: true, notForGuest: true });
  // Copying happens in the main process; the page is told only whether something was copied. The token is the same secret
  // `reveal` guards, so the app window copies it only after the same native yes (the clipboard is readable by other code).
  handle("desktop:phone:copy", async (e, kind) => {
    if (kind === "token" && !isBundledPage(e) && !(await actions.confirmPhoneReveal())) return false;
    return actions.copyPhoneValue(kind) === true;
  }, { allowServed: true });
  handle("desktop:phone:reveal", async (e) => {
    if (!isBundledPage(e) && !(await actions.confirmPhoneReveal())) return null;
    return actions.phoneState().token || null;
  }, { allowServed: true });
}

function registerServerHandlers(handle, { supervisor, actions }) {
  handle("desktop:server:restart", () => actions.restartServer(), { allowServed: true, restarts: true, notForGuest: true });
  // The way out of a guest server, so a served page may ask for it, but only after the user said yes in a native dialog.
  // The action itself refuses while that server generates and asks the native question; the served page's own question counts.
  handle("desktop:server:use-bundled", async (e) => {
    if (isBundledPage(e)) return actions.useBundledServer();
    if (supervisor.ownership === "guest") {
      // Refuse a running generation before asking, not after the user said yes.
      const pre = (await actions.useBundledPrecheck?.()) ?? { ok: true, unverified: false };
      if (!pre.ok) return pre;
      if (!(await actions.confirmUseBundled({ unverified: pre.unverified === true }))) return undefined;
    }
    return actions.useBundledServer({ confirmed: true });
  }, { allowServed: true, restarts: true });
  handle("desktop:open-logs", () => actions.openLogs(), { allowServed: true });
  handle("desktop:open-config-dir", () => openFolder(actions.configDir()), { allowServed: true });
}

function registerUpdateHandlers(handle, { actions }) {
  // With no update channel (desktop/lib/updater.mjs UPDATE_CHANNEL) every mutating update call answers "disabled".
  const updatesDisabled = () => ({ ok: false, status: "disabled", reason: "updates are disabled: HeiTuz has no update channel yet" });
  const ifUpdaterActive = (fn) => () => (actions.updaterActive ? fn() : updatesDisabled());
  handle("desktop:check-updates", ifUpdaterActive(() => actions.checkForUpdates()), { allowServed: true });
  handle("desktop:update:get", () => actions.updateState(), { allowServed: true });
  handle("desktop:update:download", ifUpdaterActive(() => actions.downloadUpdate()), { allowServed: true });
  handle("desktop:update:install", ifUpdaterActive(() => actions.installUpdate({ confirm: true })), { allowServed: true });
  handle("desktop:update:claim-notice", () => actions.claimUpdateNotice(), { allowServed: true });
}

function registerShellHandlers(handle, { actions, info }) {
  handle("desktop:info", () => ({
    ...info,
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath("userData"),
    updaterActive: actions.updaterActive,
  }), { allowServed: true });
  handle("desktop:open-app", () => actions.openApp());
  handle("desktop:open-settings", () => actions.openSettings(), { allowServed: true });
  // The payment page: the served UI hands over an https address and is told whether the system browser took it.
  handle("desktop:open-external-page", (_e, url) => (isHttpsUrl(url) ? actions.openExternalPage(url) : { ok: false, reason: "not-https" }), { allowServed: true });
  handle("desktop:open-in-browser", () => actions.openInBrowser());
  handle("desktop:open-generated", () => actions.openGenerated());
  handle("desktop:tray:snapshot", () => actions.traySnapshot());
  handle("desktop:tray:hide", () => actions.hideTrayPopup());
  handle("desktop:quit", () => actions.quit());
  handle("desktop:close-self", (e) => BrowserWindow.fromWebContents(e.sender)?.close());
}

export function registerIpc({ settingsStore, supervisor, actions, info }) {
  const handle = createHandle({ supervisor, actions });
  registerSettingsHandlers(handle, { settingsStore, supervisor, actions });
  registerPhoneHandlers(handle, { actions });
  registerServerHandlers(handle, { supervisor, actions });
  registerUpdateHandlers(handle, { actions });
  registerShellHandlers(handle, { actions, info });
}
