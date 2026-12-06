import { isolatePreviewDesktop, previewDesktopSettings, previewUrlAllowed } from "./lib/offline-preview.mjs";
import { installPreviewWindowVerification } from "./lib/preview-window-verification.mjs";
import { app, clipboard, dialog, Menu, Notification, powerMonitor, safeStorage, shell, session } from "electron";
import { attachCloudBridge, createCloudSecureStore } from "./lib/cloud-session.mjs";
import { existsSync } from "node:fs";
import { resolveConfigDir, resolveGeneratedDir } from "../lib/appPaths.js";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSettingsStore, DEFAULT_PORT } from "./lib/settings.mjs";
import { devProfile, devSettingsPatch } from "./lib/dev-profile.mjs";
import { resolveIconPaths } from "./lib/icons.mjs";
import { ServerSupervisor } from "./lib/server.mjs";
import { WindowManager } from "./lib/windows.mjs";
import { TrayController } from "./lib/tray.mjs";
import { TrayPopup } from "./lib/tray-popup.mjs";
import { collectTraySnapshot } from "./lib/tray-data.mjs";
import { createLoginItem } from "./lib/login-item.mjs";
import { installApplicationMenu } from "./lib/menu.mjs";
import { installContextMenus } from "./lib/context-menu.mjs";
import { installPopupPolicy } from "./lib/window-open.mjs";
import { registerIpc } from "./lib/ipc.mjs";
import { openExternalPage } from "./lib/open-external-page.mjs";
import { wireAppLifecycle } from "./lib/app-lifecycle.mjs";
import { createQuitCleanup } from "./lib/quit-cleanup.mjs";
import { createUpdaterController, UPDATE_CHANNEL, visibleParentWindow } from "./lib/updater.mjs";
import { resolveLocalFeedChannel } from "./lib/local-feed.mjs";
import { evaluateLaunchVersion, compareVersions } from "./lib/update-receipt.mjs";
import { launchOrigin } from "./lib/launch-origin.mjs";
import { askTakeover } from "./lib/takeover-prompt.mjs";
import { createPhoneController, phoneHeadersFor, withPhoneToken } from "./lib/phone-access.mjs";
import { phoneText } from "./lib/phone-text.mjs";
import { busyStopDialog, createBusyGuard } from "./lib/busy-guard.mjs";
import { busyText } from "./lib/busy-text.mjs";
import { nativeText } from "./lib/native-text.mjs";
import { createInAppSettings } from "./lib/inapp-settings.mjs";
import { createServedConfirm } from "./lib/served-confirm.mjs";
import { effectiveSettings, keepsRunningOnClose, startsHidden } from "./lib/tray-fallback.mjs";
import { createStartupTakeoverGuard, createUseBundledGuard, useBundledBusyDialog } from "./lib/use-bundled-guard.mjs";
import { installMcpProxy } from "../lib/mcpProxyInstall.js";
import { createMcpUpdate } from "./lib/mcp-update.mjs";
import { readDistribution } from "../lib/productBoundary.js";

const desktopDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(desktopDir, "..");
// {} keeps the shell environment out of the edition: only the package marker decides it.
const edition = readDistribution(rootDir, {});
const isMac = process.platform === "darwin";
const buildDir = join(desktopDir, "build");
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
let updateCheckTimer = null;
let reloadAfterRestart = false;

const offlinePreview = process.env.IMGGEN2_OFFLINE_PREVIEW === "1";
const dev = devProfile({ isPackaged: app.isPackaged, offlinePreview, appDataDir: app.getPath("appData") });
app.setName(dev ? dev.name : "HeiTuz");
if (offlinePreview) isolatePreviewDesktop(app, rootDir);
if (offlinePreview) installPreviewWindowVerification(app, rootDir);
if (process.platform === "win32") app.setAppUserModelId("com.heituz.desktop");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void boot();
}

async function boot() {
  await app.whenReady();
  if (offlinePreview) session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !previewUrlAllowed(details.url) }));
  const icons = await resolveIconPaths({
    buildDir, fallbackDir: join(app.getPath("userData"), "icons"), log: (line) => console.warn(line),
  });
  const settingsStore = createSettingsStore(app.getPath("userData"));
  if (offlinePreview) settingsStore.update(previewDesktopSettings(rootDir, process.env.IMGGEN2_PREVIEW_NODE));
  const devPatch = devSettingsPatch(settingsStore.get(), dev, DEFAULT_PORT);
  if (devPatch) settingsStore.update(devPatch);
  const settings0 = settingsStore.get();
  let mcpUpdate = null;
  if (app.isPackaged && isMac) {
    try {
      const configDir = settings0.configDir || resolveConfigDir();
      const proxy = await installMcpProxy(configDir, { exe: process.execPath, cli: join(rootDir, "bin", "imggen2.js"), electron: true });
      if (proxy) mcpUpdate = createMcpUpdate({ configDir, appId: proxy.appId, logger: console });
    } catch (error) {
      console.error(`[desktop] MCP update setup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const launch = evaluateLaunchVersion({ lastRunVersion: settings0.lastRunVersion, currentVersion: app.getVersion(), compare: compareVersions });
  settingsStore.update({ lastRunVersion: launch.nextLastRunVersion });
  const origin = launchOrigin(process.argv, isMac ? app.getLoginItemSettings() : {});
  // Until the tray exists (and when it cannot be made) there is nothing to hide the app into: see lib/tray-fallback.mjs.
  const trayRef = { current: null };
  const trayAvailable = () => trayRef.current?.available === true;
  const { supervisor, windows, popup } = createRuntime(settingsStore, icons, origin, trayAvailable);
  installPhoneAuth(supervisor, settingsStore);
  // One guard for every stop of the desktop's own server (quit, update install, restart, phone switch).
  const busyGuard = createBusyGuard({
    onWaitChange: (kind) => trayRef.current?.setWaiting(kind),
    getStatus: () => supervisor.snapshot(), fetchImpl: withPhoneToken(fetch, () => settingsStore.get(), () => supervisor.snapshot()),
    ask: (request) => askBusyStop(windows, request),
  });
  const phone = createPhoneController({ settingsStore, getStatus: () => supervisor.snapshot(), confirmStop: busyGuard.confirmStop });
  const loginItem = createLoginItem({ app });
  const quitCleanup = createQuitCleanup();
  const lifecycle = wireAppLifecycle({
    supervisor, windows, settingsStore, applyDockVisibility, app, powerMonitor,
    onQuitCommitted: () => quitCleanup.run(), confirmStop: busyGuard.confirmStop,
    mcpDrain: mcpUpdate?.drain, mcpResume: mcpUpdate?.resume,
    keepRunningOnClose: () => keepsRunningOnClose(settingsStore.get(), trayAvailable()),
    signals: process.platform === "win32" ? null : process,
  });
  const updater = await createUpdaterController({
    app, dialog, prepareForInstall: () => lifecycle.prepareForUpdateInstall(),
    revertInstall: (opts) => lifecycle.abortUpdateInstall(opts), autoDownload: settings0.autoUpdate,
    updateChannel: UPDATE_CHANNEL ?? resolveLocalFeedChannel({ distribution: edition }), locale: () => app.getLocale(),
    getParent: () => visibleParentWindow([windows?.settings, windows?.main]),
  });
  quitCleanup.register("updater", () => updater.dispose());
  // The page remembers its graph session in localStorage; a quit by signal or shutdown must not lose that write
  // (the next window would otherwise start a new session).
  quitCleanup.register("storage", () => session.defaultSession.flushStorageData());
  if (quitCleanup.committed) return;
  if (launch.updatedTo) updater.markUpdated(launch.updatedTo);
  const actions = createActions({ settingsStore, supervisor, windows, popup, updater, phone, busyGuard });
  const tray = new TrayController({ iconPath: icons.trayIcon, updateIconPath: icons.trayUpdateIcon, actions, locale: () => app.getLocale() });
  trayRef.current = tray;
  windows.onHiddenToTray = hiddenTrayNotifier(tray);
  wireDesktop({ settingsStore, supervisor, windows, popup, updater, actions, tray, loginItem, quitCleanup, busyGuard });
  // "Start hidden" means "stay in the tray when the OS launches HeiTuz at login" —
  // a manual launch is an explicit request for the window and always shows it
  // (cli-jaw passes its --background flag only through the login item's args).
  // With no tray, and on Linux where a tray may exist yet show nothing, the window always opens.
  const startHiddenAtLogin = startsHidden({ settings: settings0, origin, trayAvailable: tray.available, platform: process.platform });
  // One announcement per update: the app window's toast when it opens, the OS notification when
  // the app starts hidden. Claiming here keeps the toast from repeating it.
  if (launch.updatedTo && startHiddenAtLogin) {
    updater.claimNotice();
    showUpdatedNotification(launch.updatedTo, actions);
  }
  if (settings0.openAtLogin) applyLoginItem(loginItem, settingsStore.get());
  applyDockVisibility(settingsStore.get(), windows);
  if (!existsSync(join(rootDir, "server.js"))) {
    dialog.showErrorBox("HeiTuz server build missing", `server.js not found in ${rootDir}.\nRun: npm run build:server && npm run ui:build`);
  }
  if (!startHiddenAtLogin) windows.showMain();
  await supervisor.start(settingsStore.get());
  await mcpUpdate?.resume();
  if (settingsStore.get().autoUpdate) {
    void updater.checkForUpdates();
    startBackgroundChecks(updater);
  }
}

function createRuntime(settingsStore, icons, origin, trayAvailable) {
  let windows;
  const popup = new TrayPopup({ locale: () => app.getLocale() });
  const firstWindow = () => [windows?.settings, windows?.main].find((win) => win && !win.isDestroyed()) ?? null;
  // The two startup takeovers (the "takeover" setting, yes in the startup question) stop a server only while it is idle.
  // The other server is not ours, so no phone token goes to it.
  const servedConfirm = createServedConfirm({ dialog, locale: () => app.getLocale(), getParent: firstWindow });
  // A login start has nobody to answer: no question, and no notice when there is no window to put it on (the status note stays).
  const takeoverGuard = createStartupTakeoverGuard({
    fetchImpl: fetch,
    unattended: origin === "login",
    confirm: (_status, options) => servedConfirm.confirmUseBundled(options),
    refuse: async (busy) => {
      const options = useBundledBusyDialog(nativeText(app.getLocale()).useBundledBusy, busy, { startup: true });
      const parent = firstWindow();
      if (!parent && origin === "login") return;
      await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
    },
  });
  const supervisor = new ServerSupervisor({
    cloudBridge: child => attachCloudBridge(child, {
      store: createCloudSecureStore({ safeStorage, directory: join(app.getPath("userData"), "cloud-sessions") }),
      openBrowser: url => shell.openExternal(url),
    }),
    rootDir, edition, isPackaged: app.isPackaged, logFile: join(app.getPath("logs"), "server.log"),
    origin, takeoverGuard, hintText: (key) => nativeText(app.getLocale()).startupHints?.[key] ?? null,
    askTakeover: async (status) => {
      const answer = await askTakeover({ dialog, status, parent: windows?.main ?? null, locale: app.getLocale() });
      if (answer.remember) settingsStore.update({ existingServer: answer.approve ? "takeover" : "attach" });
      return answer;
    },
  });
  windows = new WindowManager({
    iconPath: icons.appIcon, getServerUrl: () => supervisor.url, getSettings: () => effectiveSettings(settingsStore.get(), trayAvailable()),
    onVisibilityChange: () => {
      if (!windows.main && !windows.settings && !keepsRunningOnClose(settingsStore.get(), trayAvailable())) popup.release();
      applyDockVisibility(settingsStore.get(), windows);
    },
  });
  return { supervisor, windows, popup };
}

/** The desktop's own windows reach their server with the LAN token while phone access is on, so they never meet the sign-in page. */
function installPhoneAuth(supervisor, settingsStore) {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["http://*/*"] }, (details, callback) => {
    const extra = phoneHeadersFor(details.url, supervisor.url, settingsStore.get(), supervisor.ownership);
    callback({ requestHeaders: { ...details.requestHeaders, ...extra } });
  });
}

/** The busy guard's question: wait for the running generations, stop now, or cancel. */
async function askBusyStop(windows, request) {
  const { options, answers } = busyStopDialog(busyText(app.getLocale()), request);
  const parent = [windows.settings, windows.main].find((win) => win && !win.isDestroyed()) ?? null;
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return answers[response] ?? "cancel";
}

function hiddenTrayNotifier(tray) {
  let shown = false;
  return () => {
    if (shown) return;
    shown = true;
    tray.notifyStillRunning();
  };
}

/** Settings, desktop in the app window (Cmd+, / tray) and the native questions the app window's requests need before they go through. */
function createSettingsActions({ supervisor, windows }) {
  const showMain = () => { if (isMac) app.dock?.show(); return windows.showMain(); };
  const inApp = createInAppSettings({ getServerUrl: () => supervisor.url, showMain, showNative: () => windows.showSettings() });
  const confirm = createServedConfirm({
    dialog, locale: () => app.getLocale(), getParent: () => [windows.main, windows.settings].find((win) => win && !win.isDestroyed()) ?? null,
  });
  return { showMain, actions: { ...inApp.actions, ...confirm } };
}

function createActions({ settingsStore, supervisor, windows, popup, updater, phone, busyGuard }) {
  const configDir = () => settingsStore.get().configDir || resolveConfigDir();
  const settingsActions = createSettingsActions({ supervisor, windows });
  const useBundled = createUseBundledGuard({
    getStatus: () => supervisor.snapshot(), switchServer: () => supervisor.useBundledServer(settingsStore.get()),
    fetchImpl: withPhoneToken(fetch, () => settingsStore.get(), () => supervisor.snapshot()),
    confirm: (_status, options) => settingsActions.actions.confirmUseBundled(options),
    refuse: async (busy) => {
      const options = useBundledBusyDialog(nativeText(app.getLocale()).useBundledBusy, busy);
      const parent = [windows.settings, windows.main].find((win) => win && !win.isDestroyed()) ?? null;
      await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
    },
  });
  return {
    ...settingsActions.actions,
    cancelWait: () => busyGuard.cancelWait(),
    openApp: () => { settingsActions.showMain(); },
    openInBrowser: () => { if (supervisor.url) void shell.openExternal(supervisor.url); },
    // Mirror the server: images live in the library unless a custom config dir or explicit dir moves them.
    openGenerated: () => shell.openPath(resolveGeneratedDir({
      generatedDir: process.env.IMGGEN2_GENERATED_DIR,
      configDir: settingsStore.get().configDir || process.env.IMGGEN2_CONFIG_DIR,
    })),
    openLogs: () => shell.openPath(supervisor.logFile),
    developmentEdition: edition === "development",
    developmentFeaturesOn: () => settingsStore.get().developmentFeatures,
    setDevelopmentFeatures: (on) => settingsStore.update({ developmentFeatures: on === true }),
    goBack: (window) => windows.goBack(window),
    openUrl: (url) => shell.openExternal(url),
    openExternalPage: (url) => openExternalPage(shell, url),
    restartServer: async () => {
      if (await busyGuard.confirmStop("restart")) await supervisor.restart(settingsStore.get());
    },
    useBundledServer: (options) => useBundled.useBundledServer(options),
    useBundledPrecheck: () => useBundled.precheck(),
    checkForUpdates: () => updater.checkForUpdates({ manual: true }),
    downloadUpdate: () => updater.downloadUpdate(),
    installUpdate: (options) => updater.installUpdate(options),
    updateState: () => updater.snapshot(),
    claimUpdateNotice: () => updater.claimNotice(),
    updaterActive: updater.active,
    // The folder the server uses when the setting is empty (the same rule as `configDir`), for the settings hint.
    defaultConfigDir: () => resolveConfigDir(),
    configDir, quit: () => app.quit(),
    toggleTrayPopup: (bounds) => popup.toggle(bounds),
    showTrayPopup: (bounds) => popup.show(bounds),
    hideTrayPopup: () => popup.hide(),
    traySnapshot: () => collectTraySnapshot({ status: supervisor.snapshot(), fetchImpl: withPhoneToken(fetch, () => settingsStore.get(), () => supervisor.snapshot()) }),
    phoneState: () => ({ ...phone.state(), text: phoneText(app.getLocale()) }),
    setPhoneAccess: async (enabled) => ({ ...(await phone.setEnabled(enabled)), text: phoneText(app.getLocale()) }),
    rotatePhoneToken: async () => ({ ...(await phone.rotate()), text: phoneText(app.getLocale()) }),
    // Only the current token or addresses can be copied, never text the page sends; every address, as the settings box lists them.
    copyPhoneValue: (kind) => {
      const state = phone.state();
      const value = kind === "token" ? state.token : kind === "address" ? state.addresses.join("\n") : "";
      if (value) clipboard.writeText(value);
      return Boolean(value);
    },
    setOpenAtLogin: (enabled) => settingsStore.update({ openAtLogin: enabled === true }),
  };
}

function wireDesktop({ settingsStore, supervisor, windows, popup, updater, actions, tray, loginItem, quitCleanup, busyGuard }) {
  quitCleanup.register("background-checks", stopBackgroundChecks);
  quitCleanup.register("popup", () => popup.destroy());
  tray.create();
  tray.update({ settings: settingsStore.get() });
  const pushUpdateState = (state) => {
    tray.setUpdateState(state);
    installApplicationMenu(actions, state, app.getLocale());
    windows.broadcast("desktop:update:state", state);
    popup.win?.webContents.send("desktop:update:state", state);
  };
  updater.onState(pushUpdateState);
  pushUpdateState(updater.snapshot());
  installContextMenus({ app, Menu, clipboard, dialog, shell });
  installPopupPolicy({ app, shell, getServerUrl: () => supervisor.url });
  registerIpc({ settingsStore, supervisor, actions, info: { rootDir, logFile: supervisor.logFile, defaultConfigDir: resolveConfigDir() } });
  supervisor.on("status", (status) => {
    actions.noteServerState(status.state);
    // The window loaded the server before phone access changed; load it again once the new server is up so it sees the new mode.
    if (status.state === "running" && reloadAfterRestart) {
      reloadAfterRestart = false;
      windows.main?.webContents.reloadIgnoringCache();
    }
    tray.update({ status });
    windows.broadcast("desktop:status", status);
    popup.win?.webContents.send("desktop:status", status);
    windows.syncMainContent();
  });
  settingsStore.onChange((next, changed) => onSettingsChanged({ next, changed, supervisor, tray, windows, updater, loginItem, busyGuard }));
}

function startBackgroundChecks(updater) {
  if (updateCheckTimer || !updater.active) return;
  updateCheckTimer = setInterval(() => void updater.checkForUpdates(), UPDATE_CHECK_MS);
  updateCheckTimer.unref();
}

function stopBackgroundChecks() {
  clearInterval(updateCheckTimer);
  updateCheckTimer = null;
}

function showUpdatedNotification(version, actions) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title: `HeiTuz updated to v${version}` });
  if (actions.updaterActive) notification.on("click", () => actions.checkForUpdates());
  notification.show();
}

function onSettingsChanged({ next, changed, supervisor, tray, windows, updater, loginItem, busyGuard }) {
  tray.update({ settings: next });
  if (changed.includes("autoUpdate")) {
    updater.setAutoDownload(next.autoUpdate);
    if (next.autoUpdate) startBackgroundChecks(updater);
    else stopBackgroundChecks();
  }
  windows.broadcast("desktop:status", supervisor.snapshot());
  if (changed.includes("openAtLogin") || changed.includes("startHidden")) applyLoginItem(loginItem, next);
  if (changed.includes("menubarOnly")) applyDockVisibility(next, windows);
  const needsRestart = ["port", "devLogging", "nodeBinary", "configDir", "developmentFeatures", "phoneAccess", "phoneToken"];
  const phoneChange = changed.some((k) => ["phoneAccess", "phoneToken"].includes(k));
  // The page fixes its development constants at load, so a switch change reloads it once the new server is up.
  if (phoneChange || changed.includes("developmentFeatures")) reloadAfterRestart = true;
  if (!changed.some((k) => needsRestart.includes(k))) return;
  // The phone switch asked the busy guard before it changed anything; other saved settings ask here. A cancel keeps the
  // running server, and the saved settings apply at its next start.
  if (phoneChange) void supervisor.restart(next);
  else void busyGuard.confirmStop("restart").then((allowed) => (allowed ? supervisor.restart(next) : undefined));
}

function applyLoginItem(loginItem, settings) {
  if (!app.isPackaged) return;
  try {
    loginItem.set(settings.openAtLogin, { hidden: settings.startHidden === true });
  } catch (error) {
    console.warn(`[desktop] login item update failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function applyDockVisibility(settings, windows) {
  if (!isMac || !app.dock) return;
  if (settings.menubarOnly && !windows.hasVisibleWindow()) app.dock.hide();
  else app.dock.show();
}
