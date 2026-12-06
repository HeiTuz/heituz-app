const { contextBridge, ipcRenderer } = require("electron");

const updateBridge = {
  getUpdateState: () => ipcRenderer.invoke("desktop:update:get"),
  checkForUpdates: () => ipcRenderer.invoke("desktop:check-updates"),
  downloadUpdate: () => ipcRenderer.invoke("desktop:update:download"),
  installUpdate: () => ipcRenderer.invoke("desktop:update:install"),
  claimUpdateNotice: () => ipcRenderer.invoke("desktop:update:claim-notice"),
  onUpdateState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on("desktop:update:state", handler);
    return () => ipcRenderer.removeListener("desktop:update:state", handler);
  },
};

// What the desktop settings need, shared by the bundled pages and the app window's Settings, desktop block (served UI).
// Both are an Electron window with this preload; a phone's browser has neither the preload nor ipcRenderer, and the main
// process answers these channels only to file: pages and to the app window's own server origin (desktop/lib/ipc.mjs).
const appSettingsBridge = {
  getStatus: () => ipcRenderer.invoke("desktop:status"),
  getSettings: () => ipcRenderer.invoke("desktop:settings:get"),
  saveSettings: (patch) => ipcRenderer.invoke("desktop:settings:save", patch),
  getPendingRestart: () => ipcRenderer.invoke("desktop:settings:pending"),
  getInfo: () => ipcRenderer.invoke("desktop:info"),
  getPhoneState: () => ipcRenderer.invoke("desktop:phone:get"),
  setPhoneAccess: (enabled) => ipcRenderer.invoke("desktop:phone:set", enabled === true),
  rotatePhoneToken: () => ipcRenderer.invoke("desktop:phone:rotate"),
  copyPhoneValue: (kind) => ipcRenderer.invoke("desktop:phone:copy", kind),
  // The app window gets the token only through this call, after the main process asked the user; the state calls above carry none.
  revealPhoneToken: () => ipcRenderer.invoke("desktop:phone:reveal"),
  restartServer: () => ipcRenderer.invoke("desktop:server:restart"),
  useBundledServer: () => ipcRenderer.invoke("desktop:server:use-bundled"),
  openLogs: () => ipcRenderer.invoke("desktop:open-logs"),
  openConfigDir: () => ipcRenderer.invoke("desktop:open-config-dir"),
  claimSettingsRequest: () => ipcRenderer.invoke("desktop:settings:claim-open"),
};

// Pushes from the main process. A popup the app window opened inherits this preload and may be sent to a third-party page,
// so only the bundled pages and the app's own local server page get the listeners.
const pushBridge = {
  onStatus: (cb) => {
    const handler = (_e, status) => cb(status);
    ipcRenderer.on("desktop:status", handler);
    return () => ipcRenderer.removeListener("desktop:status", handler);
  },
  onSettingsRequest: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("desktop:settings:open", handler);
    return () => ipcRenderer.removeListener("desktop:settings:open", handler);
  },
};

// The full bridge is only for the bundled desktop pages (loading/settings/tray).
// The served HeiTuz UI (http://127.0.0.1:<port>) runs in the same window and gets
// the update bridge, platform, the app settings above (and their pushes), the settings action and openExternalPage (https only, checked in the main process).
// The tray, window, quit and disk-folder actions remain exclusive to bundled file: pages.
const isAppPage = window.location.protocol === "http:" && window.location.hostname === "127.0.0.1";

if (window.location.protocol === "file:") {
  contextBridge.exposeInMainWorld("imggen2Desktop", {
    platform: process.platform,
    ...updateBridge,
    ...appSettingsBridge,
    ...pushBridge,
    getSettingsText: () => ipcRenderer.invoke("desktop:settings:text"),
    openApp: () => ipcRenderer.invoke("desktop:open-app"),
    openSettings: () => ipcRenderer.invoke("desktop:open-settings"),
    openGenerated: () => ipcRenderer.invoke("desktop:open-generated"),
    closeWindow: () => ipcRenderer.invoke("desktop:close-self"),
    trayAcrylic: process.argv.includes("--imggen2-tray-acrylic=on"),
    trayText: (() => {
      const arg = process.argv.find((value) => value.startsWith("--imggen2-tray-text="));
      try { return arg ? JSON.parse(decodeURIComponent(arg.slice("--imggen2-tray-text=".length))) : null; } catch { return null; }
    })(),
    getTraySnapshot: () => ipcRenderer.invoke("desktop:tray:snapshot"),
    hideTrayPopup: () => ipcRenderer.invoke("desktop:tray:hide"),
    openInBrowser: () => ipcRenderer.invoke("desktop:open-in-browser"),
    quit: () => ipcRenderer.invoke("desktop:quit"),
    onTrayVisibility: (cb) => {
      const handler = (_e, visible) => cb(visible);
      ipcRenderer.on("desktop:tray:visibility", handler);
      return () => ipcRenderer.removeListener("desktop:tray:visibility", handler);
    },
  });
} else {
  contextBridge.exposeInMainWorld("imggen2Desktop", {
    platform: process.platform,
    ...updateBridge,
    ...appSettingsBridge,
    ...(isAppPage ? pushBridge : {}),
    openSettings: () => ipcRenderer.invoke("desktop:open-settings"),
    openExternalPage: (url) => ipcRenderer.invoke("desktop:open-external-page", url),
  });
}
